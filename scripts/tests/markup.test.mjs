// Markup vocabulary and sanitizer tests (Task 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, ROOT } from './_load.mjs';

const markup = load('electron/cloud/markup.ts');
const types = load('src/types.ts');

test('volc has 82 tags, 36 closed', () => {
  assert.equal(markup.MARKUP.volc.length, 82);
  assert.equal(markup.MARKUP.volc.filter((t) => t.closed === true).length, 36);
  assert.equal(markup.MARKUP.volc.filter((t) => t.kind === 'control').length, 54);
  assert.equal(markup.MARKUP.volc.filter((t) => t.kind === 'sound').length, 28);
});

test('ali has 30 tags', () => {
  assert.equal(markup.MARKUP.ali.length, 30);
  assert.equal(markup.MARKUP.ali.filter((t) => t.kind === 'control').length, 23);
  assert.equal(markup.MARKUP.ali.filter((t) => t.kind === 'sound').length, 7);
});

test('local matches TAG_INSERTS', () => {
  const src = readFileSync(join(ROOT, 'src', 'types.ts'), 'utf8');
  const start = src.indexOf('export const TAG_INSERTS');
  const block = src.slice(start, src.indexOf('];', start));
  const tagValues = [...block.matchAll(/tag:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(markup.MARKUP.local.map((t) => t.tag), tagValues);
});

test('localChips matches INSTRUCT_CHIPS e/s/v/t', () => {
  const want = types.INSTRUCT_CHIPS
    .filter((c) => ['e', 's', 'v', 't'].includes(c.group))
    .map((c) => ({ label: c.label, group: c.group }));
  assert.deepEqual(markup.MARKUP.localChips, want);
});

test('sanitize keeps unknown brackets', () => {
  const r = markup.sanitizeForEngine('见[1]和[注]，[happy]好', 'ali');
  assert.equal(r.text, '见[1]和[注]，好');
  assert.deepEqual(r.ignored, ['[happy]']);
});

test('sanitize volc closed set drops [bored]', () => {
  const r = markup.sanitizeForEngine('[bored]好', 'volc', { volcClosedSet: true });
  assert.equal(r.text, '好');
  assert.deepEqual(r.ignored, ['[bored]']);
  // Without the closed set the tag is supported and kept.
  const open = markup.sanitizeForEngine('[bored]好', 'volc', { volcClosedSet: false });
  assert.equal(open.text, '[bored]好');
  assert.deepEqual(open.ignored, []);
});

test('ssml strips all known bracket tags', () => {
  const r = markup.sanitizeForEngine('[happy]你好[sighs]世界', 'volc', { ssml: true });
  assert.equal(r.text, '你好世界');
  assert.deepEqual(r.ignored, ['[happy]', '[sighs]']);
});

test('ssml strips every known token for cloud engines', () => {
  for (const engine of ['volc', 'ali']) {
    const r = markup.sanitizeForEngine('<strong>好</strong>[happy]<break time="500ms"/>', engine, {
      ssml: true,
    });
    assert.equal(r.text, '好<break time="500ms"/>', engine);
    assert.deepEqual(r.ignored, ['<strong>', '</strong>', '[happy]'], engine);
  }

  // known-invalid self-closing tokens are removed too
  const stray = markup.sanitizeForEngine('<strong/>好<laughter/>', 'volc', { ssml: true });
  assert.equal(stray.text, '好');
  assert.deepEqual(stray.ignored, ['<strong/>', '<laughter/>']);

  // real SSML elements are not known tokens and survive untouched
  const doc = markup.sanitizeForEngine(
    '<speak><phoneme alphabet="py" ph="bei3 jing1">北京</phoneme><sub alias="世界贸易组织">WTO</sub></speak>',
    'ali',
    { ssml: true },
  );
  assert.equal(
    doc.text,
    '<speak><phoneme alphabet="py" ph="bei3 jing1">北京</phoneme><sub alias="世界贸易组织">WTO</sub></speak>',
  );
  assert.deepEqual(doc.ignored, []);

  // local sanitizing is unchanged: only known bracket tags are stripped
  const local = markup.sanitizeForEngine('<strong>好</strong>[happy]', 'local', { ssml: true });
  assert.equal(local.text, '<strong>好</strong>');
  assert.deepEqual(local.ignored, ['[happy]']);
});

test('local pair tags removed for cloud', () => {
  const r = markup.sanitizeForEngine('<strong>重</strong>点', 'volc');
  assert.equal(r.text, '重点');
  assert.deepEqual(r.ignored, ['<strong>', '</strong>']);
});

test('plainForCompare ignores tags and punctuation', () => {
  assert.equal(
    markup.plainForCompare('[happy]你好，世界！<strong>重</strong>点'),
    markup.plainForCompare('你好世界重点'),
  );
  // Unknown bracket text survives sanitizing but its punctuation is dropped here.
  assert.equal(markup.plainForCompare('见[1]'), '见1');
});

test('volc token list is exact', () => {
  const expected = [
    // control (54)
    '[happy]', '[commanding]', '[indifferent]',
    '[excited]', '[pleading]', '[very low pitch]',
    '[bored]', '[reassuring]', '[low pitch]',
    '[sad]', '[sarcastic]', '[high pitch]',
    '[distressed]', '[laughing]', '[very high pitch]',
    '[angry]', '[crying]', '[very slow]',
    '[nervous]', '[disappointed]', '[slow]',
    '[fearful]', '[hopeless]', '[fast]',
    '[panicked]', '[desperate]', '[very fast]',
    '[surprised]', '[frustrated]', '[very quiet]',
    '[disgusted]', '[worried]', '[quiet]',
    '[curious]', '[embarrassed]', '[loud]',
    '[puzzled]', '[guilty]', '[very loud]',
    '[confident]', '[thoughtful]', '[whispering]',
    '[soft]', '[shouting]', '[muttering]',
    '[weak]', '[tired]', '[in pain]',
    '[panting]', '[trembling]', '[stammering]',
    '[sympathetic]', '[serious]', '[hurried]',
    // paralinguistic (28)
    '[laughs]', '[sighs]', '[chuckles]', '[pants]',
    '[giggles]', '[wheezing]', '[whimpers]', '[clears throat]',
    '[cries]', '[coughs]', '[sobs]', '[grunts]',
    '[wails]', '[groans]', '[screams]', '[sniffs]',
    '[scoffs]', '[sneezes]', '[inhales]', '[smacks lips]',
    '[inhales deeply]', '[clicks tongue]', '[gasps]', '[yawns]',
    '[exhales]', '[laughing hysterically]', '[exhales sharply]', '[swallows]',
  ];
  assert.deepEqual(markup.MARKUP.volc.map((t) => t.tag), expected);
});

test('volc closed set is exact', () => {
  const expected = [
    '[happy]', '[excited]', '[sad]', '[sarcastic]', '[angry]', '[crying]',
    '[nervous]', '[fearful]', '[panicked]', '[desperate]', '[surprised]',
    '[frustrated]', '[disgusted]', '[whispering]', '[shouting]', '[muttering]',
    '[tired]', '[trembling]', '[stammering]',
    '[laughs]', '[sighs]', '[chuckles]', '[pants]', '[giggles]', '[wheezing]',
    '[clears throat]', '[coughs]', '[sobs]', '[groans]', '[sniffs]', '[scoffs]',
    '[sneezes]', '[inhales deeply]', '[gasps]', '[yawns]', '[exhales sharply]',
  ];
  assert.deepEqual(markup.MARKUP.volc.filter((t) => t.closed === true).map((t) => t.tag), expected);
});

test('ali token list is exact', () => {
  const expected = [
    // control (23)
    '[sad]', '[amazed]', '[deep and loud shouting]', '[trembling]', '[angry]',
    '[excited]', '[sarcastic]', '[curious]', '[like dracula]', '[bored]',
    '[tired]', '[scornful]', '[shouting]', '[asmr]', '[panicked]',
    '[mischievously]', '[empathetic]', '[whispers]', '[reluctantly]', '[crying]',
    '[serious]', '[very slowly]', '[very fast]',
    // rich-language (7)
    '[gasp]', '[sighing]', '[clears throat]', '[giggles]', '[laughing]',
    '[cough]', '[snorts]',
  ];
  assert.deepEqual(markup.MARKUP.ali.map((t) => t.tag), expected);
});

test('self-closing pair tokens are invalid everywhere', () => {
  assert.deepEqual(
    markup.findTags('<strong/>x<laughter/>'),
    [{ token: '<strong/>', index: 0 }, { token: '<laughter/>', index: 10 }],
  );
  const r = markup.sanitizeForEngine('a<strong/>b<laughter/>c', 'local');
  assert.equal(r.text, 'abc');
  assert.deepEqual(r.ignored, ['<strong/>', '<laughter/>']);
  // </name/> is not one of the three allowed angle forms.
  assert.deepEqual(markup.findTags('</strong/>'), []);
});