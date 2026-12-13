/**
 * 语言字典检查器（scripts/check-i18n.mjs）的自测。
 *
 * 检查器本身必须被检查：一个「永远通过」的检查器比没有更糟——它会让漏翻、占位符错位与
 * 未被挂载的语种一路进到发布链。这里用合成字典逐条覆盖六条规则，不读真实语言包。
 *
 * 跑法：node --test scripts/tests/check-i18n.test.mjs（`npm run test:scripts` 会带上）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { checkDictionaries, placeholdersOf, EXPECTED_LANGUAGES } from '../check-i18n.mjs';

/** 造一份 8 语齐全、内容合法的字典集合（内容都一样，检查器只关心结构与占位符）。 */
function healthy(overrides = {}) {
  const zh = { greet: '你好 {name}', count: '{n} 只宠物' };
  const dict = {
    zh,
    en: { greet: 'Hi {name}', count: '{n} pets' },
    ja: { greet: 'こんにちは {name}', count: '{n} 匹' },
    es: { greet: 'Hola {name}', count: '{n} mascotas' },
    fr: { greet: 'Salut {name}', count: '{n} animaux' },
    de: { greet: 'Hallo {name}', count: '{n} Tiere' },
    ru: { greet: 'Привет {name}', count: '{n} питомцев' },
    pt: { greet: 'Olá {name}', count: '{n} animais' },
  };
  return { NS: 'test.ns', dicts: { ...dict, ...overrides }, zh };
}

describe('placeholdersOf', () => {
  test('取出并排序占位符；重复名也保留', () => {
    assert.deepEqual(placeholdersOf('{b} 和 {a} 与 {b}'), ['a', 'b', 'b']);
    assert.deepEqual(placeholdersOf('没有占位符'), []);
  });
});

describe('checkDictionaries —— 通过路径', () => {
  test('合法字典：零问题，且语言顺序就是约定顺序', () => {
    const problems = checkDictionaries(healthy(), 'test/locales/index.ts');
    assert.deepEqual(problems, []);
    assert.deepEqual(EXPECTED_LANGUAGES, ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']);
  });
});

describe('checkDictionaries —— 每条规则都能抓到问题', () => {
  test('缺键与多键', () => {
    const missing = checkDictionaries(healthy({ de: { greet: 'Hallo {name}' } }), 'x');
    assert.equal(missing.length, 1);
    assert.match(missing[0], /de: 键集与 zh 不一致（缺 count）/);

    const extra = checkDictionaries(healthy({ fr: { greet: 'Salut {name}', count: '{n}', added: 'x' } }), 'x');
    assert.match(extra[0], /fr: 键集与 zh 不一致（多 added）/);
  });

  test('占位符被翻译改写（UI 会印出原文 {name}）', () => {
    const problems = checkDictionaries(healthy({ en: { greet: 'Hi there', count: '{n} pets' } }), 'x');
    assert.equal(problems.length, 1);
    assert.match(problems[0], /en\.greet: 占位符是 \{\}，与中文的 \{name\} 不一致/);
  });

  test('文案被翻成空白', () => {
    const problems = checkDictionaries(healthy({ es: { greet: '   ', count: '{n} mascotas' } }), 'x');
    assert.match(problems[0], /es\.greet: 文案是空白/);
  });

  test('拉丁 / 西里尔语言里残留中文：zh 与 ja 豁免', () => {
    const han = checkDictionaries(healthy({ en: { greet: '你好 {name}', count: '{n} pets' } }), 'x');
    assert.match(han[0], /en\.greet: 译文里还有中文没翻/);

    const jaOk = checkDictionaries(healthy({ ja: { greet: 'こんにちは {name}', count: '{n} 匹' } }), 'x');
    assert.deepEqual(jaOk, [], '日语用汉字书写，不该被判漏翻');
  });

  test('语言集合不对：漏挂一个语种、顺序变了、或多了别的语言', () => {
    const dropped = healthy();
    delete dropped.dicts.ru;
    assert.match(checkDictionaries(dropped, 'x')[0], /语言集合应为 zh\/en\/ja\/es\/fr\/de\/ru\/pt/);

    const reordered = healthy();
    const { zh, en, ja, es, fr, de, ru, pt } = reordered.dicts;
    reordered.dicts = { en, zh, ja, es, fr, de, ru, pt };
    assert.match(checkDictionaries(reordered, 'x')[0], /按此顺序/);
  });

  test('NS 缺失或为空、zh 缺失', () => {
    assert.match(checkDictionaries({ ...healthy(), NS: '' }, 'x')[0], /NS 必须是非空字符串/);
    const noZh = { NS: 'n', dicts: healthy().dicts };
    assert.match(checkDictionaries(noZh, 'x')[0], /缺少 zh 键集真源/);
  });

  test('字典值不是字符串', () => {
    const problems = checkDictionaries(healthy({ pt: { greet: 42, count: '{n} animais' } }), 'x');
    assert.match(problems[0], /pt\.greet: 不是字符串/);
  });
});
