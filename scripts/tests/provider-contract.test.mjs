// Capability contract: provider metadata and UI/request options stay aligned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const {
  PROVIDERS_MANIFEST,
  providerById,
  providerDialects,
  providerLanguageOptions,
  providerNormalizePromptLang,
  providerUsesPromptLang,
  buildProviderRequest,
  sanitizeProviderParams,
  supportsCapability,
} = load('src/providers.ts');

test('every provider carries verification metadata and consistent experimental flags', () => {
  for (const group of ['cloud', 'local']) {
    for (const p of PROVIDERS_MANIFEST[group]) {
      assert.ok(p.verification?.version, `${p.id} verification.version`);
      assert.match(p.verification.checked_at, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(p.verification.method);
      assert.ok(Array.isArray(p.experimental));
      for (const cap of p.experimental) {
        assert.ok(Object.hasOwn(p.capabilities || {}, cap), `${p.id} experimental cap ${cap}`);
      }
    }
  }
});

test('IndexTTS-2.5 only advertises its five upstream languages', () => {
  const p = providerById('index25');
  assert.deepEqual(p.languages, ['auto', 'zh', 'en', 'ja', 'es', 'ar']);
  assert.ok(!providerLanguageOptions('index25').some((o) => o.value === 'yue'));
  assert.equal(sanitizeProviderParams('index25', { lang: 'yue' }).lang, 'auto');
  assert.equal(providerNormalizePromptLang('index25', 'yue'), 'auto');
  assert.equal(supportsCapability('index25', 'vllm_external'), true);
  assert.ok(p.experimental.includes('vllm_external'));
});

test('VoxCPM2 declares 30 languages and Chinese dialects separately', () => {
  const p = providerById('voxcpm');
  assert.equal(p.languages.length, 31); // auto + 30 languages
  assert.equal(p.language_options.length, 31);
  for (const code of ['zh', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'ar', 'ru', 'vi', 'th']) {
    assert.ok(p.languages.includes(code), code);
  }
  const dialects = providerDialects('voxcpm').map((d) => d.value);
  assert.equal(dialects.length, 9);
  assert.ok(dialects.includes('yue'));
  assert.ok(!p.languages.includes('yue'));
});

test('GPT-SoVITS V5 split strategies cover every worker branch', () => {
  const split = providerById('gsv5').param_schema.find((f) => f.key === 'splitMethod');
  assert.deepEqual(split.options.map((o) => o.value), ['cut0', 'cut1', 'cut2', 'cut3', 'cut4', 'cut5']);
});

test('prompt language only reaches engines that consume it', () => {
  assert.equal(providerUsesPromptLang('cosyvoice'), true);
  assert.equal(providerUsesPromptLang('gsv5'), true);
  assert.equal(providerUsesPromptLang('index25'), false);
  assert.equal(providerUsesPromptLang('voxcpm'), false);

  assert.equal(providerNormalizePromptLang('gsv5', 'yue'), 'yue');
  assert.equal(providerNormalizePromptLang('gsv5', 'ko'), 'ko');
  assert.equal(providerNormalizePromptLang('cosyvoice', 'yue'), 'auto');

  const index = buildProviderRequest(
    'index25', '你好', { id: 'v', prompt_lang: 'yue' }, sanitizeProviderParams('index25', {}),
    { speed: 1, seed: 1, sentMinLen: 10, textFrontend: true, stream: false },
  );
  assert.equal(index.prompt_lang, 'auto');
});
