// Stage 2: protected terms/spans protocol for DeepSeek polish (prompt + parser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const ds = load('electron/cloud/deepseek.ts');

function req(over = {}) {
  return {
    reqId: 'r-protected',
    text: '你好 AI 世界。',
    target: 'volc',
    preserveWords: true,
    density: 'medium',
    extra: '',
    volcClosedSet: false,
    ...over,
  };
}

function ok(content, over = {}) {
  return JSON.stringify({ text: content, instruction: '', chips: [], notes: [], ...over });
}

// ---------------------------------------------------------------- prompt

test('prompt adds protected instructions only when terms/spans are present', () => {
  const plainReq = req();
  const plainSystem = ds.buildPolishMessages(plainReq)[0].content;
  assert.equal(plainSystem.includes('受保护内容'), false);
  assert.equal(plainSystem.includes('受保护词语'), false);

  const termsReq = req({ text: '你好 AI 世界。', protectedTerms: ['AI'] });
  const termsSystem = ds.buildPolishMessages(termsReq)[0].content;
  assert.match(termsSystem, /受保护内容/);
  assert.match(termsSystem, /原样保留/);
  assert.match(termsSystem, /不得翻译/);
  assert.match(termsSystem, /受保护词语：「AI」/);

  const spanReq = req({ text: '你好世界AI测试', protectedSpans: [{ start: 2, end: 4 }] });
  const spanSystem = ds.buildPolishMessages(spanReq)[0].content;
  assert.match(spanSystem, /受保护片段 \[2,4\)：「世界」/);

  // Both prompt branches (markup targets and plain targets) receive the block.
  const plainTarget = ds.buildPolishMessages(req({ target: 'minimax', protectedTerms: ['AI'] }))[0].content;
  assert.match(plainTarget, /受保护内容/);
  assert.match(plainTarget, /「AI」/);
});

test('collectProtected normalizes optional fields safely', () => {
  assert.deepEqual(ds.collectProtected(undefined, '你好世界'), { terms: [], spans: [] });
  assert.deepEqual(ds.collectProtected(req(), '你好世界'), { terms: [], spans: [] });

  const material = ds.collectProtected(
    req({
      protectedTerms: [' AI ', 'AI', '', 7, 'GPT-4'],
      protectedSpans: [
        { start: 2, end: 4 },
        { start: -5, end: 2 },
        { start: 3, end: 4 },
        { start: 4, end: 2 },
        { start: 'x', end: 3 },
        { start: 1.2, end: 3 },
        { start: 100, end: 200 },
      ],
    }),
    '你好世界AI测试',
  );
  assert.deepEqual(material.terms, ['AI', 'GPT-4']);
  assert.deepEqual(
    material.spans.map((s) => ({ start: s.start, end: s.end, text: s.text })),
    [
      { start: 0, end: 2, text: '你好' },
      { start: 2, end: 4, text: '世界' },
      { start: 3, end: 4, text: '界' },
    ],
  );
});

// ---------------------------------------------------------------- parser

test('protected terms may be surrounded by tags but never changed', () => {
  const r = req({ text: '你好 AI 世界。', protectedTerms: ['AI'] });

  const good = ds.parsePolishOutput(ok('[happy]你好 AI 世界。'), r, 'deepseek-flash');
  assert.equal(good.ok, true);
  assert.match(good.text, /AI/);

  const translated = ds.parsePolishOutput(ok('你好 人工智能 世界。'), r, 'deepseek-flash');
  assert.equal(translated.ok, false);
  assert.equal(translated.code, 'bad_output');
  assert.match(translated.message, /受保护/);

  const dropped = ds.parsePolishOutput(ok('你好 世界。'), r, 'deepseek-flash');
  assert.equal(dropped.ok, false);
  assert.equal(dropped.code, 'bad_output');
});

test('protected term count must not shrink and tags cannot split a term', () => {
  const twice = req({ text: 'AI 和 AI 都保留。', protectedTerms: ['AI'] });
  const lostOne = ds.parsePolishOutput(ok('AI 和 人工智能 都保留。'), twice, 'deepseek-flash');
  assert.equal(lostOne.ok, false);
  assert.equal(lostOne.code, 'bad_output');

  const kept = ds.parsePolishOutput(ok('[happy]AI 和 AI 都保留。'), twice, 'deepseek-flash');
  assert.equal(kept.ok, true);

  const split = req({ text: '你好AI世界', protectedTerms: ['AI'] });
  const taggedInside = ds.parsePolishOutput(ok('你好A[happy]I世界'), split, 'deepseek-flash');
  assert.equal(taggedInside.ok, false, 'tag inserted inside a protected term must be rejected');
  assert.equal(taggedInside.code, 'bad_output');

  const tagBefore = ds.parsePolishOutput(ok('[happy]你好AI世界'), split, 'deepseek-flash');
  assert.equal(tagBefore.ok, true, 'tags around a protected term are allowed');
});

test('protected spans must survive verbatim', () => {
  const r = req({
    text: '你好世界AI测试',
    protectedSpans: [{ start: 2, end: 4 }],
  });
  const good = ds.parsePolishOutput(ok('你好[happy]世界AI测试'), r, 'deepseek-flash');
  assert.equal(good.ok, true);

  const spaced = ds.parsePolishOutput(ok('你好世 界AI测试'), r, 'deepseek-flash');
  assert.equal(spaced.ok, false);
  assert.equal(spaced.code, 'bad_output');

  const rewritten = ds.parsePolishOutput(ok('你好天地AI测试'), r, 'deepseek-flash');
  assert.equal(rewritten.ok, false);
  assert.equal(rewritten.code, 'bad_output');

  const taggedInside = ds.parsePolishOutput(ok('你好世[happy]界AI测试'), r, 'deepseek-flash');
  assert.equal(taggedInside.ok, false);

  const untouchedOutput = ds.parsePolishOutput(ok('你好世界[happy]AI测试'), r, 'deepseek-flash');
  assert.equal(untouchedOutput.ok, true);
});

test('polish without protected fields stays backward compatible', () => {
  const r = req({ text: '你好世界' });
  const out = ds.parsePolishOutput(ok('[happy]你好世界'), r, 'deepseek-flash');
  assert.equal(out.ok, true);
  assert.match(out.text, /你好世界/);
  // A span list only containing invalid ranges is ignored, not a failure.
  const ignored = ds.parsePolishOutput(
    ok('[happy]你好世界'),
    req({ text: '你好世界', protectedSpans: [{ start: 9, end: 10 }, { start: 4, end: 2 }] }),
    'deepseek-flash',
  );
  assert.equal(ignored.ok, true);
});
