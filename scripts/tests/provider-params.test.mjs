// Provider switch parameters stay editable and reach the worker payload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const {
  PROVIDERS_MANIFEST,
  sanitizeProviderParams,
  providerParamDefaults,
  buildProviderRequest,
  supportsCapability,
} = load('src/providers.ts');

test('VoxCPM switches survive sanitizing instead of snapping to defaults', () => {
  assert.equal(providerParamDefaults('voxcpm').normalize, false);
  assert.equal(providerParamDefaults('voxcpm').retryBadcase, true);

  const on = sanitizeProviderParams('voxcpm', { normalize: true, retryBadcase: false });
  assert.equal(on.normalize, true);
  assert.equal(on.retryBadcase, false);

  const fallback = sanitizeProviderParams('voxcpm', { normalize: 'yes', retryBadcase: null });
  assert.equal(fallback.normalize, false);
  assert.equal(fallback.retryBadcase, true);
});

test('VoxCPM sanitized switches reach the backend request keys', () => {
  const params = sanitizeProviderParams('voxcpm', { normalize: true, retryBadcase: false });
  const req = buildProviderRequest(
    'voxcpm',
    '测试',
    { id: 'voice-1' },
    params,
    { speed: 1, seed: 1, sentMinLen: 10, textFrontend: true, stream: false },
  );
  assert.equal(req.normalize, true);
  assert.equal(req.retry_badcase, false);
});

test('only CosyVoice3 advertises local voice conversion', () => {
  const vc = PROVIDERS_MANIFEST.local.filter((p) => supportsCapability(p.id, 'vc')).map((p) => p.id);
  assert.deepEqual(vc, ['cosyvoice']);
});
