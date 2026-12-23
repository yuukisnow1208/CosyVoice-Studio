// DeepSeek polish client tests (Task 1). A node:http stub stands in for the API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { load } from './_load.mjs';

const ds = load('electron/cloud/deepseek.ts');
const markup = load('electron/cloud/markup.ts');

/** Tokens a target accepts, with pair tags split into open and close. */
function supportedSet(target, volcClosedSet) {
  const set = new Set();
  for (const def of markup.tagsFor(target, { volcClosedSet })) {
    const pair = /^<([A-Za-z]+)><\/\1>$/.exec(def.tag);
    if (pair) {
      set.add(`<${pair[1]}>`);
      set.add(`</${pair[1]}>`);
    } else {
      set.add(def.tag);
    }
  }
  return set;
}

function startStub(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function stop(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function respond(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function completion(content, finish = 'stop') {
  return {
    model: 'deepseek-flash',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  };
}

function req(over = {}) {
  return {
    reqId: 'r1',
    text: '你好世界',
    target: 'volc',
    preserveWords: true,
    density: 'medium',
    extra: '',
    volcClosedSet: false,
    ...over,
  };
}

function ok(content, over = {}) {
  return JSON.stringify({ text: content, instruction: '', chips: [], notes: [], ...over });
}

test('request body', async () => {
  let seen;
  const { server, base } = await startStub(async (rq, res) => {
    seen = JSON.parse(await readBody(rq));
    respond(res, 200, completion(ok('你好世界')));
  });
  try {
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req(),
      signal: new AbortController().signal,
      base,
    });
    assert.equal(result.ok, true);
    assert.equal(seen.model, 'deepseek-flash');
    assert.equal(seen.thinking.type, 'disabled');
    assert.equal(seen.response_format.type, 'json_object');
    assert.equal(seen.stream, false);
    assert.equal(seen.temperature, 0.6);
    assert.equal(seen.max_tokens, 2048);
    assert.match(JSON.stringify(seen.messages).toLowerCase(), /json/);
    assert.deepEqual(result.usage, { promptTokens: 10, completionTokens: 5 });
  } finally {
    await stop(server);
  }
});

test('parses fenced json and strips unsupported tags', async () => {
  const fenced = '```json\n' + ok('你好[gasp]，[happy]世界', {
    instruction: '温柔一点',
    chips: ['开心'],
    notes: ['前端标注'],
  }) + '\n```';
  const { server, base } = await startStub((_rq, res) => respond(res, 200, completion(fenced)));
  try {
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req({ text: '你好世界' }),
      signal: new AbortController().signal,
      base,
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, '你好，[happy]世界');
    assert.deepEqual(result.removedTags, ['[gasp]']);
    assert.equal(result.wordsChanged, false);
    assert.deepEqual(result.chips, []); // chips are local-only
    assert.equal(result.instruction, '温柔一点');
  } finally {
    await stop(server);
  }
});

test('local chips validated', async () => {
  const content = ok('你好', {
    instruction: 'x'.repeat(80),
    chips: ['开心', '伤心', '新闻播报', '不存在的', '大声', '讲故事'],
    notes: ['a', 'b', 'c', 'd', 'e', 'f'],
  });
  const { server, base } = await startStub((_rq, res) => respond(res, 200, completion(content)));
  try {
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req({ target: 'local', text: '你好' }),
      signal: new AbortController().signal,
      base,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.chips, ['开心', '新闻播报', '大声']);
    assert.equal(result.instruction.length, 60);
    assert.equal(result.notes.length, 5);
  } finally {
    await stop(server);
  }
});

test('401 maps to auth and the message has no key', async () => {
  const key = 'sk-secret-key-abc123';
  const { server, base } = await startStub((_rq, res) =>
    respond(res, 401, { error: { message: `Authentication Fails for ${key} (request_id: 1)` } }),
  );
  try {
    const result = await ds.polish({
      apiKey: key,
      model: 'deepseek-flash',
      req: req(),
      signal: new AbortController().signal,
      base,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'auth');
    assert.equal(result.message, 'DeepSeek API Key 无效，请在「设置 → 云端服务」重新填写');
    assert.ok(!result.message.includes(key));
  } finally {
    await stop(server);
  }
});

test('402 maps to balance', async () => {
  const { server, base } = await startStub((_rq, res) =>
    respond(res, 402, { error: { message: 'Insufficient Balance' } }),
  );
  try {
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req(),
      signal: new AbortController().signal,
      base,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'balance');
    assert.equal(result.message, 'DeepSeek 账户余额不足，请充值后再试');
  } finally {
    await stop(server);
  }
});

test('finish_reason length maps to truncated', async () => {
  const { server, base } = await startStub((_rq, res) =>
    respond(res, 200, completion(ok('你好'), 'length')),
  );
  try {
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req(),
      signal: new AbortController().signal,
      base,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'truncated');
    assert.equal(result.message, '文本太长，AI 输出被截断，请分段润色');
  } finally {
    await stop(server);
  }
});

test('empty content maps to bad_output', async () => {
  const { server, base } = await startStub((_rq, res) => respond(res, 200, completion('')));
  try {
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req(),
      signal: new AbortController().signal,
      base,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'bad_output');
    assert.equal(result.message, 'AI 返回的内容无法解析，请重试');
  } finally {
    await stop(server);
  }
});

test('abort maps to cancelled', async () => {
  const { server, base } = await startStub((_rq, res) => respond(res, 200, completion(ok('你好世界'))));
  try {
    const ctrl = new AbortController();
    ctrl.abort();
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req(),
      signal: ctrl.signal,
      base,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'cancelled');
    assert.equal(result.message, '已取消润色');
  } finally {
    await stop(server);
  }
});

test('too_long before any request', async () => {
  let requests = 0;
  const { server, base } = await startStub((_rq, res) => {
    requests += 1;
    respond(res, 200, completion(ok('你好')));
  });
  try {
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req({ text: 'a'.repeat(6001) }),
      signal: new AbortController().signal,
      base,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'too_long');
    assert.equal(result.message, '一次最多润色 6000 字，请分段处理');
    assert.equal(requests, 0);
  } finally {
    await stop(server);
  }
});

test('deepseekTest formats CNY balance', async () => {
  const { server, base } = await startStub((_rq, res) =>
    respond(res, 200, {
      is_available: true,
      balance_infos: [
        { currency: 'CNY', total_balance: '12.34', granted_balance: '2.34', topped_up_balance: '10.00' },
      ],
    }),
  );
  try {
    const result = await ds.deepseekTest({ apiKey: 'sk-test', base });
    assert.equal(result.ok, true);
    assert.equal(result.message, '连接成功，余额 ¥12.34');
  } finally {
    await stop(server);
  }
});

test('deepseekTest is_available false', async () => {
  const { server, base } = await startStub((_rq, res) =>
    respond(res, 200, { is_available: false, balance_infos: [{ currency: 'CNY', total_balance: '0.00' }] }),
  );
  try {
    const result = await ds.deepseekTest({ apiKey: 'sk-test', base });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'balance');
    assert.equal(result.message, 'Key 有效，但账户余额不足');
  } finally {
    await stop(server);
  }
});

test('user message format', () => {
  const plain = ds.buildPolishMessages(req({ extra: '' }))[1];
  assert.equal(plain.role, 'user');
  assert.equal(plain.content, '<<<原文\n你好世界\n原文>>>');

  const withExtra = ds.buildPolishMessages(req({ extra: '更活泼一点' }))[1];
  assert.equal(withExtra.content, '补充要求：更活泼一点\n<<<原文\n你好世界\n原文>>>');
});

test('prompt rule 8 uses JSON double quotes', () => {
  const system = ds.buildPolishMessages(req({}))[0].content;
  assert.ok(system.includes('空字符串 ""'), 'rule 8 must show a JSON empty string');
  assert.equal(system.includes("''"), false, 'no single-quoted empty string in the prompt');
});

test('prompt examples use only the target vocabulary', () => {
  const cases = [
    { target: 'local', volcClosedSet: false },
    { target: 'volc', volcClosedSet: false },
    { target: 'volc', volcClosedSet: true },
    { target: 'ali', volcClosedSet: false },
  ];
  for (const c of cases) {
    const system = ds.buildPolishMessages(req({ target: c.target, volcClosedSet: c.volcClosedSet }))[0].content;
    const supported = supportedSet(c.target, c.volcClosedSet);

    const line = system.split('\n').find((l) => l.startsWith('例如：'));
    assert.ok(line, `missing example line for ${c.target}/${c.volcClosedSet}`);
    const example = JSON.parse(line.slice('例如：'.length));
    for (const token of markup.findTags(example.text)) {
      assert.ok(
        supported.has(token.token),
        `${c.target}/${c.volcClosedSet} example uses unsupported ${token.token}`,
      );
    }

    const bad = /例如 (\[[^\]]+\])哈哈哈/.exec(system);
    assert.ok(bad, `missing bad-sound example for ${c.target}/${c.volcClosedSet}`);
    assert.ok(
      supported.has(bad[1]),
      `${c.target}/${c.volcClosedSet} bad example uses unsupported ${bad[1]}`,
    );
  }
});

test('parse drops invented tags but keeps the source brackets', () => {
  const source = '[happy]见[1]和[注]，好';
  const content = JSON.stringify({
    text: '[happy]见[1]和[注]，[gasping]好<emphasis>重</emphasis>',
    instruction: '',
    chips: [],
    notes: [],
  });
  const result = ds.parsePolishOutput(content, req({ text: source }), 'deepseek-flash');
  assert.equal(result.ok, true);
  assert.equal(result.text, '[happy]见[1]和[注]，好重');
  assert.deepEqual(result.removedTags, ['[gasping]', '<emphasis>', '</emphasis>']);
});

test('abort mid-flight maps to cancelled quickly', async () => {
  const { server, base } = await startStub(async (_rq, res) => {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      timer.unref?.();
    });
    try {
      respond(res, 200, completion(ok('你好世界')));
    } catch {
      // The client already closed the socket.
    }
  });
  try {
    const ctrl = new AbortController();
    const started = Date.now();
    const pending = ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: req(),
      signal: ctrl.signal,
      base,
    });
    const abortTimer = setTimeout(() => ctrl.abort(), 100);
    const result = await pending;
    clearTimeout(abortTimer);
    const elapsed = Date.now() - started;
    assert.equal(result.ok, false);
    assert.equal(result.code, 'cancelled');
    assert.equal(result.message, '已取消润色');
    assert.ok(elapsed < 1000, `cancelled after ${elapsed}ms`);
  } finally {
    await stop(server);
  }
});

test('plain local prompts forbid markup and match the model', () => {
  for (const id of ['index25', 'gsv5']) {
    const system = ds.buildPolishMessages(req({ target: 'local', localEngine: id }))[0].content;
    assert.ok(system.includes('不支持任何内联标记'), id);
    assert.ok(system.includes('会被当作普通文字直接读出来'), id);
    assert.ok(system.includes('instruction 必须为空字符串'), id);
    assert.ok(!system.includes('标记语义'), id);
    assert.ok(!system.includes('- [breath]'), id);
    assert.ok(system.includes(id === 'index25' ? '当前引擎：IndexTTS-2.5。' : '当前引擎：GPT-SoVITS V5。'), id);
    const line = system.split('\n').find((l) => l.startsWith('例如：'));
    const example = JSON.parse(line.slice('例如：'.length));
    assert.deepEqual(markup.findTags(example.text), [], id);
    assert.equal(example.instruction, '', id);
    assert.deepEqual(example.chips, [], id);
  }
  const i25 = ds.buildPolishMessages(req({ target: 'local', localEngine: 'index25' }))[0].content;
  assert.ok(i25.includes('<词|拼音>'), 'IndexTTS pronunciation syntax must be documented');
});

test('voxcpm prompt and parser follow the frozen mode', () => {
  const clone = ds.buildPolishMessages(req({ target: 'local', localEngine: 'voxcpm', voxcpmMode: 'clone' }))[0].content;
  assert.ok(clone.includes('当前引擎：VoxCPM2（克隆模式）'));
  assert.ok(clone.includes('描述整体风格或情绪'));
  assert.ok(!clone.includes('- [breath]'));
  const design = ds.buildPolishMessages(req({ target: 'local', localEngine: 'voxcpm', voxcpmMode: 'design' }))[0].content;
  assert.ok(design.includes('声音设计模式必须填写'));

  for (const mode of ['ultimate', 'basic']) {
    const system = ds.buildPolishMessages(req({ target: 'local', localEngine: 'voxcpm', voxcpmMode: mode }))[0].content;
    assert.ok(system.includes('instruction 必须为空字符串'), mode);
    const parsed = ds.parsePolishOutput(
      JSON.stringify({ text: '你好', instruction: '温柔一点', chips: ['开心'], notes: [] }),
      req({ target: 'local', localEngine: 'voxcpm', voxcpmMode: mode, text: '你好' }),
      'm',
    );
    assert.equal(parsed.ok, true);
    assert.equal(parsed.instruction, '');
    assert.deepEqual(parsed.chips, []);
  }

  const parsed = ds.parsePolishOutput(
    JSON.stringify({ text: '你好', instruction: ' 温柔一点 ', chips: ['开心'], notes: [] }),
    req({ target: 'local', localEngine: 'voxcpm', voxcpmMode: 'design', text: '你好' }),
    'm',
  );
  assert.equal(parsed.instruction, '温柔一点');
  assert.deepEqual(parsed.chips, []);
});

test('plain local sanitize strips all known markup and invented tokens', () => {
  const source = '你好[1]和[注]<词|zhong4>';
  const content = JSON.stringify({
    text: '[breath]你好<strong>真的</strong>[happy][1]和[注][giggle]<emphasis>重</emphasis><词|zhong4>',
    instruction: 'x',
    chips: ['开心'],
    notes: [],
  });
  for (const id of ['index25', 'gsv5', 'voxcpm']) {
    const result = ds.parsePolishOutput(content, req({ target: 'local', localEngine: id, voxcpmMode: 'ultimate', text: source }), 'm');
    assert.equal(result.ok, true, id);
    assert.equal(result.text, '你好真的[1]和[注]重<词|zhong4>', id);
    assert.deepEqual(
      result.removedTags,
      ['[breath]', '<strong>', '</strong>', '[happy]', '[giggle]', '<emphasis>', '</emphasis>'],
      id,
    );
    assert.equal(result.instruction, '', id);
    assert.deepEqual(result.chips, [], id);
  }
});

test('minimax prompt and parser drop instruction and chips', () => {
  const system = ds.buildPolishMessages(req({ target: 'minimax' }))[0].content;
  assert.ok(system.includes('instruction 必须为空字符串'));
  assert.ok(!system.includes('标记语义'));
  assert.ok(!system.includes('停顿密度'));
  const result = ds.parsePolishOutput(
    JSON.stringify({ text: '[breath]你好', instruction: '温柔', chips: ['开心'], notes: [] }),
    req({ target: 'minimax', text: '你好' }),
    'm',
  );
  assert.equal(result.ok, true);
  assert.equal(result.text, '你好');
  assert.equal(result.instruction, '');
  assert.deepEqual(result.chips, []);
  assert.deepEqual(result.removedTags, ['[breath]']);
});

test('polish resolves to a PolishFail when text is undefined', async () => {
  const { server, base } = await startStub((_rq, res) =>
    respond(res, 401, { error: { message: 'Authentication Fails' } }),
  );
  try {
    const result = await ds.polish({
      apiKey: 'sk-test',
      model: 'deepseek-flash',
      req: { text: undefined },
      signal: undefined,
      base,
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'auth');
  } finally {
    await stop(server);
  }
});