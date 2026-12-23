// Task 9: renderer-side AI polish decisions (request building, accept patch,
// preview segmentation). The main-process DeepSeek client is covered by
// deepseek.test.mjs; this file only exercises src/cloud/polish.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const polish = load('src/cloud/polish.ts');

const ok = (over = {}) => ({
  ok: true,
  text: '[breath]你好',
  instruction: '',
  chips: [],
  notes: [],
  removedTags: [],
  wordsChanged: false,
  model: 'deepseek-flash',
  ...over,
});

test('request carries target and closed-set flag', () => {
  const req = polish.buildPolishRequest({
    text: '今天真开心。',
    engine: 'volc',
    volcParams: { fidelityBoost: true },
    opts: { preserveWords: false, density: 'rich', extra: '结尾更激动一点' },
  }, 'p_1');

  assert.deepEqual(req, {
    reqId: 'p_1',
    text: '今天真开心。',
    target: 'volc',
    preserveWords: false,
    density: 'rich',
    extra: '结尾更激动一点',
    volcClosedSet: true,
  });

  // the closed-set flag belongs to volc only, and follows fidelityBoost
  const local = polish.buildPolishRequest({
    text: 'x',
    engine: 'local',
    volcParams: { fidelityBoost: true },
    opts: { preserveWords: true, density: 'medium', extra: '' },
  }, 'p_2');
  assert.equal(local.target, 'local');
  assert.equal(local.volcClosedSet, false);

  const volcOpen = polish.buildPolishRequest({
    text: 'x',
    engine: 'volc',
    volcParams: { fidelityBoost: false },
    opts: { preserveWords: true, density: 'medium', extra: '' },
  }, 'p_3');
  assert.equal(volcOpen.volcClosedSet, false);

  // the contract caps the free-form wish at 200 characters
  const long = polish.buildPolishRequest({
    text: 'x',
    engine: 'ali',
    volcParams: { fidelityBoost: false },
    opts: { preserveWords: true, density: 'light', extra: 'x'.repeat(250) },
  }, 'p_4');
  assert.equal(long.extra.length, 200);
  assert.equal(long.volcClosedSet, false);
});

test('accept sets text and undo, chips one per group', () => {
  const r = ok({
    text: '[breath]今天<strong>真的</strong>太开心了！',
    instruction: '轻松愉快',
    chips: ['开心', '极快', '新闻播报'],
  });
  const s = { text: '原文', source: '原文', engine: 'local', chips: ['伤心', '稍快'] };

  const patch = polish.acceptPatch(r, s, true);
  assert.equal(patch.ok, true);
  assert.equal(patch.text, r.text);
  assert.equal(patch.undo, '原文');
  // one chip per group: 伤心/稍快 are replaced, 新闻播报 is added
  assert.deepEqual(patch.chips, ['开心', '极快', '新闻播报']);
  assert.equal(patch.customInstruct, '轻松愉快');
  assert.equal(patch.volcInstructions, undefined);
  assert.equal(patch.aliInstruction, undefined);

  // unchecked: the text still applies, but no suggestion reaches the tone fields
  const plain = polish.acceptPatch(r, s, false);
  assert.deepEqual(plain, { ok: true, text: r.text, undo: '原文' });

  // unknown suggested labels are ignored rather than written into the chips
  const unknown = polish.acceptPatch(ok({ chips: ['不存在的标签'] }), s, true);
  assert.equal(unknown.ok, true);
  assert.equal(unknown.chips, undefined);

  // a group the AI did not mention keeps its chip, in its original position
  const kept = polish.acceptPatch(ok({ chips: ['开心'] }), {
    ...s,
    chips: ['伤心', '新闻播报'],
  }, true);
  assert.deepEqual(kept.chips, ['开心', '新闻播报']);

  // the instruction is written trimmed
  const spaced = polish.acceptPatch(ok({ instruction: '  温柔一点  ' }), s, true);
  assert.equal(spaced.customInstruct, '温柔一点');
});

test('stale source blocks accept', () => {
  const patch = polish.acceptPatch(ok(), {
    text: '用户后来改过的文字',
    source: '润色开始时的原文',
    engine: 'local',
    chips: [],
  }, true);
  assert.deepEqual(patch, { ok: false, message: '原文已修改，请重新润色' });
});

test('engine switch blocks accept', () => {
  const patch = polish.acceptPatch(ok(), {
    text: '文本',
    source: '文本',
    engine: 'volc',
    currentEngine: 'local',
    chips: [],
  }, true);
  assert.deepEqual(patch, { ok: false, message: '引擎已切换，请重新润色' });

  // same engine still accepts
  const same = polish.acceptPatch(ok(), {
    text: '文本',
    source: '文本',
    engine: 'volc',
    currentEngine: 'volc',
    chips: [],
  }, true);
  assert.equal(same.ok, true);
});

test('volc and ali suggestions map to their fields', () => {
  const r = ok({ instruction: '先低落，后惊喜', chips: ['开心'] });
  const s = { text: '文本', source: '文本', engine: 'volc', chips: [] };

  const volc = polish.acceptPatch(r, s, true);
  assert.equal(volc.ok, true);
  assert.equal(volc.volcInstructions, '先低落，后惊喜');
  assert.equal(volc.chips, undefined);
  assert.equal(volc.customInstruct, undefined);

  const ali = polish.acceptPatch(r, { ...s, engine: 'ali' }, true);
  assert.equal(ali.ok, true);
  assert.equal(ali.aliInstruction, '先低落，后惊喜');
  assert.equal(ali.volcInstructions, undefined);
  assert.equal(ali.chips, undefined);

  // an empty suggestion is not a suggestion
  const empty = polish.acceptPatch(ok({ instruction: '' }), s, true);
  assert.equal(empty.volcInstructions, undefined);
});

test('local requests freeze localEngine and voxcpmMode', () => {
  const base = {
    text: 'x',
    engine: 'local',
    volcParams: { fidelityBoost: false },
    opts: { preserveWords: true, density: 'medium', extra: '' },
  };
  const cosy = polish.buildPolishRequest(base, 'p_1');
  assert.equal(cosy.localEngine, 'cosyvoice');
  assert.equal(cosy.voxcpmMode, undefined);

  const i25 = polish.buildPolishRequest({ ...base, localEngine: 'index25' }, 'p_2');
  assert.equal(i25.localEngine, 'index25');
  assert.equal(i25.voxcpmMode, undefined);

  const vox = polish.buildPolishRequest(
    { ...base, localEngine: 'voxcpm', voxcpmMode: 'design' },
    'p_3',
  );
  assert.equal(vox.localEngine, 'voxcpm');
  assert.equal(vox.voxcpmMode, 'design');

  // unknown local engine falls back to cosyvoice
  assert.equal(polish.buildPolishRequest({ ...base, localEngine: 'nope' }, 'p_4').localEngine, 'cosyvoice');
});

test('accept rejects a local model switch', () => {
  const patch = polish.acceptPatch(ok(), {
    text: '文本',
    source: '文本',
    engine: 'local',
    localEngine: 'index25',
    currentEngine: 'local',
    currentLocalEngine: 'gsv5',
    chips: [],
  }, true);
  assert.deepEqual(patch, { ok: false, message: '引擎已切换，请重新润色' });

  const same = polish.acceptPatch(ok(), {
    text: '文本',
    source: '文本',
    engine: 'local',
    localEngine: 'index25',
    currentEngine: 'local',
    currentLocalEngine: 'index25',
    chips: [],
  }, true);
  assert.equal(same.ok, true);
});

test('each model maps suggestions to its own field', () => {
  const r = ok({ instruction: ' 温柔一点 ', chips: ['开心'] });
  const base = { text: '文本', source: '文本', engine: 'local', chips: [] };

  // IndexTTS / GPT-SoVITS have no instruction or chips: text only
  for (const localEngine of ['index25', 'gsv5']) {
    const out = polish.acceptPatch(r, { ...base, localEngine }, true);
    assert.deepEqual(out, { ok: true, text: r.text, undo: '文本' }, localEngine);
  }

  // VoxCPM writes the style only in clone/design
  const vox = polish.acceptPatch(r, { ...base, localEngine: 'voxcpm', voxcpmMode: 'clone' }, true);
  assert.equal(vox.ok, true);
  assert.equal(vox.voxcpmStyle, '温柔一点');
  assert.equal(vox.customInstruct, undefined);
  assert.equal(vox.chips, undefined);
  assert.equal(vox.volcInstructions, undefined);
  assert.equal(vox.aliInstruction, undefined);

  const ultimate = polish.acceptPatch(r, { ...base, localEngine: 'voxcpm', voxcpmMode: 'ultimate' }, true);
  assert.deepEqual(ultimate, { ok: true, text: r.text, undo: '文本' });

  // switching the live mode to one without style skips the style suggestion
  const changed = polish.acceptPatch(r, {
    ...base, localEngine: 'voxcpm', voxcpmMode: 'design', currentVoxcpmMode: 'basic',
  }, true);
  assert.deepEqual(changed, { ok: true, text: r.text, undo: '文本' });

  // MiniMax never writes an instruction anywhere
  const mini = polish.acceptPatch(r, { text: '文本', source: '文本', engine: 'minimax', chips: [] }, true);
  assert.deepEqual(mini, { ok: true, text: r.text, undo: '文本' });

  // CosyVoice keeps customInstruct + chips
  const cosy = polish.acceptPatch(r, { ...base, localEngine: 'cosyvoice' }, true);
  assert.equal(cosy.customInstruct, '温柔一点');
  assert.deepEqual(cosy.chips, ['开心']);
  assert.equal(cosy.voxcpmStyle, undefined);
});

test('preview marks no tags for plain local models', () => {
  for (const localEngine of ['index25', 'gsv5', 'voxcpm']) {
    const text = '[breath]前<strong>重</strong>';
    const segs = polish.segmentsForPreview(text, 'local', false, localEngine);
    assert.equal(segs.map((s) => s.text).join(''), text, localEngine);
    assert.ok(segs.every((s) => s.tag === undefined), localEngine);
  }
  const cosy = polish.segmentsForPreview('[breath]前', 'local', false, 'cosyvoice');
  assert.equal(cosy[0].tag.tag, '[breath]');
});

test('preview segments mark known tags only', () => {
  const segs = polish.segmentsForPreview('[breath]前[1]后', 'local', false);
  assert.deepEqual(segs.map((s) => s.text), ['[breath]', '前', '[1]', '后']);
  assert.equal(segs[0].tag.tag, '[breath]');
  assert.equal(segs[0].tag.zh, '换气');
  assert.equal(segs[0].tag.kind, 'sound');
  // [1] is ordinary bracket text, not a tag: it must stay unmarked
  assert.equal(segs[2].tag, undefined);

  // pair tags: both the open and the close token point at the same definition
  const pair = polish.segmentsForPreview('A<strong>重点</strong>B', 'local', false);
  assert.deepEqual(pair.map((s) => s.text), ['A', '<strong>', '重点', '</strong>', 'B']);
  assert.equal(pair[1].tag.tag, '<strong></strong>');
  assert.equal(pair[1].tag.zh, '重读');
  assert.equal(pair[3].tag.tag, '<strong></strong>');

  // the volc closed set is narrower than the full vocabulary
  assert.ok(polish.segmentsForPreview('[very slow]慢', 'volc', false)[0].tag);
  assert.equal(polish.segmentsForPreview('[very slow]慢', 'volc', true)[0].tag, undefined);

  // a tag of another engine is unknown here
  assert.equal(polish.segmentsForPreview('[laughs]哈', 'ali', false)[0].tag, undefined);
});