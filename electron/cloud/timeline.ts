import type { SentenceStamp } from './contract';

export interface TimedWord {
  word: string;
  start: number;
  end: number;
}

const STRONG_PUNCT = /[。！？!?；;…\n]/;
const ASCII_WORD = /[A-Za-z0-9]/;

function tokenEndsSentence(word: string): boolean {
  return STRONG_PUNCT.test(word) || word.endsWith('.');
}

function gapEndsSentence(gap: string): boolean {
  return STRONG_PUNCT.test(gap) || gap.includes('.');
}

export function makeSentenceStamp(
  index: number,
  text: string,
  start: number,
  end: number,
): SentenceStamp | null {
  const clean = text.trim();
  if (!clean || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  const safeStart = Math.max(0, start);
  const safeEnd = Math.max(safeStart, end);
  return { index, text: clean, start: safeStart, end: safeEnd };
}

function cleanWords(words: TimedWord[]): TimedWord[] {
  const out: TimedWord[] = [];
  for (const w of words) {
    if (!w || typeof w.word !== 'string' || !w.word) continue;
    if (!Number.isFinite(w.start) || !Number.isFinite(w.end)) continue;
    if (w.start < 0 || w.end <= w.start) continue;
    out.push({ word: w.word, start: w.start, end: w.end });
  }
  return out;
}

function joinTokens(tokens: TimedWord[]): string {
  let out = '';
  for (const token of tokens) {
    const prev = out.slice(-1);
    const next = token.word.slice(0, 1);
    if (out && ASCII_WORD.test(prev) && ASCII_WORD.test(next)) out += ' ';
    out += token.word;
  }
  return out.trim();
}

function pushStamp(
  out: SentenceStamp[],
  nextIndex: number,
  text: string,
  group: TimedWord[],
  offsetSec: number,
): number {
  if (!group.length) return nextIndex;
  const start = offsetSec + Math.min(...group.map((w) => w.start));
  const end = offsetSec + Math.max(...group.map((w) => w.end));
  const stamp = makeSentenceStamp(nextIndex, text, start, end);
  if (!stamp) return nextIndex;
  out.push(stamp);
  return nextIndex + 1;
}

function groupByTokens(
  words: TimedWord[],
  offsetSec: number,
  startIndex: number,
  fullText: string,
): SentenceStamp[] {
  const out: SentenceStamp[] = [];
  let nextIndex = startIndex;
  let group: TimedWord[] = [];
  const flush = (): void => {
    if (!group.length) return;
    const text = out.length === 0 && group.length === words.length && fullText
      ? fullText
      : joinTokens(group);
    nextIndex = pushStamp(out, nextIndex, text, group, offsetSec);
    group = [];
  };
  for (const w of words) {
    group.push(w);
    if (tokenEndsSentence(w.word)) flush();
  }
  flush();
  return out;
}

/**
 * Convert provider word alignments into sentence-level stamps. Times are in
 * seconds relative to the start of the current segment; `offsetSec` shifts
 * them onto the job timeline. Returns [] when no usable words exist.
 */
export function groupTimedWords(
  text: string,
  rawWords: TimedWord[],
  offsetSec: number,
  startIndex: number,
): SentenceStamp[] {
  const words = cleanWords(rawWords);
  if (!words.length) return [];
  const aligned = text.trim();
  if (!aligned) return groupByTokens(words, offsetSec, startIndex, '');

  const spans: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const w of words) {
    const idx = aligned.indexOf(w.word, cursor);
    if (idx < 0) return groupByTokens(words, offsetSec, startIndex, aligned);
    spans.push({ start: idx, end: idx + w.word.length });
    cursor = idx + w.word.length;
  }

  const out: SentenceStamp[] = [];
  let nextIndex = startIndex;
  let group: TimedWord[] = [];
  let textStart = spans[0].start;
  const flush = (textEnd: number): void => {
    if (!group.length) return;
    const piece = aligned.slice(textStart, textEnd).trim();
    nextIndex = pushStamp(out, nextIndex, piece || joinTokens(group), group, offsetSec);
    group = [];
  };

  for (let i = 0; i < words.length; i++) {
    const span = spans[i];
    const gapStart = i === 0 ? span.start : spans[i - 1].end;
    if (group.length && gapEndsSentence(aligned.slice(gapStart, span.start))) {
      flush(span.start);
      textStart = span.start;
    }
    group.push(words[i]);
    if (tokenEndsSentence(words[i].word)) {
      flush(span.end);
      textStart = span.end;
    }
  }
  flush(aligned.length);
  return out;
}
