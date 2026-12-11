import assert from 'node:assert/strict';
import { ChannelUnavailableError, hostChat, probeHost, resolveHostRoute } from '../host.mjs';

const tests = [];
function test(name, fn) {
  tests.push([name, fn]);
}

function makeCtx(options) {
  const opts = options || {};
  const calls = [];
  const selection = opts.selection === undefined ? { provider: 'deepseek-account', model: 'deepseek-flash' } : opts.selection;
  const llm = {
    stream(request) {
      calls.push(request);
      const chunks = opts.chunks || [];
      return (async function* () {
        for (const chunk of chunks) yield chunk;
      })();
    },
    async listProviders() {
      return opts.providers === undefined ? ['deepseek-account', 'qianwen-token-plan'] : opts.providers;
    },
    async listModels() {
      return ['deepseek-flash', 'deepseek-pro'];
    },
  };
  const ctx = {
    get(name) {
      if (name === 'llm') return opts.llm === undefined ? llm : opts.llm;
      if (name === 'agentDefaultModel') return { currentSelection: () => selection };
      return null;
    },
  };
  return { ctx, calls };
}

test('streams text deltas and normalizes usage/route', async () => {
  const { ctx, calls } = makeCtx({
    chunks: [
      { type: 'text-delta', text: 'po' },
      { type: 'text-delta', text: 'ng' },
      { type: 'usage', usage: { outputTokens: 2, reasoningTokens: 0 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  });
  const result = await hostChat(ctx, { system: 'sys', user: 'ping', maxTokens: 16, temperature: 0 });
  assert.equal(result.text, 'pong');
  assert.equal(result.channel, 'host');
  assert.equal(result.provider, 'deepseek-account');
  assert.equal(result.model, 'deepseek-flash');
  assert.equal(result.usage.outputTokens, 2);
  assert.equal(calls[0].system, 'sys');
  assert.equal(calls[0].temperature, 0);
  assert.equal(calls[0].maxTokens, 16);
  assert.equal(calls[0].messages[0].content[0].text, 'ping');
});

test('prefers block-end text over deltas', async () => {
  const { ctx } = makeCtx({
    chunks: [
      { type: 'text-delta', text: 'po' },
      { type: 'block-end', block: { type: 'text', text: 'pong' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  });
  const result = await hostChat(ctx, { user: 'ping' });
  assert.equal(result.text, 'pong');
});

test('accepts an explicitly captured llm service after ctx is gone', async () => {
  const captured = makeCtx({
    chunks: [
      { type: 'text-delta', text: 'po' },
      { type: 'text-delta', text: 'ng' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  });
  const ctx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) };
      return null;
    },
  };
  const result = await hostChat(ctx, { user: 'ping', llm: captured.ctx.get('llm'), maxTokens: 32 });
  assert.equal(result.text, 'pong');
  assert.equal(captured.calls.length, 1);
});

test('rejects empty text when finish is max-tokens', async () => {
  const { ctx } = makeCtx({ chunks: [{ type: 'finish', reason: { kind: 'max-tokens' } }] });
  await assert.rejects(() => hostChat(ctx, { user: 'ping' }), /host llm returned empty text/);
});

test('surfaces finish error messages', async () => {
  const { ctx } = makeCtx({
    chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } }],
  });
  await assert.rejects(() => hostChat(ctx, { user: 'ping' }), /host llm error: boom/);
});

test('reports missing host llm service', async () => {
  await assert.rejects(() => hostChat({ get: () => null }, { user: 'ping' }), (error) => error instanceof ChannelUnavailableError);
});

test('omits temperature for openai-codex', async () => {
  const { ctx, calls } = makeCtx({
    selection: { provider: 'openai-codex', model: 'gpt-5' },
    chunks: [{ type: 'finish', reason: { kind: 'stop' } }],
  });
  await hostChat(ctx, { user: 'ping', temperature: 0.3 });
  assert.equal(calls[0].provider, 'openai-codex');
  assert.equal('temperature' in calls[0], false);
});

test('config route overrides host default selection', async () => {
  const { ctx, calls } = makeCtx({ chunks: [{ type: 'finish', reason: { kind: 'stop' } }] });
  await hostChat(ctx, { user: 'ping', provider: 'qianwen-token-plan', model: 'deepseek-v4.1-flash-1017' });
  assert.equal(calls[0].provider, 'qianwen-token-plan');
  assert.equal(calls[0].model, 'deepseek-v4.1-flash-1017');
});

test('resolveHostRoute rejects when no route exists', () => {
  assert.throws(() => resolveHostRoute({ get: () => null }, {}), (error) => error instanceof ChannelUnavailableError);
});

test('probeHost returns availability, route and probe text', async () => {
  const { ctx } = makeCtx({
    chunks: [
      { type: 'text-delta', text: 'pong' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  });
  const report = await probeHost(ctx, {});
  assert.equal(report.available, true);
  assert.equal(report.routable, true);
  assert.equal(report.ok, true);
  assert.equal(report.text, 'pong');
  assert.equal(report.providers.count, 2);
  assert.equal(report.models.count, 2);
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
