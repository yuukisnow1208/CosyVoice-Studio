// Engine install detection and title bar inference device label.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load, ROOT } from './_load.mjs';

process.env.COSYVOICE_PROVIDERS_FILE = path.join(ROOT, 'shared', 'providers.json');
const { engineStatus } = load('electron/engines.ts');
const { extDeviceResolved, titleDeviceText } = load('src/providers.ts');

function writeFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
}

function makeGsv5Install() {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-desktop-gsv5-'));
  const base = path.join(userDir, 'engines', 'gsv5');
  const src = path.join(base, 'src');
  writeFile(path.join(src, 'GPT_SoVITS', 'TTS_infer_pack', 'TTS.py'));
  fs.mkdirSync(path.join(src, 'GPT_SoVITS', 'text', 'G2PWModel'), { recursive: true });
  fs.mkdirSync(path.join(src, 'nltk_data'), { recursive: true });
  for (const rel of [
    'GPT_SoVITS/pretrained_models/s1v3.ckpt',
    'GPT_SoVITS/pretrained_models/gsv-v5-pretrained/vocoder.pth',
    'GPT_SoVITS/pretrained_models/gsv-v5-pretrained/s2Gv5dev.pth',
    'GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large/config.json',
    'GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large/pytorch_model.bin',
    'GPT_SoVITS/pretrained_models/chinese-hubert-base/config.json',
    'GPT_SoVITS/pretrained_models/chinese-hubert-base/pytorch_model.bin',
  ]) {
    writeFile(path.join(src, rel));
  }
  const env = path.join(base, 'env-gpu');
  writeFile(path.join(env, 'python', 'python.exe'));
  fs.writeFileSync(path.join(env, 'env-meta.json'), JSON.stringify({
    env_version: 1, engine: 'gsv5', kind: 'gpu', platform: 'win-x64',
  }));
  return { userDir, src };
}

test('engineStatus accepts directory entries in requirement source paths', () => {
  const { userDir, src } = makeGsv5Install();
  try {
    const st = engineStatus(userDir, 'gsv5');
    assert.equal(st.installed, true);
    assert.deepEqual(st.missing, []);
    assert.equal(st.envReady, true);
    assert.equal(st.envKind, 'gpu');

    fs.rmSync(path.join(src, 'nltk_data'), { recursive: true, force: true });
    const missingDir = engineStatus(userDir, 'gsv5');
    assert.equal(missingDir.installed, false);
    assert.deepEqual(missingDir.missing, ['src/nltk_data']);

    writeFile(path.join(src, 'nltk_data', 'keep.txt'));
    fs.rmSync(path.join(src, 'GPT_SoVITS', 'pretrained_models', 's1v3.ckpt'));
    const missingModel = engineStatus(userDir, 'gsv5');
    assert.equal(missingModel.installed, false);
    assert.deepEqual(missingModel.missing, ['models/GPT_SoVITS/pretrained_models/s1v3.ckpt']);
  } finally {
    fs.rmSync(userDir, { recursive: true, force: true });
  }
});

test('external engine device resolves auto/cuda like Settings', () => {
  const withGpu = [
    { id: 'cuda:0', label: 'CUDA · 24 GB', available: true },
    { id: 'cpu', label: 'CPU', available: true },
    { id: 'auto', label: '自动', available: true },
  ];
  const noGpu = [
    { id: 'cpu', label: 'CPU', available: true },
    { id: 'auto', label: '自动', available: true },
  ];
  assert.equal(extDeviceResolved('auto', withGpu), 'cuda:0');
  assert.equal(extDeviceResolved(undefined, withGpu), 'cuda:0');
  assert.equal(extDeviceResolved('auto', noGpu), 'cpu');
  assert.equal(extDeviceResolved('cuda', withGpu), 'cuda:0');
  assert.equal(extDeviceResolved('cuda:1', withGpu), 'cuda:1');
  assert.equal(extDeviceResolved('cpu', withGpu), 'cpu');
});

test('title device label follows the active external engine', () => {
  const devices = [
    { id: 'cuda:0', label: 'CUDA · 24 GB', available: true },
    { id: 'cpu', label: 'CPU', available: true },
    { id: 'auto', label: '自动', available: true },
  ];
  assert.equal(titleDeviceText({
    localExt: true, extDevice: 'cuda:0', devices, activeDevice: 'cpu', inferEngine: 'ov-igpu',
  }), 'CUDA 就绪');
  assert.equal(titleDeviceText({
    localExt: true, extDevice: 'cpu', devices, activeDevice: 'cuda', inferEngine: 'torch',
  }), 'CPU 就绪');
  assert.equal(titleDeviceText({
    localExt: false, devices, activeDevice: 'cpu', inferEngine: 'ov-igpu',
  }), 'CPU 就绪');
  assert.equal(titleDeviceText({
    localExt: false, devices, activeDevice: 'NPU / GPU.1', inferEngine: 'ov-igpu',
  }), 'NPU · GPU.1 就绪');
  assert.equal(titleDeviceText({
    localExt: false, devices, activeDevice: 'cuda', inferEngine: 'torch',
  }), 'CUDA 就绪');
});
