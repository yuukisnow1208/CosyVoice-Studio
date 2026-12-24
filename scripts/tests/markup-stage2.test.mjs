// Stage 2: markup/tag filtering shared by frontend and server sanitizers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const markup = load('electron/cloud/markup.ts');
const volc = load('electron/cloud/volc.ts');
const hf = load('src/historyFormat.ts');

const VOLC_VOICE = 'multi_female_tuanzi_v3_uranus_bigtts';

function volcParams(over = {}) {
  return {
    voiceId: VOLC_VOICE,
    languageCode: 'zh',
    sampleRate: 24000,
    speed: 1,
    volume: 1,
    pitch: 0,
    instructions: '',
    fidelityBoost: false,
    dialectBoost: false,
    similarityBoost: false,
    textNormalization: true,
    markdownFilter: false,
    inlineTags: true,
    silenceMs: 0,
    pronunciation: [],
    ssml: false,
    sessionId: 's1',
    watermark: false,
    ...over,
  };
}

test('tagsFor derives inline vocabularies from the same source and respects inlineTags:false', () => {
  assert.equal(markup.tagsFor('volc').length, 82);
  assert.equal(markup.tagsFor('volc', { volcClosedSet: true }).length, 36);
  assert.equal(markup.tagsFor('volc', { inlineTags: true }).length, 82);
  assert.deepEqual(markup.tagsFor('volc', { inlineTags: false }), []);
  assert.equal(markup.tagsFor('ali').length, 30);
  assert.deepEqual(markup.tagsFor('ali', { inlineTags: false }), []);
  assert.deepEqual(markup.tagsFor('minimax'), []);
  assert.deepEqual(markup.tagsFor('minimax', { inlineTags: true }), []);
  // Closed set is a strict subset of the open set.
  const open = new Set(markup.tagsFor('volc').map((t) => t.tag));
  assert.ok(markup.tagsFor('volc', { volcClosedSet: true }).every((t) => t.closed && open.has(t.tag)));
});

test('sanitizeForEngine inlineTags:false strips every known tag but keeps unknown text', () => {
  const input = '见[1]和[注]，[happy]你好<strong>世界</strong>[sighs]';
  for (const engine of ['volc', 'ali']) {
    const off = markup.sanitizeForEngine(input, engine, { inlineTags: false });
    assert.equal(off.text, '见[1]和[注]，你好世界', engine);
    for (const token of ['[happy]', '<strong>', '</strong>', '[sighs]']) {
      assert.ok(off.ignored.includes(token), `${engine} removes ${token}`);
    }
  }

  const volcOn = markup.sanitizeForEngine('[happy]你好[sighs]', 'volc', { inlineTags: true });
  assert.equal(volcOn.text, '[happy]你好[sighs]');
  assert.deepEqual(volcOn.ignored, []);

  const closed = markup.sanitizeForEngine('[happy][bored]你好', 'volc', {
    volcClosedSet: true,
    inlineTags: true,
  });
  assert.equal(closed.text, '[happy]你好');
  assert.deepEqual(closed.ignored, ['[bored]']);

  // MiniMax has no inline vocabulary: known tags are always stripped, unknown kept.
  const mm = markup.sanitizeForEngine('[happy]见[1]', 'minimax');
  assert.equal(mm.text, '见[1]');
  assert.deepEqual(mm.ignored, ['[happy]']);
});

test('SSML still wins over inlineTags and preserves real SSML elements', () => {
  const r = markup.sanitizeForEngine(
    '[happy]<strong>好</strong><break time="200ms"/><phoneme ph="ni">你</phoneme>',
    'volc',
    { ssml: true, inlineTags: true },
  );
  assert.equal(r.text, '好<break time="200ms"/><phoneme ph="ni">你</phoneme>');
  assert.deepEqual(r.ignored, ['[happy]', '<strong>', '</strong>']);

  const local = markup.sanitizeForEngine('<strong>好</strong>[happy]', 'local', { ssml: true });
  assert.equal(local.text, '<strong>好</strong>');
  assert.deepEqual(local.ignored, ['[happy]']);
});

test('volc body mirrors inlineTags/SSML exclusivity', () => {
  const on = volc.buildVolcBody('你好', volcParams({ inlineTags: true, ssml: false }), {
    sessionId: 's1',
    last: true,
  });
  assert.equal(on.enable_inline_tag, true);
  assert.equal('ssml' in on, false);
  assert.equal(on.text, '你好');

  const off = volc.buildVolcBody('你好', volcParams({ inlineTags: false, ssml: false }), {
    sessionId: 's1',
    last: true,
  });
  assert.equal(off.enable_inline_tag, false);
  assert.equal(off.text, '你好');

  const ssml = volc.buildVolcBody('<speak>你好</speak>', volcParams({ inlineTags: true, ssml: true }), {
    sessionId: 's1',
    last: true,
  });
  assert.equal(ssml.enable_inline_tag, false);
  assert.equal('text' in ssml, false);
  assert.equal(ssml.ssml, '<speak>你好</speak>');
});

test('history snapshot sanitization matches the inlineTags/SSML mode', () => {
  const base = {
    kind: 'tts',
    engine: 'volc',
    text: '[happy]你好[sighs]世界',
    seed: null,
    fixedSentenceSeed: null,
    appVersion: '0.11.0',
    generatedAt: 1700000000000,
  };

  const inlineOff = hf.buildGenerationSnapshot({
    ...base,
    params: volcParams({ inlineTags: false }),
  });
  assert.equal(inlineOff.text.normalizedHash, hf.hashText('你好世界'));
  assert.deepEqual(inlineOff.text.ignoredTags, ['[happy]', '[sighs]']);

  const inlineOn = hf.buildGenerationSnapshot({
    ...base,
    params: volcParams({ inlineTags: true }),
  });
  assert.equal(inlineOn.text.normalizedHash, hf.hashText('[happy]你好[sighs]世界'));
  assert.deepEqual(inlineOn.text.ignoredTags, []);

  const ssml = hf.buildGenerationSnapshot({
    ...base,
    text: '<speak>[happy]你好</speak>',
    params: volcParams({ ssml: true, inlineTags: true }),
  });
  assert.equal(ssml.text.normalizedHash, hf.hashText('<speak>你好</speak>'));
  assert.deepEqual(ssml.text.ignoredTags, ['[happy]']);

  const closed = hf.buildGenerationSnapshot({
    ...base,
    text: '[happy][bored]你好',
    params: volcParams({ fidelityBoost: true, inlineTags: true }),
  });
  assert.equal(closed.text.normalizedHash, hf.hashText('[happy]你好'));
  assert.deepEqual(closed.text.ignoredTags, ['[bored]']);
});
