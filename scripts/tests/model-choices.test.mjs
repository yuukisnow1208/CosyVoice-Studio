import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const { cosyModelChoiceView, variantFamilyChoiceView } = load('src/modelChoices.ts');

const WEIGHTS = [
  { id: 'llm.pt', label: 'Base 基础版', size_gb: 1.25 },
  { id: 'llm.rl.pt', label: 'RL（推荐）', size_gb: 1.89 },
];

function cosy(overrides = {}) {
  return cosyModelChoiceView({
    models: WEIGHTS,
    inferEngine: 'torch',
    ovModelDir: 'C:/models/ov',
    healthModel: 'llm.rl.pt',
    familyActive: true,
    online: true,
    bootStateNote: '',
    busy: false,
    ...overrides,
  });
}

test('CosyVoice Base / RL active state follows torch health model', () => {
  const base = cosy({ healthModel: 'llm.pt' });
  assert.deepEqual(base.options.map((o) => o.id), ['base', 'rl', 'ov']);
  assert.equal(base.options[0].active, true);
  assert.equal(base.options[1].active, false);
  assert.equal(base.options[2].active, false);
  assert.match(base.options[0].sub, /PyTorch 引擎/);
  assert.equal(base.familySub, 'Base 基础版 · 1.25 GB');

  const rl = cosy({ healthModel: 'llm.rl.pt' });
  assert.equal(rl.options[0].active, false);
  assert.equal(rl.options[1].active, true);
  assert.equal(rl.options[2].active, false);
  assert.equal(rl.familySub, 'RL（推荐） · 1.89 GB');
});

test('CosyVoice OV is a model choice driven by the OpenVINO engine', () => {
  const view = cosy({ inferEngine: 'ov-igpu', healthModel: 'llm.rl.pt' });
  assert.equal(view.options[0].active, false);
  assert.equal(view.options[1].active, false);
  assert.equal(view.options[2].active, true);
  assert.equal(view.options[2].label, 'OV（OpenVINO）');
  assert.equal(view.options[2].sub, '仅 OpenVINO 引擎 · 已安装');
  assert.equal(view.familySub, 'OV（OpenVINO） · 仅 OpenVINO');
  assert.equal(view.options[2].disabled, false);
});

test('CosyVoice OV without downloaded model is unavailable with downloads hint', () => {
  const view = cosy({ inferEngine: 'torch', ovModelDir: '' });
  const ov = view.options[2];
  assert.equal(ov.missing, true);
  assert.equal(ov.disabled, true);
  assert.match(ov.sub, /设置 → 下载管理/);
  assert.equal(view.available, true);
  assert.equal(view.familySub, 'RL（推荐） · 1.89 GB');
});

test('CosyVoice options keep all entries visible but disabled while booting or offline', () => {
  const booting = cosy({ online: false, bootStateNote: '后端启动中…', models: [], ovModelDir: '', healthModel: '' });
  assert.equal(booting.familySub, '后端启动中…');
  assert.equal(booting.options.length, 3);
  assert.ok(booting.options.every((o) => o.disabled));
  assert.equal(booting.available, false);

  const offline = cosy({ online: false, bootStateNote: '后端离线' });
  assert.equal(offline.familySub, '后端离线');
  assert.ok(offline.options.every((o) => o.disabled));
  assert.equal(offline.options[1].missing, false);
});

test('CosyVoice empty install reports no weights and no active option', () => {
  const view = cosy({ models: [], ovModelDir: '', inferEngine: 'torch', healthModel: 'not_loaded' });
  assert.equal(view.available, false);
  assert.equal(view.familySub, '未检测到模型权重');
  assert.ok(view.options.every((o) => !o.active && o.missing && o.disabled));
});

test('GPT-SoVITS variants nest under one family with active variant and disabled missing state', () => {
  const variants = [
    { id: 'v5dev', label: 'V5 Dev' },
    { id: 'v5turbo', label: 'V5 Turbo' },
  ];
  const ready = variantFamilyChoiceView({
    variants,
    activeVariant: 'v5dev',
    familyActive: true,
    ready: true,
    stateNote: '',
    online: true,
    bootStateNote: '',
    busy: false,
  });
  assert.deepEqual(ready.options.map((o) => o.id), ['v5dev', 'v5turbo']);
  assert.equal(ready.options[0].active, true);
  assert.equal(ready.options[1].active, false);
  assert.equal(ready.familySub, 'V5 Dev');
  assert.equal(ready.options[0].disabled, false);

  const inactive = variantFamilyChoiceView({
    variants,
    activeVariant: 'v5turbo',
    familyActive: false,
    ready: true,
    stateNote: '',
    online: true,
    bootStateNote: '',
    busy: false,
  });
  assert.equal(inactive.familySub, 'V5 Dev / V5 Turbo');
  assert.ok(inactive.options.every((o) => !o.active));

  const missing = variantFamilyChoiceView({
    variants,
    activeVariant: 'v5dev',
    familyActive: false,
    ready: false,
    stateNote: '未安装',
    online: true,
    bootStateNote: '',
    busy: false,
  });
  assert.equal(missing.familySub, '未安装');
  assert.ok(missing.options.every((o) => o.disabled && o.missing && o.sub === '未安装'));
  assert.equal(missing.available, false);

  const offline = variantFamilyChoiceView({
    variants,
    activeVariant: 'v5dev',
    familyActive: true,
    ready: true,
    stateNote: '',
    online: false,
    bootStateNote: '后端离线',
    busy: false,
  });
  assert.equal(offline.familySub, '后端离线');
  assert.ok(offline.options.every((o) => o.disabled));
});
