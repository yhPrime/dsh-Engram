# channel/ — P0 LLM 通道

用途：为 GAM 重构提供统一、可降级的模型调用面。宿主 llm 服务优先，OpenAI 兼容 HTTP 兜底。默认 auto：宿主缺失才走 direct，宿主运行期报错直接上抛，不静默换道。

## 契约来源（2026-12-11 实读）

- dsh-prime-memory 0.31.5 `dist/index.js:93`：`inject = ['llm', ...]`。
- 同包 `dist/llm.js:574-627`：`ctx.llm.stream({ provider, model, system, messages, temperature, maxTokens, reasoningEffort, signal, sessionId })`。
- 流式 chunk：`text-delta`（chunk.text）、`block-end`（chunk.block.type/text）、`usage`（chunk.usage）、`finish`（chunk.reason.kind，error/aborted 时 `reason.failure.message`）。
- 路由：配置 provider/model 优先，否则 `ctx.get('agentDefaultModel')?.currentSelection()`；openai-codex 不接受 temperature。

## 用法

    import { createLlmChannel } from './channel/index.mjs';
    const channel = createLlmChannel(ctx, {
      channel: 'auto',
      direct: { baseURL: 'http://127.0.0.1:11434/v1', model: 'local', apiKey: '', timeoutMs: 60000 },
      dailyLimit: 200,
    });
    const result = await channel.chat({ system: '...', user: '...', maxTokens: 512 });
    // result: { ok, channel, provider, model, text, usage, finish, latencyMs }

插件加载策略：不要把 `llm` 加进插件的 `inject`，否则没有 llm 服务的宿主会让 Engram 起不来。用 `ctx.get('llm')` 在调用点探测；失败按 fail-open 降级。

## 文件

- `host.mjs`：宿主通道。消息优先用 `@deepseek-ai/dsh-llm` 的 `createUserMessage`，模块不可用时退回文档化的纯对象形状。`probeHost` 汇总 provider/model 列表并做一次 16 token 真实调用。
- `direct.mjs`：OpenAI 兼容 `/chat/completions`，超时用 AbortController，错误信息不含密钥。
- `quota.mjs`：进程内按本地日计数的调用配额（P0 占位，落盘与成本记账在 P3）。
- `index.mjs`：统一入口 `createLlmChannel(ctx, config)`；`chat()` 带配额与 onUsage 回调，`probe()` 走宿主探测。

## 已知边界

- 未做重试与指数退避；宿主重启后配额归零。
- direct 的 apiKey 由调用方从设置读取后传入，本模块不读凭据、不写日志。
- 宿主真实调用在 dev 仓外验证：需插件装进 profile 后由 `ctx.get('llm')` 提供。单测用 fake ctx 覆盖流式归一化与降级路径。

## 测试

    node channel/tests/host.test.mjs
    node channel/tests/direct.test.mjs
    node channel/tests/channel.test.mjs