#!/usr/bin/env node
/**
 * 提交前密钥扫描：把「不能把私密信息提交到仓库」变成一条可执行的检查，而不是靠人记得。
 *
 * 扫什么：
 *   1. 文件名——.env / 私钥 / 证书 / npmrc / netrc 这类天生带凭据的文件。
 *   2. 内容——已知厂商的密钥前缀、私钥块、连接串里的口令、长随机串赋值。
 *
 * 怎么扫：默认扫「即将提交的内容」（git diff --cached 的文件名 + 工作区内容）；
 * 传 `--all` 扫全部已跟踪文件；传 `--history` 扫全历史（发现历史泄漏时用，配合轮换密钥）。
 *
 * 退出码：0 干净；1 命中（打印 file:line 与脱敏片段）；2 用法或 git 调用失败。
 * 误报处理：把 `secret-scan: ignore` 写在同行或上一行注释里，必须写明理由。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 天生带凭据的文件名/后缀；命中即报，不看内容。 */
const FORBIDDEN_NAMES = [
  /(^|\/)\.env(\..*)?$/i,
  /(^|\/)\.npmrc$/i,
  /(^|\/)\.netrc$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ppk)$/i,
  /(^|\/)credentials(\.json)?$/i,
];

/** 内容特征：按「命中即高危」排序，宁严勿松。 */
const CONTENT_RULES = [
  { name: '私钥块', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'OpenAI/Anthropic key', re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{30,}/ },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: '连接串口令', re: /(?:mongodb|postgres(?:ql)?|mysql|redis|amqp):\/\/[^:\s/]+:[^@\s/]{6,}@/i },
  {
    name: '长随机串赋值',
    re: /(?:api[_-]?key|secret|passwd|password|access[_-]?token)\s*[:=]\s*['"][A-Za-z0-9_\-]{24,}['"]/i,
  },
];

/** 常见占位符：这些不算泄漏，避免把夹具与文档示例变成噪音。 */
const PLACEHOLDER = /(test|example|dummy|placeholder|redacted|xxxx|\*\*\*|<[^>]+>|your[-_]?key)/i;

/** 逐行判断内容，返回命中列表。 */
function scanContent(file, text) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (line.includes('secret-scan: ignore')) return;
    for (const rule of CONTENT_RULES) {
      const matched = line.match(rule.re);
      if (!matched) continue;
      // 只对「命中的那段文本」判占位符：整行含 test/example 就把真实密钥放过，是更危险的假阴性。
      if (PLACEHOLDER.test(matched[0])) break;
      hits.push({ file, line: index + 1, rule: rule.name, preview: line.trim().slice(0, 100) });
      break;
    }
  });
  return hits;
}

/**
 * 仓库根目录。
 *
 * git 的 --name-only / ls-files 返回的是**仓库根相对路径**，而本脚本可能从子目录（dsh-pet/）运行；
 * 直接 readFileSync 会 ENOENT。曾经因为把该异常静默跳过，扫描恒报「干净」——这是最危险的假阴性。
 */
const REPO_ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

/** 取要检查的文件清单。 */
function listFiles(mode) {
  if (mode === 'all')
    return execFileSync('git', ['-C', REPO_ROOT, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  // 默认：已暂存的文件；没有暂存内容时回落到全部已跟踪文件（本地跑一次也有意义）
  const staged = execFileSync('git', ['-C', REPO_ROOT, 'diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  return staged.length > 0
    ? staged
    : execFileSync('git', ['-C', REPO_ROOT, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

/** 扫全历史：任何一次提交里出现过都算泄漏（删文件并不能从历史里删掉）。 */
function scanHistory() {
  const hits = [];
  const commits = execFileSync('git', ['-C', REPO_ROOT, 'rev-list', '--all'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter(Boolean);
  for (const commit of commits) {
    let out = '';
    try {
      // -e 必须显式给：合并正则以 '-' 开头，不加会被当成选项。
      const args = ['grep', '-InE', '-e', HISTORY_PATTERN, commit];
      out = execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    } catch (error) {
      // 退出码 1 才是「没有命中」；其它（2 / 128 …）是真正的失败，绝不能当成干净放过去。
      if (error && error.status === 1) continue;
      throw error;
    }
    for (const line of out.split('\n').filter(Boolean)) {
      if (PLACEHOLDER.test(line) || line.includes('secret-scan: ignore')) continue;
      if (line.includes(SELF_PATH)) continue;
      hits.push({
        file: `${commit.slice(0, 8)} ${line.split(':')[0]}`,
        line: 0,
        rule: '历史命中',
        preview: line.slice(0, 120),
      });
    }
  }
  return hits;
}

/**
 * 历史扫描用的固定字符串标记。
 *
 * 为什么要另用一套：`git grep -E` 是 POSIX ERE，不支持 `` 与 `(?:...)`，把 CONTENT_RULES
 * 的正则源直接塞进去会 fatal；而 `-F` + `-e` 既快又不会踩转义。高信号的密钥前缀足够定位。
 */
const HISTORY_PATTERN = [
  '-----BEGIN [A-Z ]*PRIVATE KEY-----',
  'gh[pousr]_[A-Za-z0-9]{20,}',
  'AKIA[0-9A-Z]{16}',
  'sk-[A-Za-z0-9_-]{20,}',
  'AIza[0-9A-Za-z_-]{30,}',
  'xox[baprs]-[A-Za-z0-9-]{10,}',
  '(mongodb|postgres(ql)?|mysql|redis|amqp)://[^:/@[:space:]]+:[^@[:space:]]{6,}@',
].join('|');

/** 扫描器自身必然包含这些特征串（作为规则字面量），不排除会永远自命中。 */
const SELF_PATH = 'scripts/check-secrets.mjs';

const mode = process.argv.includes('--history') ? 'history' : process.argv.includes('--all') ? 'all' : 'staged';
let hits = [];
try {
  if (mode === 'history') {
    hits = scanHistory();
  } else {
    for (const file of listFiles(mode)) {
      if (file.endsWith(SELF_PATH)) continue;
      if (FORBIDDEN_NAMES.some((re) => re.test(file))) {
        hits.push({ file, line: 0, rule: '禁入文件名', preview: file });
        continue;
      }
      let text = '';
      try {
        text = readFileSync(join(REPO_ROOT, file), 'utf8');
      } catch (error) {
        // 读不到一律报出来，绝不当作「干净」——否则扫描器会在路径写错时长期假阴性。
        if (error && (error.code === 'ENOENT' || error.code === 'EISDIR')) continue; // 已删除/目录项：跳过
        throw error;
      }
      hits.push(...scanContent(file, text));
    }
  }
} catch (error) {
  console.error('[secret-scan] git 调用失败：' + (error instanceof Error ? error.message : String(error)));
  process.exit(2);
}

if (hits.length === 0) {
  console.log(`[secret-scan] ✓ 未发现私密信息（模式=${mode}）`);
  process.exit(0);
}

console.error(`[secret-scan] ✗ 发现 ${hits.length} 处疑似私密信息（模式=${mode}）：`);
for (const hit of hits) {
  console.error(`  ${hit.file}${hit.line > 0 ? ':' + hit.line : ''}  [${hit.rule}]  ${hit.preview}`);
}
console.error('\n处理：移出仓库并轮换该凭据；确属误报则在同行加注释 `secret-scan: ignore` 并写明理由。');
process.exit(1);
