// DeepSeek polish client: builds the annotation prompt, parses the JSON
// answer, sanitizes it for the target engine and maps every failure to a
// Chinese message. Never leaks the API key into logs, errors or results.
import type {
  CloudTestResult,
  DeepseekModel,
  PolishErrorCode,
  PolishFail,
  PolishRequest,
  PolishResult,
} from './contract';
import { POLISH_EXTRA_MAX, POLISH_MAX_CHARS } from './contract';
import { CloudError, maskSecret } from './core';
import { MARKUP, findTags, plainForCompare, sanitizeForEngine, stripKnownTags, tagsFor } from './markup';
import {
  getPolishProfile, normalizeLocalPolishEngine, normalizeVoxcpmMode, voxcpmStyleAllowed,
} from './profiles';
import type { PolishProfile } from './profiles';

export const DEEPSEEK_DEFAULT_BASE = 'https://api.deepseek.com';

/** Whole polish call budget, combined with the caller's abort signal. */
const POLISH_TIMEOUT_MS = 240_000;

const MSG = {
  no_key: '还没有填写 DeepSeek API Key',
  too_long: '一次最多润色 6000 字，请分段处理',
  auth: 'DeepSeek API Key 无效，请在「设置 → 云端服务」重新填写',
  balance: 'DeepSeek 账户余额不足，请充值后再试',
  rate_limit: '请求太频繁或并发已满，请稍后再试',
  timeout: 'DeepSeek 响应超时，请稍后再试或缩短文本',
  truncated: '文本太长，AI 输出被截断，请分段润色',
  resource: 'DeepSeek 资源紧张，生成被中断，请稍后再试',
  cancelled: '已取消润色',
  network: '无法连接 DeepSeek，请检查网络',
  bad_output: 'AI 返回的内容无法解析，请重试',
} as const;

/** Base URL, honouring COSYVOICE_DEEPSEEK_BASE (tests point it at a stub). */
export function deepseekBase(): string {
  const env = (process.env.COSYVOICE_DEEPSEEK_BASE || '').trim();
  return (env || DEEPSEEK_DEFAULT_BASE).replace(/\/+$/, '');
}

function joinBase(base: string): string {
  return base.replace(/\/+$/, '');
}

// ---------------------------------------------------------------- prompt

function kindSemantics(kind: 'control' | 'sound' | 'pair'): string {
  if (kind === 'control') return 'control，从此处起改变表达，直到下一个 control';
  if (kind === 'sound') return 'sound，在此处插入一个非语音声音';
  return 'pair，包裹需要重读或笑着说出的词';
}

function densityText(kind: PolishProfile['density'], density: PolishRequest['density']): string {
  if (kind === 'markup') {
    return density === 'light'
      ? '轻（light）：只标出最重要的 1–3 个地方。'
      : density === 'rich'
        ? '丰富（rich）：表达力强，但两个标记之间必须有文字，绝不连续出现两个标记。'
        : '中（medium）：大约每 1–2 句话一个标记。';
  }
  if (kind === 'pause') {
    return density === 'light'
      ? '轻（light）：只在最重要的 1–3 处调整标点或停顿。'
      : density === 'rich'
        ? '丰富（rich）：善用停顿与语气变化，但不要堆叠连续标点。'
        : '中（medium）：大约每 1–2 句话调整一处停顿或标点。';
  }
  return '';
}

const VOXCPM_MODE_ZH: Record<string, string> = {
  clone: '克隆模式',
  design: '声音设计模式',
  ultimate: '极致克隆模式',
  basic: '基础克隆模式',
};

export interface ProtectedMaterial {
  terms: string[];
  spans: { start: number; end: number; text: string }[];
}

/** Normalize optional protected terms/spans; absent fields stay empty (backward compatible). */
export function collectProtected(req: PolishRequest | undefined, inputText: string): ProtectedMaterial {
  const terms: string[] = [];
  const seenTerms = new Set<string>();
  const rawTerms = Array.isArray(req?.protectedTerms) ? req!.protectedTerms! : [];
  for (const value of rawTerms) {
    if (typeof value !== 'string') continue;
    const term = value.trim();
    if (!term || seenTerms.has(term)) continue;
    seenTerms.add(term);
    terms.push(term.slice(0, 500));
    if (terms.length >= 100) break;
  }

  const spans: ProtectedMaterial['spans'] = [];
  const rawSpans = Array.isArray(req?.protectedSpans) ? req!.protectedSpans! : [];
  const len = inputText.length;
  for (const value of rawSpans) {
    if (!value || typeof value !== 'object') continue;
    const start = Number((value as { start?: unknown }).start);
    const end = Number((value as { end?: unknown }).end);
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    const a = Math.max(0, Math.min(len, start));
    const b = Math.max(0, Math.min(len, end));
    if (b <= a) continue;
    const text = inputText.slice(a, b);
    if (!text) continue;
    spans.push({ start: a, end: b, text });
    if (spans.length >= 100) break;
  }
  spans.sort((x, y) => x.start - y.start || x.end - y.end);
  return { terms, spans };
}

function protectedPromptLines(material: ProtectedMaterial): string[] {
  if (material.terms.length === 0 && material.spans.length === 0) return [];
  const lines: string[] = [
    '受保护内容（最高优先级）：下面列出的词语和原文片段必须原样保留，逐字不变；不得翻译、替换、增删、改写大小写或标点，也不得在其中插入任何标记。可以在片段前后插入标记。',
  ];
  if (material.terms.length) {
    lines.push(`受保护词语：${material.terms.map((t) => `「${t}」`).join('、')}`);
  }
  for (const span of material.spans) {
    lines.push(`受保护片段 [${span.start},${span.end})：「${span.text}」`);
  }
  return lines;
}

function jsonOnlyTail(example: string, plain = false): string {
  const instruction = plain ? '' : '整体语气';
  return `只输出一个 json 对象，不要输出 markdown 代码块或任何解释。json 格式如下：
{"text":"标注后的文本","instruction":"${instruction}","chips":["标签"],"notes":["说明"]}
例如：${example}`;
}

function buildMarkupMessages(req: PolishRequest): { role: 'system' | 'user'; content: string }[] {
  const profile = getPolishProfile(req.target, req.localEngine);
  const vocabulary = tagsFor(req.target, { volcClosedSet: req.volcClosedSet })
    .map((def) => `- ${def.tag}（${def.zh}；${kindSemantics(def.kind)}）`)
    .join('\n');

  const density = densityText(profile.density, req.density);
  const preserve = req.preserveWords
    ? '保留原文的每一个字词，不要增删或替换词语；只允许插入标记，以及把标点（，。……！？）调整为更自然的停顿。'
    : '允许轻微的口语化改写，让文本更顺口，但必须保持原意和原语言，不得翻译。';

  // The negative example must itself use a sound tag from the target set.
  const soundExample = profile.id === 'cosyvoice'
    ? '[laughter]哈哈哈'
    : profile.id === 'ali'
      ? '[laughing]哈哈哈'
      : '[laughs]哈哈哈';

  let targetRules: string;
  if (profile.id === 'cosyvoice') {
    const chips = MARKUP.localChips.map((c) => `${c.label}(${c.group})`).join('、');
    targetRules = [
      'CosyVoice3：用 <strong>…</strong> 包裹 1–4 个需要重读的关键字，例如 <strong>重点</strong>。',
      '在长句的停顿处使用 [breath]。不要使用 [noise]。',
      `chips 只能从这些标签里选，最多 3 个，每组最多 1 个，每个标签必须原样照抄：${chips}。`,
    ].join('\n');
  } else {
    const engineName = profile.id === 'volc' ? '火山引擎' : '阿里百炼';
    targetRules = [
      `${engineName}没有词级重读标记。需要强调时，在短语前放一个 control 标记，并配合标点。`,
      '每个段落或每次情绪转折的开头都放一个 control 标记。',
      'chips 必须为 []。',
    ].join('\n');
  }

  // Example tags must come from the target vocabulary so the prompt does not
  // contradict its own "use only the listed tags" rule.
  const example = profile.id === 'cosyvoice'
    ? '{"text":"[breath]今天<strong>真的</strong>太开心了！","instruction":"轻松愉快","chips":["开心"],"notes":["强调「真的」","长句开头换气"]}'
    : profile.id === 'ali'
      ? '{"text":"[sad]原以为这次没机会了。[excited]刚收到通知，我们入选了！","instruction":"先低落，后惊喜","chips":[],"notes":["两个情绪转折各放一个 control 标记"]}'
      : '{"text":"[sad]原以为这次没机会了。[happy]刚收到通知，我们入选了！","instruction":"先低落，后惊喜","chips":[],"notes":["两个情绪转折各放一个 control 标记"]}';

  const system = `你是一位资深配音导演，也是 TTS 文本标注师。你的目标是：在文本中标出说话人需要强调、笑、叹气、换气、停顿或情绪转折的位置，让语音引擎读得自然、有表现力。

只能使用下面列出的标记，必须原样书写，使用 ASCII 括号（[] 或 <>），不得使用全角括号：
${vocabulary}

标记语义：
- control：从此处起改变表达，直到下一个 control 标记。
- sound：在此处插入一个非语音声音，不改变周围情绪。
- pair：包裹需要重读或笑着说出的词。

规则：
1. 只使用上面列出的标记，一字不差；不要自创标记，不要翻译标记。
2. 保留原文中已有的有效标记。
3. 不要翻译原文。
4. 不要在文字里重复声音，例如 ${soundExample} 是错的（声音由标记本身发出，不要再写拟声词）。
5. ${preserve}
6. 标记密度：${density}
7. ${targetRules}
8. instruction：用不超过 40 个汉字描述整体语气；没有就输出空字符串 ""。
9. notes：最多 5 条中文说明，每条不超过 40 个汉字，说明标了什么、为什么。

${protectedPromptLines(collectProtected(req, req.text)).join('\n')}
${protectedPromptLines(collectProtected(req, req.text)).length ? '\n' : ''}${jsonOnlyTail(example)}`;

  return [
    { role: 'system', content: system },
    { role: 'user', content: userContent(req) },
  ];
}

function buildPlainMessages(req: PolishRequest): { role: 'system' | 'user'; content: string }[] {
  const profile = getPolishProfile(req.target, req.localEngine);
  const voxcpmMode = normalizeVoxcpmMode(req.voxcpmMode);
  const density = densityText(profile.density, req.density);
  const preserve = req.preserveWords
    ? '保留原文的每一个字词，不要增删或替换词语；只允许调整标点（，。……！？、；：）和停顿，让朗读更自然。'
    : '允许轻微的口语化改写，让文本更顺口，但必须保持原意和原语言，不得翻译。';

  const isIndex25 = profile.id === 'index25';
  const isGsv5 = profile.id === 'gsv5';
  const isVoxcpm = profile.id === 'voxcpm';
  const isMinimax = profile.id === 'minimax';

  const engineLine = isIndex25
    ? '当前引擎：IndexTTS-2.5。'
    : isGsv5
      ? '当前引擎：GPT-SoVITS V5。'
      : isVoxcpm
        ? `当前引擎：VoxCPM2（${VOXCPM_MODE_ZH[voxcpmMode] || voxcpmMode}）。`
        : '当前引擎：MiniMax Speech。';

  const markupWarning = isMinimax
    ? 'MiniMax 不支持任何内联标记：任何 [xx] 或 <xx> 形式的标记都不受支持，也不要输出舞台提示、括号注释或拟声词。情绪由合成参数控制，文字只通过标点和自然的口语措辞表达停顿与语气。'
    : isVoxcpm
      ? 'VoxCPM2 不支持任何内联标记：<strong>、[breath]、[happy] 之类的尖括号或方括号标记会被当作普通文字直接读出来。因此 text 中绝对不能出现任何标记、舞台提示、括号注释或拟声词。'
      : isIndex25
        ? 'IndexTTS-2.5 不支持任何内联标记：<strong>、[breath]、[happy] 之类的尖括号或方括号标记会被当作普通文字直接读出来。因此 text 中绝对不能出现任何标记、舞台提示、括号注释或拟声词。'
        : 'GPT-SoVITS V5 不支持任何内联标记：<strong>、[breath]、[happy] 之类的尖括号或方括号标记会被当作普通文字直接读出来。因此 text 中绝对不能出现任何标记、舞台提示、括号注释或拟声词。';

  const rules: string[] = [
    '只输出纯文本，不要输出任何 [xx]、<xx> 形式的标记。',
  ];
  if (isIndex25) {
    rules.push('保留原文中已有的 [1]、[注] 等非标记方括号内容，以及 <词|拼音> 形式的发音标注（不要修改或新增）。');
  } else if (isMinimax) {
    rules.push('保留原文中已有的 [1]、[注] 等非标记方括号内容。');
  } else {
    rules.push('保留原文中已有的 [1]、[注] 等非标记方括号内容。');
  }
  rules.push('不要翻译原文。');
  rules.push(
    isMinimax
      ? '不要在文字里写"哈哈哈""唉"之类的拟声词，语气由标点与合成参数决定。'
      : '不要在文字里写"哈哈哈""唉"之类的拟声词，语气由标点和措辞决定。',
  );
  rules.push(preserve);
  if (density) rules.push(`停顿密度：${density}`);
  if (isVoxcpm) {
    if (voxcpmStyleAllowed(voxcpmMode)) {
      rules.push(voxcpmMode === 'design'
        ? 'instruction：用一句不超过 40 个汉字的自然语言描述想要的音色与风格（例如「温柔、语速稍慢，带一点笑意」），声音设计模式必须填写；chips 必须为 []。'
        : 'instruction：可选，用一句不超过 40 个汉字描述整体风格或情绪（例如「温柔、语速稍慢，带一点笑意」）；没有就输出空字符串 ""。chips 必须为 []。');
    } else {
      rules.push('当前模式不支持风格指令，instruction 必须为空字符串 ""；chips 必须为 []。');
    }
  } else {
    rules.push('只调整标点、停顿和措辞，不要加舞台说明；chips 必须为 []，instruction 必须为空字符串 ""。');
  }
  rules.push('notes：最多 5 条中文说明，每条不超过 40 个汉字，说明改了哪些标点或措辞、为什么。');

  let example: string;
  if (isVoxcpm) {
    const style = voxcpmStyleAllowed(voxcpmMode) ? '先低沉克制，后惊喜上扬' : '';
    example = `{"text":"原以为这次没机会了……刚收到通知，我们入选了！","instruction":"${style}","chips":[],"notes":["用省略号和感叹号表达情绪转折"]}`;
  } else if (isIndex25) {
    example = '{"text":"原以为这次没机会了……刚收到通知，我们入选了！","instruction":"","chips":[],"notes":["用省略号和感叹号表达情绪转折"]}';
  } else if (isGsv5) {
    example = '{"text":"原以为这次没机会了，没想到……刚收到通知，我们入选了！","instruction":"","chips":[],"notes":["用逗号和省略号把语气转折顿开"]}';
  } else {
    example = '{"text":"原以为这次没机会了。刚收到通知，我们入选了！","instruction":"","chips":[],"notes":["用句号把情绪转折分开"]}';
  }

  const system = `你是一位资深配音导演，也是 TTS 文本润色师。你的目标是：只通过标点、停顿和自然的口语措辞让语音引擎读得自然、有表现力。

${engineLine}
${markupWarning}

规则：
${rules.map((line, i) => `${i + 1}. ${line}`).join('\n')}

${protectedPromptLines(collectProtected(req, req.text)).join('\n')}
${protectedPromptLines(collectProtected(req, req.text)).length ? '\n' : ''}${jsonOnlyTail(example, true)}`;

  return [
    { role: 'system', content: system },
    { role: 'user', content: userContent(req) },
  ];
}

function userContent(req: PolishRequest): string {
  const userLines: string[] = [];
  if (req.extra) userLines.push(`补充要求：${req.extra}`);
  userLines.push('<<<原文');
  userLines.push(req.text);
  userLines.push('原文>>>');
  return userLines.join('\n');
}

/**
 * Build the DeepSeek chat messages. The system prompt follows the profile of
 * `req.target` (+ `localEngine` for local models): only CosyVoice3 gets a
 * markup vocabulary; every other local model is told explicitly that inline
 * markup would be read aloud. The user message carries the original text
 * between <<<原文 and 原文>>>.
 */
export function buildPolishMessages(req: PolishRequest): { role: 'system' | 'user'; content: string }[] {
  const profile = getPolishProfile(req.target, req.localEngine);
  return profile.markup ? buildMarkupMessages(req) : buildPlainMessages(req);
}

// ---------------------------------------------------------------- parsing

function stripFence(content: string): string {
  if (!content.startsWith('```')) return content;
  const newline = content.indexOf('\n');
  if (newline < 0) return content;
  let body = content.slice(newline + 1);
  const end = body.lastIndexOf('```');
  if (end >= 0) body = body.slice(0, end);
  return body.trim();
}

/** Drop <strong>/<laughter> open or close tokens that have no partner. */
function dropUnmatchedPairs(text: string): string {
  const tokens = findTags(text);
  const unmatched = new Set<number>();
  for (const name of ['strong', 'laughter']) {
    const stack: number[] = [];
    tokens.forEach((token, i) => {
      if (token.token === `<${name}>`) stack.push(i);
      else if (token.token === `</${name}>`) {
        if (stack.length) stack.pop();
        else unmatched.add(i);
      }
    });
    for (const i of stack) unmatched.add(i);
  }
  if (unmatched.size === 0) return text;

  let out = '';
  let last = 0;
  tokens.forEach((token, i) => {
    if (!unmatched.has(i)) return;
    out += text.slice(last, token.index);
    last = token.index + token.token.length;
  });
  return out + text.slice(last);
}

/** Tokens the target engine accepts, with pair tags split into open and close. */
function supportedTokenSet(
  target: PolishRequest['target'],
  volcClosedSet: boolean,
  localEngine: string,
): Set<string> {
  const set = new Set<string>();
  for (const def of tagsFor(target, { volcClosedSet, localEngine })) {
    if (def.kind === 'pair') {
      const match = /^<([A-Za-z]+)><\/\1>$/.exec(def.tag);
      if (match) {
        set.add(`<${match[1]}>`);
        set.add(`</${match[1]}>`);
        continue;
      }
    }
    set.add(def.tag);
  }
  return set;
}

/**
 * Parsing is stricter than sanitizing user text: a token that the target
 * cannot use and that does not appear in the source was invented by the model,
 * so it is stripped (and reported) instead of reaching the engine. Brackets
 * that already exist in the source, such as [1] or [注], are kept.
 */
function dropInventedTags(
  text: string,
  sourceText: string,
  supported: Set<string>,
): { text: string; removed: string[] } {
  const removed: string[] = [];
  const seen = new Set<string>();
  let out = '';
  let last = 0;
  for (const found of findTags(text)) {
    if (supported.has(found.token) || sourceText.includes(found.token)) continue;
    out += text.slice(last, found.index);
    last = found.index + found.token.length;
    if (!seen.has(found.token)) {
      seen.add(found.token);
      removed.push(found.token);
    }
  }
  return { text: out + text.slice(last), removed };
}

function badOutput(): PolishFail {
  return { ok: false, code: 'bad_output', message: MSG.bad_output };
}

/**
 * Validate and sanitize the assistant's JSON content. Every malformed answer
 * becomes a bad_output failure rather than an exception.
 */
export function parsePolishOutput(raw: string, req: PolishRequest, model: string): PolishResult {
  const content = stripFence(String(raw ?? '').trim());
  if (!content) return badOutput();

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return badOutput();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return badOutput();

  const inputText = String(req?.text ?? '');
  const target = req?.target;
  const volcClosedSet = req?.volcClosedSet === true;
  const profile = getPolishProfile(target, req?.localEngine);
  const localEngine = profile.target === 'local'
    ? normalizeLocalPolishEngine(profile.localEngine)
    : undefined;
  const voxcpmMode = normalizeVoxcpmMode(req?.voxcpmMode);

  const obj = parsed as Record<string, unknown>;
  const rawText = obj.text;
  if (typeof rawText !== 'string' || rawText.length === 0) return badOutput();
  if (rawText.length > 3 * inputText.length + 2000) return badOutput();

  const sanitized = sanitizeForEngine(rawText, target, { volcClosedSet, localEngine });
  let text = sanitized.text;
  const removedTags = [...sanitized.ignored];
  const supported = supportedTokenSet(target, volcClosedSet, localEngine ?? '');
  const invented = dropInventedTags(text, inputText, supported);
  text = invented.text;
  for (const token of invented.removed) {
    if (!removedTags.includes(token)) removedTags.push(token);
  }
  if (profile.id === 'cosyvoice') text = dropUnmatchedPairs(text);

  // Protected terms/spans must survive verbatim (tags stripped for comparison).
  const protectedMaterial = collectProtected(req, inputText);
  if (protectedMaterial.terms.length || protectedMaterial.spans.length) {
    const plainOutput = stripKnownTags(text);
    const needles = [
      ...protectedMaterial.terms,
      ...protectedMaterial.spans.map((span) => span.text),
    ];
    for (const needle of needles) {
      const required = inputText.split(needle).length - 1;
      if (required <= 0) continue;
      const actualPlain = plainOutput.split(needle).length - 1;
      if (actualPlain < required) {
        return { ok: false, code: 'bad_output', message: '受保护的内容被改动，请重试' };
      }
      // Plain protected text must also survive without markup inserted inside it.
      if (stripKnownTags(needle) === needle && text.split(needle).length - 1 < required) {
        return { ok: false, code: 'bad_output', message: '受保护的内容被改动，请重试' };
      }
    }
  }

  let chips: string[] = [];
  if (profile.chips && Array.isArray(obj.chips)) {
    const groups = new Set<string>();
    for (const value of obj.chips) {
      if (typeof value !== 'string') continue;
      const def = MARKUP.localChips.find((c) => c.label === value);
      if (!def || groups.has(def.group)) continue;
      groups.add(def.group);
      chips.push(def.label);
      if (chips.length >= 3) break;
    }
  }

  const instructionUsable =
    profile.instruction !== 'none' &&
    (profile.instruction !== 'style' || voxcpmStyleAllowed(voxcpmMode));
  const instruction =
    instructionUsable && typeof obj.instruction === 'string'
      ? obj.instruction.trim().slice(0, 60)
      : '';
  const notes = Array.isArray(obj.notes)
    ? obj.notes
        .filter((n): n is string => typeof n === 'string')
        .map((n) => n.trim().slice(0, 60))
        .filter(Boolean)
        .slice(0, 5)
    : [];

  return {
    ok: true,
    text,
    instruction,
    chips,
    notes,
    removedTags,
    wordsChanged: plainForCompare(text) !== plainForCompare(inputText),
    model,
  };
}

// ---------------------------------------------------------------- HTTP helpers

/** Remove anything that looks like the key before a server message is shown. */
function scrub(text: string, key: string): string {
  let out = String(text ?? '');
  const k = key.trim();
  if (k) out = out.split(k).join(maskSecret(k));
  out = out.replace(/sk-[A-Za-z0-9_-]{4,}/g, (token) => maskSecret(token));
  return out;
}

function serverMessageOf(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const b = body as { error?: { message?: unknown }; message?: unknown };
  const message = b.error?.message ?? b.message;
  return typeof message === 'string' ? message : '';
}

function asFail(error: CloudError): PolishFail {
  return { ok: false, code: error.code as PolishErrorCode, message: error.message };
}

function statusError(status: number, body: unknown, key: string): CloudError {
  if (status === 400 || status === 422) {
    const message = scrub(serverMessageOf(body), key);
    return new CloudError('bad_request', `请求参数有误：${message || `HTTP ${status}`}`);
  }
  if (status === 401) return new CloudError('auth', MSG.auth);
  if (status === 402) return new CloudError('balance', MSG.balance);
  if (status === 408) return new CloudError('timeout', MSG.timeout);
  if (status === 429) return new CloudError('rate_limit', MSG.rate_limit);
  if (status >= 500) return new CloudError('server', `DeepSeek 服务繁忙（HTTP ${status}），请稍后再试`);
  return new CloudError('server', `DeepSeek 服务异常（HTTP ${status}），请稍后再试`);
}

interface Deadline {
  signal: AbortSignal;
  timedOut: () => boolean;
  dispose: () => void;
}

/** Combine the caller's signal with a fixed deadline. */
function withDeadline(caller: AbortSignal, ms: number): Deadline {
  const controller = new AbortController();
  let timedOut = false;
  const forward = (): void => controller.abort();
  if (caller.aborted) controller.abort();
  else caller.addEventListener('abort', forward, { once: true });
  const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer);
      caller.removeEventListener('abort', forward);
    },
  };
}

async function readJson(response: Response): Promise<{ value: unknown; failed: boolean }> {
  try {
    return { value: await response.json(), failed: false };
  } catch {
    return { value: null, failed: true };
  }
}

// ---------------------------------------------------------------- polish

export async function polish(o: {
  apiKey: string;
  model: DeepseekModel;
  req: PolishRequest;
  signal: AbortSignal;
  base?: string;
}): Promise<PolishResult> {
  let deadline: Deadline | undefined;
  try {
    // Coerce the fields we read so that a malformed runtime request can only
    // produce a PolishFail, never a thrown exception.
    const key = String(o?.apiKey ?? '').trim();
    if (!key) return asFail(new CloudError('no_key', MSG.no_key));

    const source = o?.req as PolishRequest | undefined;
    const inputText = String(source?.text ?? '');
    const extra = String(source?.extra ?? '');
    if (inputText.length > POLISH_MAX_CHARS || extra.length > POLISH_EXTRA_MAX) {
      return asFail(new CloudError('too_long', MSG.too_long));
    }
    const req: PolishRequest = { ...(source as PolishRequest), text: inputText, extra };

    const base = joinBase(String(o?.base ?? deepseekBase()));
    const maxTokens = Math.min(32768, Math.max(2048, Math.ceil(inputText.length * 3) + 800));
    const body = {
      model: o?.model,
      messages: buildPolishMessages(req),
      thinking: { type: 'disabled' },
      temperature: 0.6,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      stream: false,
    };

    const caller = o?.signal ?? new AbortController().signal;
    const active = withDeadline(caller, POLISH_TIMEOUT_MS);
    deadline = active;
    const cancelled = (): boolean => caller.aborted && !active.timedOut();

    let response: Response;
    try {
      response = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: active.signal,
      });
    } catch {
      if (cancelled()) return asFail(new CloudError('cancelled', MSG.cancelled));
      if (active.timedOut()) return asFail(new CloudError('timeout', MSG.timeout));
      return asFail(new CloudError('network', MSG.network));
    }

    const json = await readJson(response);
    if (json.failed) {
      if (cancelled()) return asFail(new CloudError('cancelled', MSG.cancelled));
      if (active.timedOut()) return asFail(new CloudError('timeout', MSG.timeout));
    }

    if (!response.ok) return asFail(statusError(response.status, json.value, key));
    if (!json.value || typeof json.value !== 'object') {
      return { ok: false, code: 'bad_output', message: MSG.bad_output };
    }

    const data = json.value as {
      model?: unknown;
      choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    };
    const choice = Array.isArray(data.choices) ? data.choices[0] : undefined;
    const finish = choice?.finish_reason;
    if (finish === 'length') return { ok: false, code: 'truncated', message: MSG.truncated };
    if (finish === 'insufficient_system_resource') {
      return asFail(new CloudError('server', MSG.resource));
    }

    const content = choice?.message?.content;
    const model = typeof data.model === 'string' && data.model ? data.model : o?.model;
    const result = parsePolishOutput(typeof content === 'string' ? content : '', req, model);
    if (result.ok && data.usage) {
      const promptTokens = data.usage.prompt_tokens;
      const completionTokens = data.usage.completion_tokens;
      if (typeof promptTokens === 'number' && typeof completionTokens === 'number') {
        result.usage = { promptTokens, completionTokens };
      }
    }
    return result;
  } catch {
    if (deadline) {
      if (o?.signal?.aborted && !deadline.timedOut()) {
        return asFail(new CloudError('cancelled', MSG.cancelled));
      }
      if (deadline.timedOut()) return asFail(new CloudError('timeout', MSG.timeout));
    }
    return asFail(new CloudError('bad_request', '请求参数有误，请重试'));
  } finally {
    deadline?.dispose();
  }
}

// ---------------------------------------------------------------- connection test

function formatBalance(info: unknown): string {
  if (!info || typeof info !== 'object') return '';
  const entry = info as { currency?: unknown; total_balance?: unknown };
  const currency = typeof entry.currency === 'string' ? entry.currency : '';
  const total =
    typeof entry.total_balance === 'string'
      ? entry.total_balance
      : typeof entry.total_balance === 'number'
        ? String(entry.total_balance)
        : '';
  if (!total) return '';
  if (currency === 'CNY') return `¥${total}`;
  if (currency === 'USD') return `$${total}`;
  return `${currency ? `${currency} ` : ''}${total}`;
}

/** Verify the key with GET /user/balance and report the balance. Never throws. */
export async function deepseekTest(o: {
  apiKey: string;
  base?: string;
  signal?: AbortSignal;
}): Promise<CloudTestResult> {
  const key = (o.apiKey ?? '').trim();
  if (!key) return { ok: false, code: 'no_key', message: MSG.no_key };

  const base = joinBase(o.base ?? deepseekBase());
  try {
    let response: Response;
    try {
      response = await fetch(`${base}/user/balance`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
        signal: o.signal,
      });
    } catch {
      if (o.signal?.aborted) return { ok: false, code: 'cancelled', message: MSG.cancelled };
      return { ok: false, code: 'network', message: MSG.network };
    }

    const json = await readJson(response);
    if (!response.ok) {
      const error = statusError(response.status, json.value, key);
      return { ok: false, code: error.code, message: error.message };
    }
    if (!json.value || typeof json.value !== 'object') {
      return { ok: false, code: 'server', message: 'DeepSeek 返回了无法识别的余额信息' };
    }

    const data = json.value as { is_available?: unknown; balance_infos?: unknown };
    if (data.is_available === false) {
      return { ok: false, code: 'balance', message: 'Key 有效，但账户余额不足' };
    }
    if (data.is_available !== true) {
      return { ok: false, code: 'server', message: 'DeepSeek 返回了无法识别的余额信息' };
    }

    const infos = Array.isArray(data.balance_infos) ? data.balance_infos : [];
    const parts = infos.map(formatBalance).filter(Boolean);
    return {
      ok: true,
      message: parts.length ? `连接成功，余额 ${parts.join(' / ')}` : '连接成功',
    };
  } catch {
    if (o.signal?.aborted) return { ok: false, code: 'cancelled', message: MSG.cancelled };
    return { ok: false, code: 'network', message: MSG.network };
  }
}