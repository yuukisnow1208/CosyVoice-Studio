// Markup vocabulary and text sanitizer for the AI-polish feature.
//
// Platform-neutral on purpose: this module is bundled into the main process,
// the renderer and the test runner, so it must not touch Node, Electron or DOM
// APIs. MARKUP is the single source of truth for every tag the UI can insert
// and for the prompt vocabulary the polisher may use.
import type { ChipRef, MarkupSpec, TagDef, TtsEngineId } from './contract';

// ---------------------------------------------------------------- vocabulary

/** local engine: matches TAG_INSERTS in src/types.ts. */
const local: TagDef[] = [
  { tag: '[breath]', zh: '换气', kind: 'sound' },
  { tag: '[quick_breath]', zh: '急促换气', kind: 'sound' },
  { tag: '[laughter]', zh: '笑声', kind: 'sound' },
  { tag: '[sigh]', zh: '叹气', kind: 'sound' },
  { tag: '[cough]', zh: '咳嗽', kind: 'sound' },
  { tag: '[noise]', zh: '杂音', kind: 'sound' },
  { tag: '[lipsmack]', zh: '咂嘴', kind: 'sound' },
  { tag: '[clucking]', zh: '咂舌', kind: 'sound' },
  { tag: '[accent]', zh: '口音', kind: 'sound' },
  { tag: '[hissing]', zh: '嘶声', kind: 'sound' },
  { tag: '[vocalized-noise]', zh: '人声杂音', kind: 'sound' },
  { tag: '[mn]', zh: '嗯声', kind: 'sound' },
  { tag: '<strong></strong>', zh: '重读', kind: 'pair' },
  { tag: '<laughter></laughter>', zh: '笑着说', kind: 'pair' },
];

// Volcengine Seed-TTS 3.0: 54 control plus 28 paralinguistic tags
// (volcengine-tts.md §7.3), written in English exactly as the engine expects.
const volcControl: [string, string][] = [
  ['[happy]', '开心'], ['[commanding]', '命令'], ['[indifferent]', '冷漠'],
  ['[excited]', '兴奋'], ['[pleading]', '恳求'], ['[very low pitch]', '音高很低'],
  ['[bored]', '无聊'], ['[reassuring]', '安抚'], ['[low pitch]', '音高低'],
  ['[sad]', '伤心'], ['[sarcastic]', '讽刺'], ['[high pitch]', '音高高'],
  ['[distressed]', '心理痛苦'], ['[laughing]', '边笑边说'], ['[very high pitch]', '音高很高'],
  ['[angry]', '生气'], ['[crying]', '边哭边说'], ['[very slow]', '语速很慢'],
  ['[nervous]', '紧张'], ['[disappointed]', '失望'], ['[slow]', '慢速'],
  ['[fearful]', '恐惧'], ['[hopeless]', '无望'], ['[fast]', '快速'],
  ['[panicked]', '恐慌'], ['[desperate]', '急切无助'], ['[very fast]', '语速很快'],
  ['[surprised]', '惊讶'], ['[frustrated]', '挫败'], ['[very quiet]', '极低音量'],
  ['[disgusted]', '厌恶'], ['[worried]', '担心'], ['[quiet]', '低音量'],
  ['[curious]', '好奇'], ['[embarrassed]', '尴尬'], ['[loud]', '高音量'],
  ['[puzzled]', '疑惑'], ['[guilty]', '愧疚'], ['[very loud]', '极高音量'],
  ['[confident]', '自信'], ['[thoughtful]', '若有所思'], ['[whispering]', '耳语'],
  ['[soft]', '轻柔发声'], ['[shouting]', '大喊'], ['[muttering]', '咕哝'],
  ['[weak]', '无力'], ['[tired]', '疲惫'], ['[in pain]', '疼痛中说话'],
  ['[panting]', '边喘气边说'], ['[trembling]', '声音颤抖'], ['[stammering]', '结巴'],
  ['[sympathetic]', '同情'], ['[serious]', '严肃'], ['[hurried]', '急促'],
];

const volcSound: [string, string][] = [
  ['[laughs]', '笑声'], ['[sighs]', '叹气'],
  ['[chuckles]', '轻笑'], ['[pants]', '喘息'],
  ['[giggles]', '咯咯笑'], ['[wheezing]', '喘鸣'],
  ['[whimpers]', '呜咽'], ['[clears throat]', '清嗓'],
  ['[cries]', '哭声'], ['[coughs]', '咳嗽'],
  ['[sobs]', '抽泣'], ['[grunts]', '闷哼'],
  ['[wails]', '嚎哭'], ['[groans]', '呻吟'],
  ['[screams]', '尖叫'], ['[sniffs]', '抽鼻子'],
  ['[scoffs]', '轻蔑哼声'], ['[sneezes]', '打喷嚏'],
  ['[inhales]', '吸气'], ['[smacks lips]', '咂嘴'],
  ['[inhales deeply]', '深吸气'], ['[clicks tongue]', '啧舌'],
  ['[gasps]', '倒吸气'], ['[yawns]', '打哈欠'],
  ['[exhales]', '呼气'], ['[laughing hysterically]', '失控狂笑'],
  ['[exhales sharply]', '急促呼气'], ['[swallows]', '吞咽'],
];

/** The 36-tag closed set (volcengine-tts.md §7.4): 19 control + 17 paralinguistic. */
const VOLC_CLOSED = new Set<string>([
  '[happy]', '[excited]', '[sad]', '[angry]', '[nervous]', '[fearful]',
  '[panicked]', '[surprised]', '[disgusted]', '[desperate]', '[frustrated]',
  '[sarcastic]', '[stammering]', '[whispering]', '[shouting]', '[muttering]',
  '[tired]', '[crying]', '[trembling]',
  '[laughs]', '[chuckles]', '[giggles]', '[sobs]', '[scoffs]',
  '[inhales deeply]', '[gasps]', '[exhales sharply]', '[sighs]', '[pants]',
  '[wheezing]', '[clears throat]', '[coughs]', '[groans]', '[sniffs]',
  '[sneezes]', '[yawns]',
]);

function withClosed(pairs: [string, string][], kind: TagDef['kind']): TagDef[] {
  return pairs.map(([tag, zh]) => {
    const def: TagDef = { tag, zh, kind };
    if (VOLC_CLOSED.has(tag)) def.closed = true;
    return def;
  });
}

const volc: TagDef[] = [...withClosed(volcControl, 'control'), ...withClosed(volcSound, 'sound')];

// Alibaba Bailian Qwen-Audio-TTS inline tags (aliyun-tts.md §6.5):
// 23 control and 7 rich-language tags.
const aliControlPairs: [string, string][] = [
  ['[sad]', '伤心'], ['[amazed]', '惊叹'], ['[deep and loud shouting]', '低沉大喊'],
  ['[trembling]', '颤抖'], ['[angry]', '生气'], ['[excited]', '兴奋'],
  ['[sarcastic]', '讽刺'], ['[curious]', '好奇'], ['[like dracula]', '吸血鬼腔'],
  ['[bored]', '无聊'], ['[tired]', '疲惫'], ['[scornful]', '轻蔑'],
  ['[shouting]', '大喊'], ['[asmr]', '低语助眠'], ['[panicked]', '恐慌'],
  ['[mischievously]', '调皮'], ['[empathetic]', '共情'], ['[whispers]', '耳语'],
  ['[reluctantly]', '不情愿'], ['[crying]', '哭泣'], ['[serious]', '严肃'],
  ['[very slowly]', '极慢'], ['[very fast]', '极快'],
];

const aliSoundPairs: [string, string][] = [
  ['[gasp]', '倒吸气'], ['[sighing]', '叹气'], ['[clears throat]', '清嗓'],
  ['[giggles]', '咯咯笑'], ['[laughing]', '笑声'], ['[cough]', '咳嗽'],
  ['[snorts]', '哼笑'],
];

const ali: TagDef[] = [
  ...aliControlPairs.map(([tag, zh]): TagDef => ({ tag, zh, kind: 'control' })),
  ...aliSoundPairs.map(([tag, zh]): TagDef => ({ tag, zh, kind: 'sound' })),
];

/** Tone chips the local polisher may suggest; the dialect group is excluded. */
const localChips: ChipRef[] = [
  { label: '开心', group: 'e' }, { label: '伤心', group: 'e' }, { label: '生气', group: 'e' },
  { label: '平静', group: 'e' }, { label: '惊讶', group: 'e' }, { label: '撒娇', group: 'e' },
  { label: '委屈', group: 'e' }, { label: '疲惫', group: 'e' },
  { label: '极快', group: 's' }, { label: '稍快', group: 's' },
  { label: '稍慢', group: 's' }, { label: '极慢', group: 's' },
  { label: '轻声', group: 'v' }, { label: '大声', group: 'v' },
  { label: '新闻播报', group: 't' }, { label: '讲故事', group: 't' }, { label: '耳语', group: 't' },
  { label: '小猪佩奇', group: 't' }, { label: '机器人', group: 't' },
];

export const MARKUP: MarkupSpec = { local, volc, ali, localChips };

// ---------------------------------------------------------------- tag scanning

export interface FoundTag {
  token: string;
  index: number;
}

// A bracket token has 1–40 characters inside and may not contain [, ] or a
// newline; an angle token is exactly <name>, </name> or <name/> (never </name/>)
// with an ASCII name.
const TOKEN_SOURCE = String.raw`\[[^\[\]\n]{1,40}\]|<[A-Za-z]+>|<\/[A-Za-z]+>|<[A-Za-z]+\/>`;

/** Every markup-looking token in the text, in order. Unknown tokens included. */
export function findTags(text: string): FoundTag[] {
  const re = new RegExp(TOKEN_SOURCE, 'g');
  const out: FoundTag[] = [];
  for (const m of text.matchAll(re)) out.push({ token: m[0], index: m.index ?? 0 });
  return out;
}

/** A pair tag holds its open and close token together: '<strong></strong>'. */
function pairTokens(tag: string): string[] {
  if (tag.startsWith('<')) {
    const m = /^<([A-Za-z]+)><\/\1>$/.exec(tag);
    if (m) return [`<${m[1]}>`, `</${m[1]}>`];
  }
  return [tag];
}

const KNOWN_TOKENS = new Set<string>([
  ...[MARKUP.local, MARKUP.volc, MARKUP.ali].flatMap((defs) =>
    defs.flatMap((d) => pairTokens(d.tag)),
  ),
  // Self-closing pair forms are invalid for every engine: there is no body
  // for them to wrap, so they are known (and therefore stripped) but never
  // supported.
  '<strong/>',
  '<laughter/>',
]);

/** The vocabulary a target engine accepts. Pair tags yield open + close tokens. */
export function tagsFor(
  engine: TtsEngineId,
  opts?: { volcClosedSet?: boolean; localEngine?: string; inlineTags?: boolean },
): TagDef[] {
  if (engine === 'local') {
    const local = opts?.localEngine ? String(opts.localEngine).trim().toLowerCase() : 'cosyvoice';
    // Only CosyVoice3 understands inline markup; the other local models read
    // any token aloud.
    return local === 'cosyvoice' ? MARKUP.local : [];
  }
  // enable_inline_tag:false has no usable tag vocabulary even though the
  // catalog still knows every token (so sanitizing strips them all).
  if (opts?.inlineTags === false) return [];
  if (engine === 'ali') return MARKUP.ali;
  // MiniMax has no inline control-tag vocabulary; known tags are stripped.
  if (engine === 'minimax') return [];
  return opts?.volcClosedSet ? MARKUP.volc.filter((d) => d.closed === true) : MARKUP.volc;
}

function supportedTokens(
  engine: TtsEngineId,
  opts?: { volcClosedSet?: boolean; localEngine?: string; inlineTags?: boolean },
): Set<string> {
  const set = new Set<string>();
  for (const def of tagsFor(engine, opts)) {
    for (const token of pairTokens(def.tag)) set.add(token);
  }
  return set;
}

// ---------------------------------------------------------------- sanitizing

/**
 * Remove known markup tokens the target engine cannot use. Unknown bracket text
 * such as [1], [注] or a Markdown link label is left untouched. `ignored` lists
 * each removed token once, in order of first appearance.
 */
export function sanitizeForEngine(
  text: string,
  engine: TtsEngineId,
  opts?: { volcClosedSet?: boolean; ssml?: boolean; localEngine?: string; inlineTags?: boolean },
): { text: string; ignored: string[] } {
  const supported = supportedTokens(engine, opts);
  const ignored: string[] = [];
  const seen = new Set<string>();
  let out = '';
  let last = 0;
  // SSML and enable_inline_tag:false both disable every cloud inline token.
  const stripAllKnown = opts?.ssml === true || (opts?.inlineTags === false && engine !== 'local');

  for (const found of findTags(text)) {
    const isBracket = found.token.startsWith('[');
    const known = KNOWN_TOKENS.has(found.token);
    // SSML mode: neither cloud engine has an inline-tag mode alongside SSML,
    // so every known token (bracket or angle) must go. Real SSML elements are
    // not known tokens and survive. The local engine keeps its old
    // bracket-only ssml behaviour. Inline mode strips only unsupported tags.
    const remove =
      known &&
      (stripAllKnown ? engine !== 'local' || isBracket : !supported.has(found.token));
    if (!remove) continue;
    out += text.slice(last, found.index);
    last = found.index + found.token.length;
    if (!seen.has(found.token)) {
      seen.add(found.token);
      ignored.push(found.token);
    }
  }

  return { text: out + text.slice(last), ignored };
}

/** Remove every known markup token, regardless of engine. */
export function stripKnownTags(text: string): string {
  let out = '';
  let last = 0;
  for (const found of findTags(text)) {
    if (!KNOWN_TOKENS.has(found.token)) continue;
    out += text.slice(last, found.index);
    last = found.index + found.token.length;
  }
  return out + text.slice(last);
}

/** Text stripped of known tags, whitespace, punctuation and symbols; used to compare wording. */
export function plainForCompare(text: string): string {
  return stripKnownTags(text).replace(/[\s\p{P}\p{S}]/gu, '');
}