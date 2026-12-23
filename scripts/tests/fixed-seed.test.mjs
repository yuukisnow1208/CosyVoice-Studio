// Fixed per-sentence seed defaults and request plumbing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

process.env.COSYVOICE_PROVIDERS_FILE = new URL('../../shared/providers.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const { SYNTH_DEFAULTS } = load('src/types.ts');
const { buildProviderRequest } = load('src/providers.ts');
const { externalSynthPatch, liveExpressionSignature, presetSignature } = load('src/expression.ts');

test('fixedSentenceSeed defaults on', () => {
  assert.equal(SYNTH_DEFAULTS.fixedSentenceSeed, true);
});

test('provider requests send fixed_sentence_seed, defaulting on', () => {
  const voice = { id: 'v' };
  const base = {
    speed: 1, seed: 42, sentMinLen: 18, textFrontend: true, stream: false,
  };
  const on = buildProviderRequest('index25', '你好', voice, {}, base);
  assert.equal(on.fixed_sentence_seed, true);
  const off = buildProviderRequest('gsv5', '你好', voice, {}, { ...base, fixedSentenceSeed: false });
  assert.equal(off.fixed_sentence_seed, false);
  const vox = buildProviderRequest('voxcpm', '你好', voice, {}, { ...base, fixedSentenceSeed: true });
  assert.equal(vox.seed, 42);
  assert.equal(vox.fixed_sentence_seed, true);
});

test('preset signatures and patches keep fixedSentenceSeed', () => {
  const params = {
    speed: 1, topK: 25, flowSteps: 10, maxRatio: 20, minRatio: 2,
    sentMinLen: 18, sentencePause: 0, textFrontend: true, fixedSentenceSeed: true, lang: 'auto',
  };
  assert.equal(externalSynthPatch('gsv5', params).fixedSentenceSeed, true);
  assert.equal(externalSynthPatch('gsv5', { ...params, fixedSentenceSeed: false }).fixedSentenceSeed, false);

  const legacy = { ...params };
  delete legacy.fixedSentenceSeed;
  const live = liveExpressionSignature('cosyvoice', {
    chips: [], customInstruct: '', synthParams: { ...params, seed: null },
  });
  const preset = presetSignature({
    id: 'p', name: 'p', engine: 'cosyvoice', chips: [], customInstruct: '',
    params: legacy, createdAt: 0,
  });
  assert.equal(live, preset);
});
