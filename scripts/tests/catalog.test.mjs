// Task 5: cloud voice catalogs and language lists (renderer data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { load, ROOT } from './_load.mjs';

const {
  VOLC_VOICES,
  ALI_VOICES,
  VOLC_DEFAULT_VOICE,
  ALI_DEFAULT_VOICE,
  VOLC_LANGUAGES,
  ALI_LANGUAGE_HINTS,
  ALI_MODELS,
  VOLC_CATEGORIES,
  voicesForAli,
  langLabel,
} = load('src/cloud/catalog.ts');

test('543 volc voices, unique ids, all end _v3_uranus_bigtts', () => {
  assert.equal(VOLC_VOICES.length, 543);
  const ids = VOLC_VOICES.map((v) => v.id);
  assert.equal(new Set(ids).size, ids.length, 'volc voice ids must be unique');
  for (const v of VOLC_VOICES) {
    assert.match(v.id, /_v3_uranus_bigtts$/, `${v.id} is not a 3.0 preset voice`);
    assert.ok(v.name.length > 0, `${v.id} has no name`);
    assert.ok(['female', 'male', ''].includes(v.gender), `${v.id} has bad gender ${v.gender}`);
    assert.ok(Array.isArray(v.langs) && v.langs.length > 0, `${v.id} has no langs`);
    assert.ok(v.desc.length <= 60, `${v.id} desc is ${v.desc.length} chars`);
  }
});

test('volc desc has no duplicated accent parenthetical', () => {
  for (const v of VOLC_VOICES) {
    assert.doesNotMatch(v.desc, /（([^（）]+)）（\1）/, `${v.id}: ${v.desc}`);
    const adjacent = /（([^（）]+)）（([^（）]+)）/.exec(v.desc);
    if (adjacent) assert.notEqual(adjacent[1], adjacent[2], `${v.id}: ${v.desc}`);
    assert.ok(!v.desc.includes('标准阿拉伯语'), `${v.id}: ${v.desc}`);
  }
  const brazil = VOLC_VOICES.find((v) => v.id === 'multi_female_ana_v3_uranus_bigtts');
  assert.ok(brazil, 'known Brazilian voice missing');
  assert.equal((brazil.desc.match(/葡萄牙语（巴西）/g) || []).length, 1, brazil.desc);
  assert.ok(brazil.desc.startsWith('葡萄牙语（巴西）'), brazil.desc);
  const arabic = VOLC_VOICES.find((v) => v.id === 'multi_female_fatma_v3_uranus_bigtts');
  assert.ok(arabic, 'known standard-Arabic voice missing');
  assert.ok(arabic.desc.startsWith('阿拉伯语（标准）'), arabic.desc);
});

test('177 ali voices, unique ids, each has ≥1 model', () => {
  assert.equal(ALI_VOICES.length, 177);
  const ids = ALI_VOICES.map((v) => v.id);
  assert.equal(new Set(ids).size, ids.length, 'ali voice ids must be unique');
  const modelIds = ALI_MODELS.map((m) => m.id);
  for (const v of ALI_VOICES) {
    assert.ok(Array.isArray(v.models) && v.models.length >= 1, `${v.id} has no model`);
    for (const m of v.models) assert.ok(modelIds.includes(m), `${v.id} has unknown model ${m}`);
    assert.ok(['female', 'male', ''].includes(v.gender), `${v.id} has bad gender ${v.gender}`);
    assert.ok(v.desc.length <= 60, `${v.id} desc is ${v.desc.length} chars`);
    assert.equal(typeof v.instruct, 'boolean', `${v.id} instruct is not boolean`);
    assert.equal(typeof v.ssml, 'boolean', `${v.id} ssml is not boolean`);
    assert.equal(typeof v.langHints, 'boolean', `${v.id} langHints is not boolean`);
  }
  // the three English system voices and the ten Qwen3 presets lack instruction/SSML
  assert.deepEqual(
    ALI_VOICES.filter((v) => !v.instruct).map((v) => v.id).sort(),
    [
      'Chelsie', 'Cherry', 'Ethan', 'Kai', 'Maia', 'Momo', 'Moon', 'Nofish', 'Serena', 'Vivian',
      'loongeva_v3.6', 'loongjohn', 'loongmary',
    ],
  );
  assert.ok(ALI_VOICES.every((v) => v.ssml === v.instruct));
  assert.deepEqual(
    ALI_VOICES.filter((v) => v.langHints).map((v) => v.id).sort(),
    [
      'Chelsie', 'Cherry', 'Ethan', 'Kai', 'Maia', 'Momo', 'Moon', 'Nofish', 'Serena', 'Vivian',
      'longanfengyue_v3.1', 'longanhuan_v3.1', 'longanlingxin_v3.1', 'xunanchuan_v3.1',
    ],
  );
  const qwen3 = voicesForAli('qwen3-tts-flash');
  assert.equal(qwen3.length, 10);
  assert.ok(qwen3.every((v) => v.instruct === false && v.ssml === false && v.langHints === true));
  assert.ok(qwen3.some((v) => v.id === 'Cherry'));
});

test('defaults exist and match models', () => {
  const volc = VOLC_VOICES.find((v) => v.id === VOLC_DEFAULT_VOICE);
  assert.ok(volc, `VOLC_DEFAULT_VOICE ${VOLC_DEFAULT_VOICE} not found`);
  assert.equal(volc.gender, 'female');
  assert.equal(volc.category, '通用场景');
  assert.ok(volc.langs.includes('zh'));

  assert.deepEqual(
    Object.keys(ALI_DEFAULT_VOICE).sort(),
    ALI_MODELS.map((m) => m.id).sort(),
  );
  for (const m of ALI_MODELS) {
    const id = ALI_DEFAULT_VOICE[m.id];
    const hit = voicesForAli(m.id).find((v) => v.id === id);
    assert.ok(hit, `${m.id} default ${id} must be in that model's list`);
    assert.equal(hit.instruct, m.id !== 'qwen3-tts-flash', `${m.id} default ${id} instruction flag`);
    assert.ok(hit.langs.includes('zh'), `${m.id} default ${id} should be Chinese`);
  }
});

test('voicesForAli filters', () => {
  const expected = {
    'qwen-audio-3.1-tts-plus': 4,
    'qwen-audio-3.1-tts-flash': 153,
    'qwen-audio-3.0-tts-plus': 2,
    'qwen-audio-3.0-tts-flash': 12,
    'qwen3-tts-flash': 10,
  };
  for (const m of ALI_MODELS) {
    const list = voicesForAli(m.id);
    assert.equal(list.length, expected[m.id], `${m.id} count`);
    assert.ok(list.every((v) => v.models.includes(m.id)), `${m.id} leak`);
  }
  // the four multilingual ids are shared by 3.1 plus and flash
  assert.deepEqual(voicesForAli('qwen-audio-3.1-tts-plus').map((v) => v.id).sort(), [
    'longanfengyue_v3.1',
    'longanhuan_v3.1',
    'longanlingxin_v3.1',
    'xunanchuan_v3.1',
  ]);
  assert.deepEqual(voicesForAli('qwen-audio-3.0-tts-plus').map((v) => v.id).sort(), [
    'longanlingxin',
    'longanlufeng',
  ]);
});

test('language lists start with auto / empty and have unique codes', () => {
  assert.deepEqual(VOLC_LANGUAGES[0], { code: 'auto', label: '自动识别' });
  assert.deepEqual(VOLC_LANGUAGES.slice(1, 6).map((l) => l.code), ['zh', 'en', 'ja', 'ko', 'yue']);
  assert.equal(ALI_LANGUAGE_HINTS[0].code, '');
  assert.equal(ALI_LANGUAGE_HINTS[0].label, '不指定');

  for (const [name, list] of [
    ['VOLC_LANGUAGES', VOLC_LANGUAGES],
    ['ALI_LANGUAGE_HINTS', ALI_LANGUAGE_HINTS],
  ]) {
    const codes = list.map((l) => l.code);
    assert.equal(new Set(codes).size, codes.length, `${name} codes must be unique`);
    for (const l of list) assert.ok(l.label.trim().length > 0, `${name} ${l.code} has no label`);
  }

  assert.ok(VOLC_LANGUAGES.some((l) => l.code === 'zh-CN-x-sichuan'));
  assert.ok(VOLC_LANGUAGES.some((l) => l.code === 'en-GB'));
  assert.ok(ALI_LANGUAGE_HINTS.some((l) => l.code === 'other'));
  assert.ok(ALI_LANGUAGE_HINTS.some((l) => l.code === 'zh-sc'));

  assert.equal(langLabel('zh-CN-x-sichuan'), '四川话');
  assert.equal(langLabel('zh-CN-x-shanghai'), '上海话');
  assert.equal(langLabel('fil'), '菲律宾语');
  assert.equal(langLabel('unknown-code'), 'unknown-code');
});

test('categories and models metadata', () => {
  assert.deepEqual(VOLC_CATEGORIES, [
    '通用场景',
    '客服场景',
    '教学场景',
    '有声阅读',
    '视频配音',
    '陪聊',
    '角色扮演',
    '趣味口音',
    '多语种预置音色',
  ]);
  assert.equal(ALI_MODELS.length, 5);
  for (const m of ALI_MODELS) {
    assert.ok(m.label.length > 0);
    assert.ok(m.hint.length > 0);
  }
});

test('json files under 120 KB each', () => {
  for (const file of ['volc-voices.json', 'ali-voices.json']) {
    const size = statSync(join(ROOT, 'src', 'cloud', file)).size;
    assert.ok(size < 120 * 1024, `${file} is ${size} bytes`);
  }
});