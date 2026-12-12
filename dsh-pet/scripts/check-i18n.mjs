#!/usr/bin/env node
/**
 * 8 语言字典的静态检查（M2 门禁「8 语言无缺 key」）。
 *
 * 为什么还要一份脚本检查：类型期的 `Record<Key, string>` 只保证「键不缺席」，管不了四件事——
 * 占位符被翻译改写（UI 会印出原文 `{name}`）、译文被翻成空白、非汉语语言里残留中文（漏翻）、
 * 以及某个语种文件写了却忘了挂进 `dicts`（类型依然过）。这些正是用户能一眼看见的那类 bug。
 *
 * 检查对象是 `src/**\/locales/index.ts` 这类模块（自动发现，不维护名单）：每个模块导出
 * `NS`（命名空间）、`dicts`（语言 id → 字典）与 `zh`（键集真源）。
 *
 * 跑法：`node --experimental-strip-types scripts/check-i18n.mjs`（`npm run check:i18n` 已带该参数）。
 * 纯函数 {@link checkDictionaries} 单独导出，便于 scripts/tests 用合成字典覆盖每条规则。
 * 必须始终：任何一项不通过都以非零退出码结束——坏字典不能进发布链。
 * @module pet-xiaobai/scripts/check-i18n
 */
import { readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

/** 宿主内置的 8 种语言（顺序即 `dicts` 的约定顺序）。 */
export const EXPECTED_LANGUAGES = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'];

/** 允许出现汉字的语言：中文本身，以及用汉字书写的日语。 */
const HAN_LANGUAGES = new Set(['zh', 'ja']);

/** 汉字：只用来发现「拉丁 / 西里尔字母语言里残留中文」这一种漏翻。 */
const CJK = /[\u4e00-\u9fff]/;

/** 一处不通过。 */
export class I18nError extends Error {
  /**
   * @param {string} message - 给人看的说明（含模块、语言与键）。
   */
  constructor(message) {
    super(message);
    this.name = 'I18nError';
  }
}

/**
 * 取一段文案里的插值占位符名（`{name}` 形式），排序后返回。
 *
 * @param {string} text - 文案。
 * @returns {string[]} 占位符名。
 */
export function placeholdersOf(text) {
  return [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

/**
 * 检查一份模块的字典集合，返回问题列表（空数组 = 通过）。
 *
 * @param {{ NS?: unknown, dicts?: unknown, zh?: unknown }} module - 模块导出的三样东西。
 * @param {string} label - 报告里用来定位模块的名字（相对仓库根的路径）。
 * @returns {string[]} 问题描述；空数组表示通过。
 */
export function checkDictionaries(module, label) {
  const problems = [];
  const { NS: ns, dicts, zh } = module ?? {};

  if (typeof ns !== 'string' || ns.trim() === '') problems.push(`${label}: NS 必须是非空字符串`);
  if (zh === null || typeof zh !== 'object' || Array.isArray(zh)) {
    problems.push(`${label}: 缺少 zh 键集真源`);
    return problems;
  }
  if (dicts === null || typeof dicts !== 'object' || Array.isArray(dicts)) {
    problems.push(`${label}: 缺少 dicts 汇总`);
    return problems;
  }

  const ids = Object.keys(dicts);
  if (JSON.stringify(ids) !== JSON.stringify(EXPECTED_LANGUAGES)) {
    problems.push(
      `${label}: 语言集合应为 ${EXPECTED_LANGUAGES.join('/')}（按此顺序），实际 ${ids.join('/') || '(空)'}`,
    );
  }

  const baselineKeys = Object.keys(zh).sort();
  if (baselineKeys.length === 0) problems.push(`${label}: zh 字典是空的`);

  for (const [id, dict] of Object.entries(dicts)) {
    if (dict === null || typeof dict !== 'object' || Array.isArray(dict)) {
      problems.push(`${label}: ${id} 不是字典对象`);
      continue;
    }
    const keys = Object.keys(dict).sort();
    if (JSON.stringify(keys) !== JSON.stringify(baselineKeys)) {
      const missing = baselineKeys.filter((key) => !(key in dict));
      const extra = keys.filter((key) => !(key in zh));
      problems.push(
        `${label}.${id}: 键集与 zh 不一致` +
          (missing.length ? `（缺 ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ' …' : ''}）` : '') +
          (extra.length ? `（多 ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ' …' : ''}）` : ''),
      );
      continue;
    }
    // 键集此时已一致，但用并集遍历：少键或多键的模块也能逐条报出具体哪个键有问题。
    for (const key of [...new Set([...baselineKeys, ...keys])]) {
      const value = dict[key];
      if (typeof value !== 'string') {
        problems.push(`${label}.${id}.${key}: 不是字符串`);
        continue;
      }
      if (value.trim() === '') problems.push(`${label}.${id}.${key}: 文案是空白`);
      const expected = placeholdersOf(zh[key] ?? '');
      const actual = placeholdersOf(value);
      if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        problems.push(
          `${label}.${id}.${key}: 占位符是 {${actual.join('}{')}}，与中文的 {${expected.join('}{')}} 不一致` +
            '（插值会失败，UI 里会印出原文占位符）',
        );
      }
      if (!HAN_LANGUAGES.has(id) && CJK.test(value)) {
        problems.push(`${label}.${id}.${key}: 译文里还有中文没翻：${value.slice(0, 40)}`);
      }
    }
  }
  return problems;
}

/**
 * 脚本自身发现语言模块的规则：`src/` 下任一 `locales/index.ts`。
 *
 * @param {string} srcRoot - `src` 目录的绝对路径。
 * @returns {string[]} 语言模块的绝对路径（按路径排序）。
 */
export function discoverLocaleModules(srcRoot) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      // 只认 <...>/locales/index.ts：语言模块的约定位置，不靠维护名单。
      if (entry.name === 'index.ts' && basename(dir) === 'locales') found.push(full);
    }
  };
  walk(srcRoot);
  return found.sort();
}

/**
 * 入口：发现 → 导入 → 逐个检查 → 汇总退出码。
 *
 * @returns {Promise<number>} 进程退出码（0 = 全通过）。
 */
export async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const packageRoot = resolve(here, '..');
  const srcRoot = join(packageRoot, 'src');
  const problems = [];
  let modules = 0;

  for (const file of discoverLocaleModules(srcRoot)) {
    const label = relative(packageRoot, file).replace(/\\/g, '/');
    let module;
    try {
      // .ts 由 Node 的类型剥离直接执行：脚本自身必须在 --experimental-strip-types 下运行。
      module = await import(pathToFileURL(file).href);
    } catch (error) {
      problems.push(`${label}: 无法导入（${error instanceof Error ? error.message : String(error)}）`);
      continue;
    }
    modules += 1;
    problems.push(...checkDictionaries(module, label));
  }

  if (modules === 0) {
    console.log('未发现任何语言模块（src/**/locales/index.ts），检查无意义。');
    return 1;
  }
  if (problems.length > 0) {
    console.log(`语言字典检查失败（${problems.length} 处）：`);
    for (const problem of problems) console.log('  ✗ ' + problem);
    return 1;
  }
  console.log(
    `语言字典检查通过：${modules} 个命名空间 × ${EXPECTED_LANGUAGES.length} 种语言，键集 / 占位符 / 完整性一致。`,
  );
  return 0;
}

// 只在被当作脚本直接运行时执行；被测试 import 时不跑主流程。
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error('语言字典检查异常：', error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
