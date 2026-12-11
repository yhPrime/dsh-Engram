# kernel/models

本地双模型运行时（P0 lane）。CPU ONNX，无网络调用。

| 角色 | 模型 | 产物文件 |
| --- | --- | --- |
| bi-encoder（384 维句嵌入） | `Xenova/all-MiniLM-L6-v2` | `model-minilm.onnx` + `tokenizer-minilm.json` + `tokenizer-config-minilm.json` |
| cross-encoder（相关性 rerank） | `Xenova/ms-marco-MiniLM-L-6-v2` | `model-rerank.onnx` + `tokenizer-rerank.json` + `tokenizer-config-rerank.json` |

模型文件默认放在 `ENGRAM_MODELS_DIR`（缺省 `~/.dsh/engram/models`），文件名为固定契约，见
`ARTIFACT_NAMES`。来源、字节数与 sha256 见 `_tmp/p0/models/report.md`。

## 用法

```js
import { createLocalModels } from './kernel/models/index.js'

const models = await createLocalModels()
if (!models.available) {
  // fail-open：走 BM25 / 纯 beta 兜底，不阻塞写入
  return fallback(models.reason)
}
const vector = await models.embed(text)          // Float32Array(384)，已做 mean pooling + L2 归一化
const score = await models.rerank(query, passage) // number，越大越相关
await models.dispose()
```

## 依赖（可选）

- `onnxruntime-node`（实测 1.31.1，win32-x64 napi-v6 绑定）
- `@huggingface/tokenizers`（实测 0.1.3，纯 JS，无原生绑定）

缺任一依赖或模型文件时，`createLocalModels()` 返回 `{ available: false, reason }`，`embed()` /
`rerank()` 返回 `null`；不会抛错，也不会阻塞记忆写入。

## 可配置项

`createLocalModels({ modelDir, numThreads, embedMaxLength, rerankMaxLength, loadRuntime, runtimeVersion })`：
`numThreads > 0` 时设 `intraOpNumThreads`，否则用 ORT 默认；tokenizer 截断长度默认 256 / 512。
`loadRuntime` 用于测试注入（生产走动态 `import`）。

## 已知打包缺口（需 lead 处理）

根 `package.json` 的 `files` 只有 `kernel/*.js`、`kernel/*.mjs`，`kernel/models/` 子目录不会进入
发布包；发布前需增补 `kernel/models/*.js`（本 lane 不改根 `package.json`）。
