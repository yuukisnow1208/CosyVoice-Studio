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
  for (const param of p.param_schema || []) {
    if (param.apiKey) {
      if (paramByApiKey.has(param.apiKey)) errors.push(`${where}: duplicate apiKey "${param.apiKey}"`);
      paramByApiKey.set(param.apiKey, param);
    }
  }
  for (const field of p.summary_fields || []) {
    if (!(p.param_schema || []).some((param) => param.key === field)) {
      errors.push(`${where}: summary field "${field}" has no param_schema entry`);
    }
  }
  for (const [name, spec] of Object.entries(p.worker_payload?.fields || {})) {
    const m = /^p\.(.+)$/.exec(spec.from || '');
    if (!m) continue;
    const param = paramByApiKey.get(m[1]);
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
