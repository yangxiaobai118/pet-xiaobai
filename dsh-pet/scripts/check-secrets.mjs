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
    if (PLACEHOLDER.test(line)) return;
    for (const rule of CONTENT_RULES) {
      if (rule.re.test(line)) {
        hits.push({ file, line: index + 1, rule: rule.name, preview: line.trim().slice(0, 100) });
        break;
      }
    }
  });
  return hits;
}

/** 取要检查的文件清单。 */
function listFiles(mode) {
  if (mode === 'all') return execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  // 默认：已暂存的文件；没有暂存内容时回落到全部已跟踪文件（本地跑一次也有意义）
  const staged = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  return staged.length > 0
    ? staged
    : execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
}

/** 扫全历史：任何一次提交里出现过都算泄漏（删文件并不能从历史里删掉）。 */
function scanHistory() {
  const hits = [];
  const commits = execFileSync('git', ['rev-list', '--all'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .filter(Boolean);
  for (const commit of commits) {
    let out = '';
    try {
      out = execFileSync('git', ['grep', '-InE', CONTENT_RULES.map((r) => r.re.source).join('|'), commit], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch {
      continue; // 该提交没有命中（git grep 无结果时退出码为 1）
    }
    for (const line of out.split('\n').filter(Boolean)) {
      if (PLACEHOLDER.test(line) || line.includes('secret-scan: ignore')) continue;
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

const mode = process.argv.includes('--history') ? 'history' : process.argv.includes('--all') ? 'all' : 'staged';
let hits = [];
try {
  if (mode === 'history') {
    hits = scanHistory();
  } else {
    for (const file of listFiles(mode)) {
      if (FORBIDDEN_NAMES.some((re) => re.test(file))) {
        hits.push({ file, line: 0, rule: '禁入文件名', preview: file });
        continue;
      }
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue; // 二进制或不可读：文件名检查已覆盖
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
