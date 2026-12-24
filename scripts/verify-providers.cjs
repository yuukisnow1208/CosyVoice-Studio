// Validates shared/providers.json against shared/providers.schema.json and
// checks the invariants the three consumers (manifest.ts, src/providers.ts,
// engines.py) rely on.
const fs = require('node:fs');
const path = require('node:path');
const Ajv = require('ajv');

const root = path.resolve(__dirname, '..');
const manifestPath = path.join(root, 'shared', 'providers.json');
const schemaPath = path.join(root, 'shared', 'providers.schema.json');

const errors = [];
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(schema);
if (!validate(manifest)) {
  for (const err of validate.errors || []) {
    errors.push(`schema ${err.instancePath || '/'} ${err.message}`);
  }
}

const ids = new Set();
for (const group of ['cloud', 'local']) {
  for (const p of manifest[group] || []) {
    const where = `${group}.${p.id}`;
    if (ids.has(p.id)) errors.push(`${where}: duplicate id`);
    ids.add(p.id);
  }
}

const RESERVED_PAYLOAD_KEYS = new Set(['prompt_lang', 'lang', 'seed', 'fixed_sentence_seed', 'text_frontend']);

function uniqueValues(where, name, list) {
  if (!Array.isArray(list)) return;
  const seen = new Set();
  for (const item of list) {
    const value = typeof item === 'string' ? item : item?.value;
    if (typeof value !== 'string') continue;
    if (seen.has(value)) errors.push(`${where}: duplicate ${name} "${value}"`);
    seen.add(value);
  }
  return seen;
}

for (const group of ['cloud', 'local']) {
  for (const p of manifest[group] || []) {
    const where = `${group}.${p.id}`;
    const experimental = p.experimental || [];
    uniqueValues(where, 'experimental entry', experimental);
    for (const cap of experimental) {
      if (!Object.prototype.hasOwnProperty.call(p.capabilities || {}, cap)) {
        errors.push(`${where}: experimental capability "${cap}" is missing from capabilities`);
      }
    }
    if (group === 'local') {
      const langValues = uniqueValues(where, 'language', p.languages);
      uniqueValues(where, 'language option', p.language_options);
      const dialectValues = uniqueValues(where, 'dialect', p.dialects);
      for (const d of dialectValues || []) {
        if (langValues?.has(d)) {
          errors.push(`${where}: dialect "${d}" must not be mixed into languages`);
        }
      }
    }
  }
}

for (const p of manifest.local || []) {
  const where = `local.${p.id}`;
  if (p.builtin) {
    if (p.runtime !== 'builtin') errors.push(`${where}: builtin provider must use runtime "builtin"`);
    if (p.worker) errors.push(`${where}: builtin provider must not define worker`);
  } else {
    if (p.runtime !== 'worker') errors.push(`${where}: external provider must use runtime "worker"`);
    if (!p.worker) errors.push(`${where}: external provider needs worker script`);
  }
  const variantIds = new Set((p.variants || []).map((v) => v.id));
  if (p.default_variant && !variantIds.has(p.default_variant)) {
    errors.push(`${where}: default_variant "${p.default_variant}" not in variants`);
  }
  const langValues = new Set(p.languages || []);
  for (const opt of p.language_options || []) {
    if (!langValues.has(opt.value)) errors.push(`${where}: language option "${opt.value}" missing from languages`);
  }
  for (const lang of p.languages || []) {
    if (!(p.language_options || []).some((opt) => opt.value === lang)) {
      errors.push(`${where}: language "${lang}" has no label`);
    }
  }
  const paramByApiKey = new Map();
  const payloadSources = new Set(Object.values(p.worker_payload?.fields || {}).map((spec) => spec.from));
  for (const param of p.param_schema || []) {
    if (param.apiKey) {
      if (paramByApiKey.has(param.apiKey)) errors.push(`${where}: duplicate apiKey "${param.apiKey}"`);
      paramByApiKey.set(param.apiKey, param);
    }
    if (param.switchApiKey) {
      paramByApiKey.set(param.switchApiKey, { ...param, type: 'switch', default: !!param.default });
    }
    if (!param.apiKey && param.source !== 'synth' && param.type !== 'variant') {
      errors.push(`${where}: param "${param.key}" has no apiKey`);
    }
    if (param.type === 'select') {
      let optionValues = null;
      if (param.options?.length) {
        optionValues = param.options.map((o) => o.value);
      } else if (param.optionsFrom === 'language_options') {
        optionValues = (p.language_options || []).map((o) => o.value);
      } else if (param.optionsFrom === 'variants') {
        optionValues = (p.variants || []).map((v) => v.id);
      }
      if (!optionValues || optionValues.length === 0) {
        errors.push(`${where}: select param "${param.key}" has no options`);
      } else {
        if (new Set(optionValues).size !== optionValues.length) {
          errors.push(`${where}: select param "${param.key}" has duplicate option values`);
        }
        if (!optionValues.includes(param.default)) {
          errors.push(`${where}: select param "${param.key}" default "${param.default}" is not an option`);
        }
      }
      if (param.optionsFrom === 'language_options' && !(p.languages || []).length) {
        errors.push(`${where}: param "${param.key}" reads language_options but languages is empty`);
      }
      if (param.optionsFrom === 'variants' && !variantIds.size) {
        errors.push(`${where}: param "${param.key}" reads variants but variants is empty`);
      }
    }
    if (param.type === 'variant' && !variantIds.has(param.default)) {
      errors.push(`${where}: variant param "${param.key}" default "${param.default}" not in variants`);
    }
    if (!p.builtin && param.apiKey && param.source !== 'synth' && param.type !== 'variant') {
      const mapped = payloadSources.has(`p.${param.apiKey}`) || RESERVED_PAYLOAD_KEYS.has(param.apiKey);
      if (!mapped) {
        errors.push(`${where}: param "${param.key}" (apiKey "${param.apiKey}") is not consumed by worker_payload`);
      }
    }
  }
  for (const field of p.summary_fields || []) {
    if (!(p.param_schema || []).some((param) => param.key === field)) {
      errors.push(`${where}: summary field "${field}" has no param_schema entry`);
    }
  }
  for (const [name, spec] of Object.entries(p.worker_payload?.fields || {})) {
    const from = spec.from || '';
    const m = /^p\.(.+)$/.exec(from);
    if (!m) {
      if (!/^(v|cfg)\.|^const$/.test(from) && !Object.prototype.hasOwnProperty.call(spec, 'const')) {
        errors.push(`${where}: payload field "${name}" has unknown source "${from}"`);
      }
      continue;
    }
    const param = paramByApiKey.get(m[1]);
    if (!param && !RESERVED_PAYLOAD_KEYS.has(m[1])) {
      errors.push(`${where}: payload field "${name}" references unknown param apiKey "${m[1]}"`);
      continue;
    }
    if (!param) continue;
    const hasFieldDefault = Object.prototype.hasOwnProperty.call(spec, 'default');
    const expected = param.type === 'emotion_text' ? param.textDefault : param.default;
    const hasExpected = param.type === 'emotion_text'
      ? Object.prototype.hasOwnProperty.call(param, 'textDefault')
      : Object.prototype.hasOwnProperty.call(param, 'default');
    if (hasFieldDefault && hasExpected && JSON.stringify(spec.default) !== JSON.stringify(expected)) {
      errors.push(
        `${where}: payload field "${name}" default ${JSON.stringify(spec.default)}`
        + ` != param "${param.key}" default ${JSON.stringify(expected)}`,
      );
    }
  }
}

if (errors.length) {
  console.error('providers manifest invalid:');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log(`providers manifest ok: ${manifest.cloud.length} cloud, ${manifest.local.length} local`);
