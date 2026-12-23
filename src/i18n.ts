import { useEffect } from 'react';
import { EN, PATTERN_RULES } from './i18n.en';

export type Lang = 'zh' | 'en';

export const LANG_KEY = 'cosy-studio-lang';

export function loadLang(): Lang {
  try {
    return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export function applyDocumentLang(lang: Lang): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }
}

const CJK = /[\u4e00-\u9fff]/;
const cache = new Map<string, string>();
const PUNCT_EN: Record<string, string> = { '」': '”', '、': ', ' };
const BRANDS_EN: [string, string][] = [
  ['火山引擎', 'Volcengine'],
  ['阿里云百炼', 'Alibaba Cloud Bailian'],
  ['百炼', 'Bailian'],
  ['豆包语音', 'Doubao Speech'],
  ['火山', 'Volcengine'],
];
function polishEnglish(s: string): string {
  let out = s;
  for (const [zh, en] of BRANDS_EN) out = out.replaceAll(zh, en);
  return out;
}

function compactWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Translate one UI string. Exact dictionary first, then dynamic phrase rules.
 *  Chinese source text is the key, so missing entries fall back cleanly. */
export function translateString(raw: string, lang: Lang): string {
  if (lang !== 'en' || !raw) return raw;
  const punct = PUNCT_EN[raw.trim()];
  if (punct !== undefined) return raw.replace(raw.trim(), punct);
  if (!CJK.test(raw)) {
    const direct = EN[compactWhitespace(raw)] ?? EN[raw.trim()];
    return direct !== undefined ? polishEnglish(direct) : raw;
  }
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
  if (!m) return raw;
  const core = m[2];
  if (!core || !CJK.test(core)) return raw;
  const normalized = compactWhitespace(core);
  let out = cache.get(normalized);
  if (out === undefined) {
    out = EN[normalized] ?? EN[core];
    if (out === undefined) {
      for (const [re, to] of PATTERN_RULES) {
        if (re.test(normalized)) {
          out = typeof to === 'function' ? to(normalized) : normalized.replace(re, to);
          break;
        }
      }
    }
    if (out === undefined) out = '';
    else out = polishEnglish(out);
    cache.set(normalized, out);
  }
  return out ? `${m[1]}${out}${m[3]}` : raw;
}

const textOrigin = new WeakMap<Text, string>();
const textLast = new WeakMap<Text, string>();
type AttrRec = { origin: string; last: string };
const attrOrigin = new WeakMap<Element, Record<string, AttrRec>>();

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);
const ATTRS = ['title', 'placeholder', 'aria-label'] as const;

function skipTextNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (SKIP_TAGS.has(parent.tagName)) return true;
  if (parent.closest('[data-i18n-ignore], .hist-text, .cs-hmeta b')) return true;
  return false;
}

function processText(node: Text, lang: Lang): void {
  if (skipTextNode(node)) return;
  const cur = node.nodeValue ?? '';
  let origin = textOrigin.get(node);
  let last = textLast.get(node);
  if (lang === 'zh') {
    if (origin !== undefined && last !== undefined && cur === last && origin !== cur) {
      textLast.set(node, origin);
      node.nodeValue = origin;
    } else {
      textOrigin.set(node, cur);
      textLast.set(node, cur);
    }
    return;
  }
  if (origin === undefined || cur !== last) {
    origin = cur;
    textOrigin.set(node, origin);
  }
  const next = translateString(origin, 'en');
  if (next !== cur) {
    textLast.set(node, next);
    node.nodeValue = next;
  } else {
    textLast.set(node, cur);
  }
}

function processAttrs(el: Element, lang: Lang): void {
  if (el.closest('[data-i18n-ignore]')) return;
  let recs = attrOrigin.get(el);
  if (!recs) { recs = {}; attrOrigin.set(el, recs); }
  for (const name of ATTRS) {
    const cur = el.getAttribute(name);
    if (cur === null || cur === '') continue;
    const rec = recs[name];
    if (lang === 'zh') {
      if (rec && cur === rec.last && rec.origin !== cur) {
        rec.last = rec.origin;
        el.setAttribute(name, rec.origin);
      } else {
        recs[name] = { origin: cur, last: cur };
      }
      continue;
    }
    let entry = rec;
    if (!entry || cur !== entry.last) {
      entry = { origin: cur, last: cur };
      recs[name] = entry;
    }
    const next = translateString(entry.origin, 'en');
    if (next !== cur) {
      entry.last = next;
      el.setAttribute(name, next);
    } else {
      entry.last = cur;
    }
  }
}

function processTree(root: Node, lang: Lang): void {
  if (root.nodeType === Node.TEXT_NODE) {
    processText(root as Text, lang);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  processAttrs(el, lang);
  let child = el.firstChild;
  while (child) {
    processTree(child, lang);
    child = child.nextSibling;
  }
}

/** Mirrors the store's language onto the live DOM. React keeps rendering the
 *  Chinese source; this observer translates text nodes and UI attributes and
 *  stores the originals so switching back to 中文 restores them instantly. */
export function useDomI18n(lang: Lang): void {
  useEffect(() => {
    applyDocumentLang(lang);
    try { (window as unknown as { studio?: { app?: { setLang?: (l: Lang) => void } } }).studio?.app?.setLang?.(lang); } catch { /* browser preview */ }
    const root = document.getElementById('app');
    if (!root) return;
    let applying = true;
    processTree(root, lang);
    const observer = new MutationObserver((mutations) => {
      if (applying) return;
      applying = true;
      for (const m of mutations) {
        if (m.type === 'characterData') {
          processText(m.target as Text, lang);
        } else if (m.type === 'attributes') {
          processAttrs(m.target as Element, lang);
        } else if (m.type === 'childList') {
          m.addedNodes.forEach((n) => processTree(n, lang));
        }
      }
      observer.takeRecords();
      applying = false;
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...ATTRS],
    });
    observer.takeRecords();
    applying = false;
    return () => observer.disconnect();
  }, [lang]);
}
