import assert from 'node:assert/strict';
import { ChannelUnavailableError, createLlmChannel } from '../index.mjs';

const tests = [];
function test(name, fn) {
  tests.push([name, fn]);
}

function fakeFetch(text) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
      },
    };
  };
  return { fetchImpl, calls };
}

test('auto falls back to direct when host llm is missing', async () => {
  const { fetchImpl, calls } = fakeFetch('pong');
  const channel = createLlmChannel(
    { get: () => null },
    { channel: 'auto', direct: { baseURL: 'http://local/v1', model: 'm', fetchImpl } },
  );
  const result = await channel.chat({ user: 'ping' });
  assert.equal(result.channel, 'direct');
  assert.equal(result.text, 'pong');
  assert.equal(calls.length, 1);
});

test('auto does not fall back on a runtime host failure', async () => {
  const { fetchImpl } = fakeFetch('pong');
  const ctx = {
    get(name) {
      if (name === 'llm') {
        return {
          stream() {
            return (async function* () {
              yield { type: 'finish', reason: { kind: 'error', failure: { message: 'provider down' } } };
            })();
          },
        };
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) };
      return null;
    },
  };
  const channel = createLlmChannel(ctx, {
    channel: 'auto',
    direct: { baseURL: 'http://local/v1', model: 'm', fetchImpl },
  });
  await assert.rejects(() => channel.chat({ user: 'ping' }), /provider down/);
});

test('reports unavailable when neither channel works', async () => {
  const channel = createLlmChannel({ get: () => null }, { channel: 'auto' });
  await assert.rejects(() => channel.chat({ user: 'ping' }), (error) => error instanceof ChannelUnavailableError);
});

test('enforces the in-memory daily quota', async () => {
  const { fetchImpl } = fakeFetch('ok');
  const channel = createLlmChannel(
    { get: () => null },
    { channel: 'direct', dailyLimit: 1, direct: { baseURL: 'http://local/v1', model: 'm', fetchImpl } },
  );
  await channel.chat({ user: 'one' });
  await assert.rejects(() => channel.chat({ user: 'two' }), /daily LLM call limit reached/);
  assert.deepEqual(channel.quota().used, 1);
});

test('emits usage records without breaking the call', async () => {
  const { fetchImpl } = fakeFetch('ok');
  const seen = [];
  const channel = createLlmChannel(
    { get: () => null },
    {
      channel: 'direct',
      direct: { baseURL: 'http://local/v1', model: 'm', fetchImpl },
      onUsage(record) {
        seen.push(record);
        throw new Error('sink failure must not escape');
      },
    },
  );
  const result = await channel.chat({ user: 'ping' });
  assert.equal(result.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].channel, 'direct');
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
