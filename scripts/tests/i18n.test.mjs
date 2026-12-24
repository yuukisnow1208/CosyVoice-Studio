// Static audit of src/i18n.en.ts: duplicate dictionary keys, duplicate pattern
// rules, and Chinese left in English values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ROOT } from './_load.mjs';

const require = createRequire(join(ROOT, 'package.json'));
const ts = require('typescript');
const file = join(ROOT, 'src', 'i18n.en.ts');
const source = readFileSync(file, 'utf8');
const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);

// English examples deliberately quote Chinese source terms.
const CJK_ALLOWED = new Set([
  '每行一条，原文=替换，例如： 今天=金天',
  '每行一条，词=拼音，例如： 天气=tian1 qi4',
  '例如 行 或 going',
]);

function findLiteral(name, kind) {
  let out = null;
  sf.forEachChild((node) => {
    if (!ts.isVariableStatement(node)) return;
    for (const decl of node.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name) {
        let expr = decl.initializer;
        while (expr && ts.isAsExpression(expr)) expr = expr.expression;
        if (expr && ts.isObjectLiteralExpression(expr) && kind === 'object') out = expr;
        if (expr && ts.isArrayLiteralExpression(expr) && kind === 'array') out = expr;
      }
    }
  });
  return out;
}

function stringText(node) {
  if (node && ts.isStringLiteral(node)) return node.text;
  if (node && ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function audit() {
  const duplicates = [];
  const cjk = [];
  const en = findLiteral('EN', 'object');
  assert.ok(en, 'EN literal not found');
  const keys = new Map();
  for (const prop of en.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = stringText(prop.name);
    if (key === null) continue;
    const value = stringText(prop.initializer);
    if (keys.has(key)) duplicates.push({ key, first: keys.get(key), again: prop.getStart(sf) });
    else keys.set(key, prop.getStart(sf));
    if (value !== null && /\p{Script=Han}/u.test(value) && !CJK_ALLOWED.has(key)) {
      cjk.push({ key, value });
    }
  }

  const regexes = new Map();
  const patternDupes = [];
  const rules = findLiteral('PATTERN_RULES', 'array');
  assert.ok(rules, 'PATTERN_RULES literal not found');
  let ruleCount = 0;
  for (const rule of rules.elements) {
    if (!ts.isArrayLiteralExpression(rule) || rule.elements.length < 2) continue;
    const first = rule.elements[0].getText(sf);
    ruleCount += 1;
    if (regexes.has(first)) patternDupes.push({ pattern: first, first: regexes.get(first), again: rule.getStart(sf) });
    else regexes.set(first, rule.getStart(sf));
    const second = rule.elements[1];
    const value = stringText(second);
    if (value !== null && /\p{Script=Han}/u.test(value)) {
      cjk.push({ key: first, value });
    }
  }
  return { duplicates, patternDupes, cjk, ruleCount, keyCount: keys.size };
}

test('EN dictionary has no duplicate keys', () => {
  assert.deepEqual(audit().duplicates, []);
});

test('PATTERN_RULES has no duplicate regexes', () => {
  assert.deepEqual(audit().patternDupes, []);
});

test('English values contain no untranslated Chinese', () => {
  assert.deepEqual(audit().cjk, []);
});

test('audit actually scanned the dictionaries', () => {
  const result = audit();
  assert.ok(result.keyCount > 1000, `only ${result.keyCount} keys`);
  assert.ok(result.ruleCount > 100, `only ${result.ruleCount} rules`);
});
