import assert from 'node:assert/strict';
import { directChat } from '../direct.mjs';

const tests = [];
function test(name, fn) {
  tests.push([name, fn]);
}

function makeFetch(payload, status) {
  const calls = [];
  const code = status === undefined ? 200 : status;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: code >= 200 && code < 300,
      status: code,
      async text() {
        return JSON.stringify(payload);
      },
    };
  };
  return { fetchImpl, calls };
}

test('posts OpenAI-compatible body and normalizes content/usage', async () => {
  const { fetchImpl, calls } = makeFetch({
    choices: [{ message: { content: 'pong' } }],
    usage: { prompt_tokens: 9, completion_tokens: 2, total_tokens: 11 },
  });
  const result = await directChat({
    baseURL: 'http://127.0.0.1:11434/v1/',
    apiKey: 'test-key',
    model: 'local-model',
    system: 'sys',
    user: 'ping',
    maxTokens: 32,
    temperature: 0,
    fetchImpl,
  });
  assert.equal(result.text, 'pong');
  assert.equal(result.channel, 'direct');
  assert.equal(result.usage.inputTokens, 9);
  assert.equal(result.usage.outputTokens, 2);
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-key');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, 'local-model');
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.messages[1].content, 'ping');
  assert.equal(body.max_tokens, 32);
});

test('does not send authorization without an api key', async () => {
  const { fetchImpl, calls } = makeFetch({ choices: [{ message: { content: 'ok' } }] });
  await directChat({ baseURL: 'http://x/v1', model: 'm', user: 'ping', fetchImpl });
  assert.equal('authorization' in calls[0].init.headers, false);
});

test('surfaces HTTP errors with status and body head', async () => {
  const { fetchImpl } = makeFetch({ error: { message: 'bad key' } }, 401);
  await assert.rejects(
    () => directChat({ baseURL: 'http://x/v1', model: 'm', user: 'ping', fetchImpl }),
    /direct llm HTTP 401/,
  );
});

test('times out via AbortController', async () => {
  const fetchImpl = (url, init) =>
    new Promise((resolve, reject) => {
      if (init.signal.aborted) {
        reject(new Error('aborted'));
        return;
      }
      init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  await assert.rejects(
    () => directChat({ baseURL: 'http://x/v1', model: 'm', user: 'ping', fetchImpl, timeoutMs: 20 }),
    /direct llm timeout after 20ms/,
  );
});

test('requires baseURL and model', async () => {
  await assert.rejects(() => directChat({ model: 'm', user: 'x' }), /requires baseURL/);
  await assert.rejects(() => directChat({ baseURL: 'http://x/v1', user: 'x' }), /requires model/);
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log('ok - ' + name);
  } catch (error) {
    failed += 1;
    console.error('not ok - ' + name + ': ' + (error && error.stack ? error.stack : error));
  }
}
if (failed > 0) {
  console.error(failed + ' test(s) failed');
  process.exitCode = 1;
} else {
  console.log(tests.length + ' test(s) passed');
}
