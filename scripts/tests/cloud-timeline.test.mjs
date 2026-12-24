import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const { groupTimedWords, makeSentenceStamp } = load('electron/cloud/timeline.ts');

test('sentence stamps clamp time and reject empty text', () => {
  assert.deepEqual(makeSentenceStamp(0, ' 你好 ', 0.2, 0.1), {
    index: 0, text: '你好', start: 0.2, end: 0.2,
  });
  assert.deepEqual(makeSentenceStamp(1, 'hi', -1, 2), { index: 1, text: 'hi', start: 0, end: 2 });
  assert.equal(makeSentenceStamp(0, '   ', 0, 1), null);
  assert.equal(makeSentenceStamp(0, 'x', Number.NaN, 1), null);
  assert.equal(makeSentenceStamp(0, 'x', 0, Number.POSITIVE_INFINITY), null);
});

test('word alignments group into sentences and keep offsets', () => {
  const text = '你好。世界！';
  const words = [
    { word: '你', start: 0, end: 0.2 },
    { word: '好', start: 0.2, end: 0.4 },
    { word: '世', start: 0.6, end: 0.8 },
    { word: '界', start: 0.8, end: 1.0 },
  ];
  assert.deepEqual(groupTimedWords(text, words, 0.5, 3), [
    { index: 3, text: '你好。', start: 0.5, end: 0.9 },
    { index: 4, text: '世界！', start: 1.1, end: 1.5 },
  ]);
});

test('punctuation inside a word closes the sentence', () => {
  const words = [
    { word: '你好。', start: 0, end: 0.4 },
    { word: '世界！', start: 0.5, end: 0.9 },
  ];
  assert.deepEqual(groupTimedWords('你好。世界！', words, 0, 0), [
    { index: 0, text: '你好。', start: 0, end: 0.4 },
    { index: 1, text: '世界！', start: 0.5, end: 0.9 },
  ]);
});

test('unmatched alignment falls back to word tokens', () => {
  const words = [
    { word: 'hel', start: 0, end: 0.1 },
    { word: 'lo', start: 0.1, end: 0.2 },
    { word: 'world', start: 0.3, end: 0.5 },
  ];
  const stamps = groupTimedWords('completely different', words, 1, 0);
  assert.equal(stamps.length, 1);
  assert.equal(stamps[0].start, 1);
  assert.equal(stamps[0].end, 1.5);
  assert.equal(stamps[0].text, 'completely different');

  const multiple = groupTimedWords('完全不同的文本', [
    { word: 'Hello.', start: 0, end: 0.1 },
    { word: 'world', start: 0.3, end: 0.5 },
    { word: 'again!', start: 0.6, end: 0.8 },
  ], 1, 0);
  assert.equal(multiple.length, 2);
  assert.equal(multiple[0].text, 'Hello.');
  assert.equal(multiple[1].text, 'world again!');
});

test('empty or invalid word alignments produce no timeline', () => {
  assert.deepEqual(groupTimedWords('你好。', [], 0, 0), []);
  assert.deepEqual(groupTimedWords('你好。', [
    { word: '', start: 0, end: 1 },
    { word: '你', start: Number.NaN, end: 1 },
    { word: '好', start: 2, end: 1 },
    { word: '。', start: -1, end: 1 },
  ], 0, 0), []);
});
