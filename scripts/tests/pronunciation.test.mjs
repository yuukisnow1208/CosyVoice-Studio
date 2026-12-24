import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './_load.mjs';

const {
  buildIndexAnnotation,
  normalizePronunciationText,
  pronTabsFor,
} = load('src/pronunciation.ts');
const {
  supportsCapability,
  providerPronunciationScripts,
} = load('src/providers.ts');

test('pronunciation tabs follow engine capabilities', () => {
  assert.deepEqual(pronTabsFor('cosyvoice'), ['pinyin', 'cmu']);
  assert.deepEqual(pronTabsFor('index25'), ['pinyin', 'cmu', 'kana']);
  assert.deepEqual(pronTabsFor('gsv5'), []);
  assert.deepEqual(pronTabsFor('unknown-engine'), []);
  assert.deepEqual(providerPronunciationScripts('index25'), ['pinyin', 'cmu', 'kana']);
  for (const id of ['cosyvoice', 'index25']) {
    assert.equal(supportsCapability(id, 'pronunciation_control'), true, id);
  }
});

test('IndexTTS pinyin annotations normalize and validate', () => {
  assert.deepEqual(buildIndexAnnotation('行', 'xing2', 'pinyin'), {
    ok: true, annotation: '<行|XING2>', error: null, message: '',
  });
  assert.equal(buildIndexAnnotation('行', 'xìng', 'pinyin').annotation, '<行|XÌNG>');
  assert.equal(buildIndexAnnotation('行', 'xing2,hao4', 'pinyin').annotation, '<行|XING2 HAO4>');
  assert.equal(buildIndexAnnotation('旅', 'lu:4', 'pinyin').annotation, '<旅|LU:4>');
  assert.equal(buildIndexAnnotation('女', 'nü3', 'pinyin').annotation, '<女|NÜ3>');
  assert.equal(buildIndexAnnotation('西安', "xi'an", 'pinyin').annotation, '<西安|XI AN>');
  assert.equal(buildIndexAnnotation('行', 'xing', 'pinyin').annotation, '<行|XING>');

  for (const bad of ['xing9', 'xing!', '123', 'xing 2', 'xing2-hao4']) {
    const res = buildIndexAnnotation('行', bad, 'pinyin');
    assert.equal(res.ok, false, bad);
    assert.equal(res.error, 'reading_invalid', bad);
    assert.equal(res.annotation, '', bad);
    assert.equal(res.message, '拼音格式无效');
  }
});

test('IndexTTS CMU annotations normalize and validate', () => {
  assert.deepEqual(buildIndexAnnotation('going', 'g ow1 . ih0 ng', 'cmu'), {
    ok: true, annotation: '<going|G OW1 . IH0 NG>', error: null, message: '',
  });
  assert.equal(buildIndexAnnotation('going', 'G OW1.IH0', 'cmu').annotation, '<going|G OW1 . IH0>');
  assert.equal(buildIndexAnnotation('going', 'G OW2', 'cmu').ok, true);

  for (const bad of ['G OW3', 'G OWX!', '...', ' G ', 'OW1 0']) {
    const res = buildIndexAnnotation('going', bad, 'cmu');
    if (bad === ' G ') {
      assert.equal(res.ok, true, 'plain letters are a syntactically valid CMU token');
      continue;
    }
    assert.equal(res.ok, false, bad);
    assert.equal(res.error, 'reading_invalid', bad);
    assert.equal(res.message, 'CMU 音素格式无效');
  }
});

test('IndexTTS kana annotations normalize and validate', () => {
  assert.deepEqual(buildIndexAnnotation('漢字', 'かんじ', 'kana'), {
    ok: true, annotation: '<漢字|かんじ>', error: null, message: '',
  });
  assert.equal(buildIndexAnnotation('漢字', 'カンジ', 'kana').annotation, '<漢字|カンジ>');
  assert.equal(buildIndexAnnotation('東京', 'とう きょう', 'kana').annotation, '<東京|とう きょう>');
  assert.equal(buildIndexAnnotation('コーヒー', 'こーひー', 'kana').annotation, '<コーヒー|こーひー>');
  assert.equal(buildIndexAnnotation('漢字', '  かんじ  ', 'kana').annotation, '<漢字|かんじ>');

  for (const bad of ['漢字', 'kanji', 'かんじ!', 'かん<じ', 'かん|じ']) {
    const res = buildIndexAnnotation('漢字', bad, 'kana');
    assert.equal(res.ok, false, bad);
    assert.equal(res.error, 'reading_invalid', bad);
    assert.equal(res.annotation, '', bad);
    assert.equal(res.message, '假名格式无效');
  }
});

test('IndexTTS annotation rejects malformed word and empty fields', () => {
  assert.deepEqual(buildIndexAnnotation('', 'xing2', 'pinyin'), {
    ok: false, annotation: '', error: 'word_empty', message: '请填写要修正的文字',
  });
  assert.equal(buildIndexAnnotation('   ', 'xing2', 'pinyin').error, 'word_empty');
  assert.deepEqual(buildIndexAnnotation('行', '', 'pinyin'), {
    ok: false, annotation: '', error: 'reading_empty', message: '请填写读音',
  });
  assert.equal(buildIndexAnnotation('行', '   ', 'pinyin').error, 'reading_empty');
  assert.deepEqual(buildIndexAnnotation('x'.repeat(41), 'xing2', 'pinyin'), {
    ok: false, annotation: '', error: 'word_too_long', message: '文字不能超过 40 个字符',
  });
  assert.equal(buildIndexAnnotation('x'.repeat(40), 'xing2', 'pinyin').ok, true);
  for (const bad of ['a|b', '<b>', 'a\nb', 'a\tb']) {
    for (const tab of ['pinyin', 'cmu', 'kana']) {
      const res = buildIndexAnnotation(bad, 'xing2', tab);
      assert.equal(res.ok, false, `${tab}:${bad}`);
      assert.equal(res.error, 'word_invalid', `${tab}:${bad}`);
      assert.equal(res.annotation, '', `${tab}:${bad}`);
    }
  }
  assert.equal(buildIndexAnnotation(' New   York ', 'n uw1', 'cmu').annotation, '<New York|N UW1>');
  for (const tab of ['pinyin', 'cmu', 'kana']) {
    const res = buildIndexAnnotation('行', 'xing2>', tab);
    assert.equal(res.error, 'reading_invalid', tab);
    assert.equal(res.annotation, '', tab);
  }
});

test('pronunciation normalization handles separators per script', () => {
  assert.equal(normalizePronunciationText(' xing2  hao4 ', 'pinyin'), 'XING2 HAO4');
  assert.equal(normalizePronunciationText('xing2,hao4', 'pinyin'), 'XING2 HAO4');
  assert.equal(normalizePronunciationText('g ow1 . ih0 ng', 'cmu'), 'G OW1 . IH0 NG');
  assert.equal(normalizePronunciationText('g ow1.ih0', 'cmu'), 'G OW1 . IH0');
  assert.equal(normalizePronunciationText(' とう  きょう ', 'kana'), 'とう きょう');
  assert.equal(normalizePronunciationText('   ', 'kana'), '');
});
