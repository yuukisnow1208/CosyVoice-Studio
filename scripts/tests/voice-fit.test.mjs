// Engine reference limits and shared-voice fit (GPT-SoVITS V5 is 3~10 s).
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const {
  providerPromptAutoTrim,
  providerPromptMaxSeconds,
  providerPromptMinSeconds,
} = load('src/providers.ts');
const { voiceFit, voiceFitTitle } = load('src/voiceFit.ts');

function voice(duration, extra = {}) {
  return {
    id: 'v', name: '测试', duration, prompt_text: '样本文字', source: 'preset', ...extra,
  };
}

test('GPT-SoVITS V5 declares its real 3~10 s reference window', () => {
  assert.equal(providerPromptMinSeconds('gsv5'), 3);
  assert.equal(providerPromptMaxSeconds('gsv5'), 10);
  assert.equal(providerPromptAutoTrim('gsv5'), true);
  assert.equal(providerPromptMinSeconds('cosyvoice'), 0);
  assert.equal(providerPromptAutoTrim('cosyvoice'), false);
});

test('a shared 12 s voice is usable on GPT-SoVITS V5 through auto-trim', () => {
  const fit = voiceFit(voice(12), 'gsv5');
  assert.equal(fit.status, 'warn');
  assert.equal(fit.overLimit, true);
  assert.ok(fit.hints.some((h) => h.includes('截取前 9.9 秒')));
  assert.ok(!voiceFitTitle(fit).includes('上限'));
  assert.equal(voiceFit(voice(12), 'cosyvoice').status, 'ready');
});

test('a voice shorter than the GPT-SoVITS V5 minimum is blocked with the real bound', () => {
  const fit = voiceFit(voice(2.5), 'gsv5');
  assert.equal(fit.status, 'blocked');
  assert.ok(fit.reason.includes('下限 3 秒'));
  assert.equal(voiceFit(voice(8.76), 'gsv5').status, 'ready');
});
