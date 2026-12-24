import { providerPronunciationScripts, type PronunciationScript } from './providers';

export type PronTab = PronunciationScript;
export type PronAnnotationError =
  | 'word_empty'
  | 'word_too_long'
  | 'word_invalid'
  | 'reading_empty'
  | 'reading_invalid';

export interface PronAnnotationResult {
  ok: boolean;
  annotation: string;
  error: PronAnnotationError | null;
  message: string;
}

const WORD_MAX_LENGTH = 40;
const BAD_SYNTAX = /[\u0000-\u001f\u007f<>|]/;
const PINYIN_SYLLABLE = /^(?=.*[aeiouüvāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ])(?:[a-züvāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]|u:)+[0-5]?$/i;
const CMU_PHONEME = /^[A-Z]+[012]?$/;
const KANA = /^[\u3040-\u30ff\u31f0-\u31ff]+$/u;

const INVALID_READING: Record<PronTab, string> = {
  pinyin: '拼音格式无效',
  cmu: 'CMU 音素格式无效',
  kana: '假名格式无效',
};

export function pronTabsFor(engine: string): PronTab[] {
  return providerPronunciationScripts(engine);
}

const TONE_VOWELS: Record<string, string[]> = {
  a: ['a', 'ā', 'á', 'ǎ', 'à'],
  e: ['e', 'ē', 'é', 'ě', 'è'],
  i: ['i', 'ī', 'í', 'ǐ', 'ì'],
  o: ['o', 'ō', 'ó', 'ǒ', 'ò'],
  u: ['u', 'ū', 'ú', 'ǔ', 'ù'],
  'ü': ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ'],
};

const MARKED: Record<string, [string, number]> = {};
for (const [base, forms] of Object.entries(TONE_VOWELS)) {
  forms.forEach((ch, tone) => { if (tone > 0) MARKED[ch] = [base, tone]; });
}

function stripSyllable(raw: string): { base: string; tone: number } {
  let s = raw.trim().toLowerCase().replace(/u:/g, 'ü').replace(/v/g, 'ü');
  let digit = 0;
  const dm = /([0-5])$/.exec(s);
  if (dm) {
    digit = Number(dm[1]);
    s = s.slice(0, -1);
  }
  let markedTone = 0;
  let base = '';
  for (const ch of s) {
    const hit = MARKED[ch];
    if (hit) {
      markedTone = hit[1];
      base += hit[0];
    } else {
      base += ch;
    }
  }
  base = base.replace(/[^a-zü]/g, '');
  const tone = digit > 0 ? (digit === 5 ? 0 : digit) : markedTone;
  return { base, tone };
}

function markTone(base: string, tone: number): string {
  if (!base) return '';
  if (tone < 1 || tone > 4) return base;
  let idx = -1;
  const a = base.indexOf('a');
  if (a >= 0) idx = a;
  else {
    const o = base.indexOf('o');
    if (o >= 0) idx = o;
    else {
      const e = base.indexOf('e');
      if (e >= 0) idx = e;
      else if (base.endsWith('iu') || base.endsWith('ui')) idx = base.length - 1;
      else {
        for (let i = base.length - 1; i >= 0; i--) {
          if ('iuü'.includes(base[i])) { idx = i; break; }
        }
      }
    }
  }
  if (idx < 0) return base;
  const forms = TONE_VOWELS[base[idx]];
  if (!forms) return base;
  return base.slice(0, idx) + forms[tone] + base.slice(idx + 1);
}

export function pinyinSyllableToCosyVoice(raw: string): string {
  const { base, tone } = stripSyllable(raw);
  if (!base) return '';
  const im = /^(zh|ch|sh|[bpmfdtnlgkhjqxrzcsyw])/.exec(base);
  const initial = im ? im[1] : '';
  const final = im ? base.slice(initial.length) : base;
  if (!final) return '';
  const marked = `[${markTone(final, tone)}]`;
  return initial ? `[${initial}]${marked}` : marked;
}

export function pinyinToCosyVoice(input: string): string {
  return input
    .trim()
    .split(/[\s,，/]+/)
    .map((s) => pinyinSyllableToCosyVoice(s))
    .filter(Boolean)
    .join('');
}

export function cmuToCosyVoice(input: string): string {
  return input
    .trim()
    .split(/[\s.]+/)
    .map((s) => s.replace(/[\[\]]/g, '').toUpperCase())
    .filter((s) => /^[A-Z]+\d?$/.test(s))
    .map((s) => `[${s}]`)
    .join('');
}

export function normalizePronunciationText(input: string, kind: PronTab): string {
  const s = input.trim();
  if (!s) return '';
  if (kind === 'pinyin') {
    return s
      .split(/[\s,，/'’]+/)
      .map((x) => x.toUpperCase())
      .filter(Boolean)
      .join(' ');
  }
  if (kind === 'cmu') {
    return s.toUpperCase().replace(/\s*\.\s*/g, ' . ').replace(/\s+/g, ' ').trim();
  }
  return s.replace(/\s+/g, ' ').trim();
}

function invalidReading(tab: PronTab): PronAnnotationResult {
  return { ok: false, annotation: '', error: 'reading_invalid', message: INVALID_READING[tab] };
}

export function buildIndexAnnotation(
  wordInput: string,
  readingInput: string,
  tab: PronTab,
): PronAnnotationResult {
  const rawWord = wordInput.trim();
  if (!rawWord) {
    return { ok: false, annotation: '', error: 'word_empty', message: '请填写要修正的文字' };
  }
  if (rawWord.length > WORD_MAX_LENGTH) {
    return { ok: false, annotation: '', error: 'word_too_long', message: '文字不能超过 40 个字符' };
  }
  if (BAD_SYNTAX.test(rawWord)) {
    return { ok: false, annotation: '', error: 'word_invalid', message: '文字不能包含 < > | 或换行' };
  }
  const word = rawWord.replace(/\s+/g, ' ');
  const rawReading = readingInput.trim();
  if (!rawReading) {
    return { ok: false, annotation: '', error: 'reading_empty', message: '请填写读音' };
  }
  if (BAD_SYNTAX.test(readingInput)) return invalidReading(tab);
  const reading = normalizePronunciationText(readingInput, tab);
  if (!reading) {
    return { ok: false, annotation: '', error: 'reading_empty', message: '请填写读音' };
  }
  if (tab === 'pinyin') {
    if (!reading.split(' ').every((token) => PINYIN_SYLLABLE.test(token))) return invalidReading(tab);
  } else if (tab === 'cmu') {
    const tokens = reading.split(' ');
    if (!tokens.every((token) => token === '.' || CMU_PHONEME.test(token))) return invalidReading(tab);
    if (!tokens.some((token) => token !== '.')) return invalidReading(tab);
  } else {
    if (!reading.split(' ').every((token) => KANA.test(token))) return invalidReading(tab);
  }
  return { ok: true, annotation: `<${word}|${reading}>`, error: null, message: '' };
}
