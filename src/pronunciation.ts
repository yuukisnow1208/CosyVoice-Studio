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

export function normalizePronunciationText(input: string, kind: 'pinyin' | 'cmu'): string {
  const s = input.trim();
  if (!s) return '';
  if (kind === 'pinyin') {
    return s.split(/\s+/).map((x) => x.toUpperCase()).join(' ');
  }
  return s.toUpperCase().split(/\s+/).join(' ');
}
