import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const d = load('src/dictionary.ts');

const entry = (id, term, overrides, extra = {}) => ({
  id, term, caseSensitive: false, priority: 0, overrides, ...extra,
});
const ov = (reading, script, mode) => ({ reading, script, mode });

test('dictionary entries sanitize corrupt storage without breaking', () => {
  const rows = d.sanitizeDictionaryEntries({
    version: 1,
    entries: [
      null,
      { id: 'a', term: '  重  庆 ', priority: 5000, caseSensitive: true,
        overrides: { cosyvoice: { reading: 'chong2 qing4', script: 'pinyin', mode: 'annotation' }, bad: {} } },
      { id: 'a', term: 'duplicate-id' },
      { id: 'bad term', term: '<script>', overrides: {} },
      { id: 'b', term: 'hello', priority: -5000,
        overrides: { cosyvoice: { reading: '', script: 'nope', mode: 'nope' }, ali: { reading: 'ha1 lou5', script: 'text', mode: 'hotword' } } },
      ...Array.from({ length: 600 }, (_, i) => entry(`m${i}`, `t${i}`, { ali: ov('x', 'text', 'hotword') })),
    ],
  });
  assert.equal(rows.length, 500);
  assert.equal(rows[0].id, 'a');
  assert.equal(rows[0].term, '重 庆');
  assert.equal(rows[0].priority, 999);
  assert.equal(rows[0].caseSensitive, true);
  assert.deepEqual(rows[0].overrides, { cosyvoice: ov('chong2 qing4', 'pinyin', 'annotation') });
  assert.equal(rows.some((r) => r.term === '<script>'), false);
  assert.equal(rows[1].term, 'hello');
  assert.equal(rows[1].priority, -999);
  assert.equal(rows[1].overrides.cisyvoice, undefined);
  assert.deepEqual(rows[1].overrides.ali, ov('ha1 lou5', 'text', 'hotword'));

  const parsed = d.parseDictionaryStorage(JSON.stringify({ version: 1, entries: [{ id: 'x', term: '行', overrides: { index25: ov('xing2', 'pinyin', 'annotation') } }] }));
  assert.equal(parsed.length, 1);
  assert.deepEqual(JSON.parse(d.serializeDictionaryStorage(parsed)).entries[0].term, '行');
  assert.deepEqual(d.sanitizeDictionaryEntries('not-an-array'), []);
});

test('project overrides global, global overrides voice legacy, deterministically', () => {
  const sources = {
    voice: [entry('v1', '重庆', { cosyvoice: ov('zhong4 qing4', 'pinyin', 'annotation') }, { priority: 99 })],
    global: [entry('g1', '重庆', { cosyvoice: ov('chong2 qing4', 'pinyin', 'annotation') }, { priority: 1 })],
    project: [entry('p1', '重庆', { cosyvoice: ov('chong2 qing4', 'pinyin', 'annotation') })],
  };
  const res = d.resolveDictionary('重庆', 'cosyvoice', sources);
  assert.equal(res.finalText, '[ch][óng][q][ìng]');
  assert.equal(res.applied.length, 1);
  assert.equal(res.applied[0].entryId, 'p1');
  assert.equal(res.applied[0].scope, 'project');
  assert.equal(res.overridden.length, 2);
  const by = Object.fromEntries(res.overridden.map((o) => [o.entry.id, o]));
  assert.equal(by.g1.byId, 'p1');
  assert.ok(by.g1.reason.includes('项目'));
  assert.equal(by.v1.byId, 'p1');

  // Inside the same scope, higher priority wins; equal priority resolves by id, not array order.
  const global = [
    entry('b', '行', { index25: ov('xing2', 'pinyin', 'annotation') }, { priority: 5 }),
    entry('a', '行', { index25: ov('hang2', 'pinyin', 'annotation') }, { priority: 5 }),
    entry('c', '行', { index25: ov('xing2', 'pinyin', 'annotation') }, { priority: 9 }),
  ];
  const r1 = d.resolveDictionary('行', 'index25', { global });
  assert.equal(r1.finalText, '<行|XING2>');
  assert.equal(r1.applied[0].entryId, 'c');
  assert.deepEqual(r1.overridden.map((o) => o.entry.id).sort(), ['a', 'b']);

  const tie = d.resolveDictionary('行', 'index25', { global: [...global].reverse() });
  assert.equal(tie.finalText, '<行|XING2>');
  assert.equal(tie.applied[0].entryId, 'c');
  const tieOnly = d.resolveDictionary('行', 'index25', { global: [global[0], global[1]] });
  assert.equal(tieOnly.applied[0].entryId, 'a');
  assert.ok(tieOnly.overridden[0].reason.includes('ID'));

  // Without a project entry, global beats legacy voice config.
  const g = d.resolveDictionary('重庆', 'cosyvoice', { global: sources.global, voice: sources.voice });
  assert.equal(g.finalText, '[ch][óng][q][ìng]');
  assert.equal(g.applied[0].entryId, 'g1');
  assert.equal(g.overridden[0].entry.id, 'v1');
});

test('CosyVoice and IndexTTS reuse pronunciation annotations, including CMU and kana', () => {
  const pinyin = entry('a', '重庆', { cosyvoice: ov('chong2 qing4', 'pinyin', 'annotation'), index25: ov('chong2 qing4', 'pinyin', 'annotation') });
  assert.equal(d.resolveDictionary('去重庆', 'cosyvoice', { global: [pinyin] }).finalText, '去[ch][óng][q][ìng]');
  assert.equal(d.resolveDictionary('去重庆', 'index25', { global: [pinyin] }).finalText, '去<重庆|CHONG2 QING4>');

  const cmu = entry('b', 'going', {}, { caseSensitive: false });
  cmu.overrides = {
    cosyvoice: ov('G OW1 . IH0 NG', 'cmu', 'annotation'),
    index25: ov('G OW1 . IH0 NG', 'cmu', 'annotation'),
  };
  assert.equal(d.resolveDictionary('Going home', 'cosyvoice', { global: [cmu] }).finalText, '[G][OW1][IH0][NG] home');
  assert.equal(d.resolveDictionary('Going home', 'index25', { global: [cmu] }).finalText, '<going|G OW1 . IH0 NG> home');

  const kana = entry('c', '漢字', { index25: ov('かんじ', 'kana', 'annotation') });
  assert.equal(d.resolveDictionary('漢字', 'index25', { global: [kana] }).finalText, '<漢字|かんじ>');

  // Invalid readings surface as explicit errors instead of corrupting the text.
  const bad = entry('d', '行', { cosyvoice: ov('xing9', 'pinyin', 'annotation') });
  const res = d.resolveDictionary('行', 'cosyvoice', { global: [bad] });
  assert.equal(res.finalText, '行');
  assert.equal(res.applied.length, 0);
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].entryId, 'd');
});

test('longer terms win overlaps and control markup is never rewritten', () => {
  const rows = [
    entry('short', '中国', { cosyvoice: ov('zhong1 guo2', 'pinyin', 'annotation') }),
    entry('long', '中国人民', { cosyvoice: ov('zhong1 guo2 ren2 min2', 'pinyin', 'annotation') }),
    entry('tag', 'strong', { cosyvoice: ov('si4 chuo1', 'pinyin', 'annotation') }),
    entry('breath', 'breath', { cosyvoice: ov('hu1 xi1', 'pinyin', 'annotation') }),
  ];
  const res = d.resolveDictionary('中国人民 <strong>[breath]</strong>', 'cosyvoice', { global: rows });
  assert.ok(res.finalText.startsWith('[zh][ōng][g][uó][r][én][m][ín]'));
  assert.ok(res.finalText.includes('<strong>'));
  assert.ok(res.finalText.includes('[breath]'));
  assert.equal(res.applied.find((a) => a.entryId === 'short'), undefined);
  assert.equal(res.applied.find((a) => a.entryId === 'tag'), undefined);
  assert.equal(res.applied.find((a) => a.entryId === 'breath'), undefined);
});

test('cloud engines map to hotword, replace and instruction fields', () => {
  const rows = [
    entry('wh', '重庆', { volc: ov('chong2 qing4', 'text', 'hotword') }),
    entry('wi', '银行', { volc: ov('yin2 hang2', 'text', 'instruction') }),
    entry('wr', '行', { volc: ov('xing2', 'text', 'replace') }),
    entry('ah', '重庆', { ali: ov('chong2 qing4', 'text', 'hotword') }),
    entry('ar', '角色', { ali: ov('jue2 se4', 'text', 'replace') }),
    entry('ai', '银行', { ali: ov('yin2 hang2', 'text', 'instruction') }),
    entry('mr', '重启', { minimax: ov('chong2 qi3', 'text', 'replace') }),
  ];

  const volc = d.resolveDictionary('重庆银行行', 'volc', { global: rows });
  assert.equal(volc.finalText, '重庆银行xing2');
  assert.deepEqual(volc.params.pronunciation, [{ from: '重庆', to: 'chong2 qing4' }]);
  assert.equal(volc.params.instruction, '「银行」读作「yin2 hang2」');
  assert.equal(volc.params.replace.length, 0);

  const ali = d.resolveDictionary('重庆角色银行', 'ali', { global: rows });
  assert.equal(ali.finalText, '重庆角色银行');
  assert.deepEqual(ali.params.pronunciation, [{ from: '重庆', to: 'chong2 qing4' }]);
  assert.deepEqual(ali.params.replace, [{ from: '角色', to: 'jue2 se4' }]);
  assert.equal(ali.params.instruction, '「银行」读作「yin2 hang2」');

  const minimax = d.resolveDictionary('请重启服务', 'minimax', { global: rows });
  assert.equal(minimax.finalText, '请chong2 qi3服务');

  const legacy = d.legacyCloudDictionaryEntries('ali', {
    pronunciation: [{ from: '重庆', to: 'zhong4 qing4' }, { from: 'old', to: 'legacy' }],
    replace: [{ from: '角色', to: 'jiao3 se4' }],
  });
  const merged = d.resolveDictionary('重庆 old 角色 银行', 'ali', { global: rows, voice: legacy });
  assert.equal(merged.overridden.length, 2);
  assert.equal(merged.overridden.find((o) => o.entry.term === '重庆').byId, 'ah');
  const params = d.applyResolvedDictionaryToCloudParams('ali', {
    instruction: '温柔一点',
    pronunciation: [{ from: 'keep', to: 'kept' }, { from: '重庆', to: 'zhong4 qing4' }],
    replace: [{ from: '角色', to: 'jiao3 se4' }],
    voice: 'v1',
  }, merged);
  assert.equal(params.voice, 'v1');
  assert.deepEqual(params.pronunciation, [
    { from: '重庆', to: 'chong2 qing4' },
    { from: 'old', to: 'legacy' },
    { from: 'keep', to: 'kept' },
  ]);
  assert.deepEqual(params.replace, [{ from: '角色', to: 'jue2 se4' }]);
  assert.equal(params.instruction, '温柔一点；「银行」读作「yin2 hang2」');

  const volcParams = d.applyResolvedDictionaryToCloudParams('volc', {
    instructions: '',
    pronunciation: [{ from: '重庆', to: 'zhong4 qing4' }],
  }, volc);
  assert.deepEqual(volcParams.pronunciation, [
    { from: '重庆', to: 'chong2 qing4' },
  ]);
  assert.equal(volcParams.instructions, '「银行」读作「yin2 hang2」');
});

test('legacy voice pronunciation config is preserved as the lowest priority', () => {
  const legacy = d.legacyVoiceDictionaryEntries({
    id: 'v1',
    pronunciation: [
      { term: '重庆', reading: 'zhong4 qing4', script: 'pinyin' },
      { from: 'going', to: 'G OW1 . IH0 NG', script: 'cmu' },
    ],
  });
  assert.equal(legacy.length, 2);
  const res = d.resolveDictionary('重庆 going', 'cosyvoice', { voice: legacy });
  assert.equal(res.finalText, '[zh][òng][q][ìng] [G][OW1][IH0][NG]');
  const index = d.resolveDictionary('going', 'index25', { voice: legacy });
  assert.equal(index.finalText, '<going|G OW1 . IH0 NG>');
  const overridden = d.resolveDictionary('重庆', 'cosyvoice', {
    voice: legacy,
    global: [entry('g', '重庆', { cosyvoice: ov('chong2 qing4', 'pinyin', 'annotation') })],
  });
  assert.equal(overridden.finalText, '[ch][óng][q][ìng]');
  assert.equal(overridden.overridden[0].entry.id, 'legacy_voice_v1_0');
});

test('engine modes follow capabilities and case sensitivity is honored', () => {
  assert.deepEqual(d.dictionaryModes('cosyvoice'), ['annotation', 'replace']);
  assert.deepEqual(d.dictionaryModes('minimax'), ['replace']);
  assert.deepEqual(d.dictionaryScripts('index25', 'annotation'), ['pinyin', 'cmu', 'kana']);
  assert.deepEqual(d.dictionaryScripts('ali', 'annotation'), []);

  const cs = entry('cs', 'US', { cosyvoice: ov('you1 es1', 'pinyin', 'replace') }, { caseSensitive: true });
  assert.equal(d.resolveDictionary('us US', 'cosyvoice', { global: [cs] }).finalText, 'us you1 es1');
  const ci = entry('ci', 'us', { cosyvoice: ov('you1 es1', 'pinyin', 'replace') });
  assert.equal(d.resolveDictionary('US', 'cosyvoice', { global: [ci] }).finalText, 'you1 es1');
});

test('override validation reuses existing annotation guards', () => {
  assert.equal(d.validateDictionaryOverride('index25', '行', ov('xing9', 'pinyin', 'annotation')).ok, false);
  assert.equal(d.validateDictionaryOverride('index25', '行', ov('xing2', 'kana', 'annotation')).ok, false);
  assert.equal(d.validateDictionaryOverride('index25', '行', ov('かんじ', 'kana', 'annotation')).ok, true);
  assert.equal(d.validateDictionaryOverride('index25', '行', ov('xing2', 'text', 'annotation')).ok, false);
  assert.equal(d.validateDictionaryOverride('index25', '漢字', ov('かんじ', 'kana', 'annotation')).output, '<漢字|かんじ>');
  assert.equal(d.validateDictionaryOverride('cosyvoice', '行', ov('xing2', 'kana', 'annotation')).ok, false);
  assert.equal(d.validateDictionaryOverride('cosyvoice', '行', ov('xing2', 'pinyin', 'annotation')).output, '[x][íng]');
  assert.equal(d.validateDictionaryOverride('volc', '行', ov('xing2', 'text', 'hotword')).output, '行 → xing2');
});
