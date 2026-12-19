# M2 真实 Tokenizer 资产与纯 JS 离线适配器（2026-12-19）

> 状态：实现与自有测试完成，待 lead 审阅、发布许可裁定及计量账接线；本文件不宣称 M2 门已通过，不宣称整调用 usage 可由此精确分摊。仅新增自有文件，未提交。

## 1. 结论

- 已交付可独立导入、同步、纯 JavaScript 的真实文本 tokenizer 适配器 `kernel/continuity/tokenizer.js`，运行时仅依赖 Node 内置模块，不需要 Python、网络、第三方 npm 包或新增原生编译依赖。
- 官方资产 `tokenizer.json`（6,367,096 B，SHA-256 `89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614`）已原字节冻结到 `kernel/continuity/tokenizer-assets/deepseek-v4/tokenizer.json`；每次 `createRealTokenizer` 读取都会校验固定哈希，缺失/不可读/篡改均抛类型化不可用错误，绝不回落 preflight 或启发式估计。
- 与官方 Python `tokenizers==0.22.1` 的参考结果逐 ID、逐 token 字符串对账：固定夹具 **591 个向量 / 30,976 tokens** 全一致；**1283 个 added token** 逐个单独编码全一致；补充临时压力 **3,361 个向量 / 157,139 tokens** 全一致。自有 `node:test` **7/7 pass**。
- **两个必须在集成/发布前处理的风险**：① CDN zip 内没有任何 LICENSE/NOTICE/README，官方文档页未见该资产许可条款，不能宣称 MIT 或可自由再分发，不能当作已获再分发授权；② 文档页公告写 DeepSeek V4.1 Flash 更新至 `V4.1-Flash-1214`，而 zip/配置只给泛称 `deepseek_v4_tokenizer`，没有模型快照/版本字段，无法证明与某一具体在线模型逐请求完全一致。

## 2. 官方资产来源、版本、许可

| 项目 | 值 |
| --- | --- |
| 官方文档页 | https://api-docs.deepseek.com/quick_start/token_usage/ （实测 HTTP 200） |
| 文档原文（2026-12-19 观测） | “You can run the demo tokenizer code in the following zip package to calculate the token usage for your input/output.” |
| 下载链接 | https://cdn.deepseek.com/api-docs/deepseek_v4_tokenizer.zip |
| zip | `deepseek_v4_tokenizer.zip`，1,911,504 B，SHA-256 `e7310d1dafe0a86d8a5629fe78a7c763760f651db9b8682718a1781dcd6fe495` |
| zip 内容 | 仅 `deepseek_v4_tokenizer/{deepseek_tokenizer.py, tokenizer_config.json, tokenizer.json}`；观测条目时间 2026-08-28T11:42:22；未见 LICENSE、NOTICE、README、版本声明 |
| tokenizer.json | 6,367,096 B，SHA-256 `89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614`，格式 `version: 1.0`，无 truncation/padding |
| tokenizer_config.json | 3,128 B，SHA-256 `841f8cf146e3f0ad1082594a31f68ecf7608c20467ef355081333d85bbaeb1cb`；`LlamaTokenizerFast`，`model_max_length: 16384`，`add_bos_token/add_eos_token: false`，带 `chat_template` |
| deepseek_tokenizer.py | 277 B，SHA-256 `4ab78a66b76bb70fb462c6b240c8721abd4e02219a5fffb2d746bf1d3568c24e`；仅安装/加载 `transformers.AutoTokenizer` 的官方 demo，未在运行时使用 |

冻结副本的 `PROVENANCE.json` 记录以上 hash/来源与限制。

### 许可与发布建议

- 已检查 zip 列表、`tokenizer.json`/`tokenizer_config.json` 顶层结构与 `deepseek_tokenizer.py` 内容：没有可据以再分发的许可文本。公开 CDN 可下载不等于授予再分发权；外部搜索所见的 DeepSeek-V3 仓 `LICENSE-CODE`（MIT）只是其他官方仓库的线索，**不自动适用于该 CDN 资产**，不能把它写成本资产许可。
- 资产 6.37 MB，占包体明显；当前仅复制到工作区并记录来源，未修改安装/profile/打包清单。发布前应由项目负责人取得明确授权再随包分发；若无法确认，建议发布时排除该资产，由部署者通过 `createRealTokenizer({assetPath})`/`encodeDeepSeekText(text,{assetPath})` 指向自行合法取得的同一官方 `tokenizer.json`。默认资产缺失时会报 `TOKENIZER_ASSET_MISSING`，不会估算或联网下载。
- 版本歧义：适配器把身份固定为 `tokenizerId: deepseek-v4-tokenizer` + `assetSha256`，不宣称等于 `V4.1-Flash-1214` 或未来端点版本。若服务端更新 tokenizer，本 adapter 的哈希校验会拒绝替换文件；需要人工审阅新资产、更新冻结常量与参考向量并重跑对账。

## 3. 算法实现与接口

### 3.1 从冻结 JSON 读取的配置

- `normalizer` 为空 Sequence；`post_processor` 为 ByteLevel 且不自动注入 BOS/EOS；`model` 为 BPE：vocab 128,000（ID 0..127999）、merges 127,741、无 unk/dropout/byte_fallback/fuse_unk；`added_tokens` 1,283 个（special 与非 special 都按字面识别）。
- `pre_tokenizer`：① `\p{N}{1,3}` Isolated；② `[一-龥぀-ゟ゠-ヿ]+` Isolated；③ 官方长正则 Isolated；④ ByteLevel（`add_prefix_space:false, trim_offsets:true, use_regex:false`）。
- 适配器只接受与冻结 profile 完全匹配的资产结构；结构不同或哈希不同都拒绝使用。

### 3.2 纯 JS 细节

- GPT-2/ByteLevel 的 256 字节到可打印 glyph 双射表；BPE 每轮选最低 merge rank 的相邻 pair（同 rank 取最左），一次合并非重叠全部出现，再重算；初始单字节 symbol 均查 vocab。
- 三段 Isolated Split 用 JS Unicode 正则实现。注意官方 Rust 正则的 `\s`/`\S` 是 Unicode `White_Space`：JS `\s` 不包含 U+0085 但包含 U+FEFF，行为不同；实现显式用 `\p{White_Space}` 及 `[^\p{White_Space}]` 代替第三段中的 `\s`/`\S`。资产第三段正则在 JSON 内含实际 CR/LF 字符而非反斜杠转义，冻结字符串校验按真实字节处理。
- added token 先于 pretokenize/BPE 抽取：按 UTF-16 码元前缀 trie 取最左最长字面匹配，不归一化、不剥离空白（全部 single_word/lstrip/rstrip=false）；模型 BPE token 输出 byte-level glyph 字符串，added token 的 `tokens` 为原字面内容，与官方 `Encoding.tokens` 一致。
- 输入必须是 primitive string 且为 well-formed UTF-16；lone surrogate 抛 `TokenizerInputError`（`TOKENIZER_INPUT_INVALID`），不静默替换。有效 Unicode scalar 文本与官方一致。
- 没有实现 decode/offsets/type_ids/attention_mask（计量不需）；未应用 `chat_template`、未加 BOS/EOS、未截断（即使配置 model_max_length=16384，本离线计数器仍编码完整输入并返回完整整数计数）。

### 3.3 冻结 API（`kernel/continuity/tokenizer.js`）

导出常量/类/函数：`TOKENIZER_ID`、`TOKENIZER_ASSET_FILENAME`、`TOKENIZER_ASSET_SHA256`、`TOKENIZER_ASSET_BYTES`、`TOKENIZER_ASSET_URL`、`TOKENIZER_BUNDLED_ASSET_PATH`、`TOKENIZER_ASSET_INFO`、`TOKENIZER_CACHE_DEFAULTS`、`TOKENIZER_CODES`、`TokenizerError`、`TokenizerUnavailableError`、`TokenizerInputError`、`createRealTokenizer`、`encodeDeepSeekText`、`inspectTokenizerAvailability`、default。

```js
const tokenizer = createRealTokenizer(options?);
const result = tokenizer.encode(text);
// => { ids: number[], tokens: string[], tokenizerId, assetSha256, tokenCount }
tokenizer.countTokens(text);   // => integer (= result.ids.length)
tokenizer.clearCache(); tokenizer.cacheStats();

encodeDeepSeekText(text, options?); // no options: process-level singleton; returns same result shape
inspectTokenizerAvailability(options?);
// success => {available:true, tokenizerId, assetSha256, assetBytes, assetPath, vocabSize, addedTokens, merges}
// failure => {available:false, tokenizerId, assetSha256, error:{name, code, message, details}}
```

- `options`: `{ assetPath?: string, cache?: false | { maxTextEntries?, maxTextChars?, maxPieceEntries?, maxPieceChars? } }`。不传 `assetPath` 用随包冻结路径；显式传入路径仍强制校验固定 SHA-256，不接受其他 tokenizer 版本。`encodeDeepSeekText` 不传 options 复用进程默认实例；传 options 时按该 options 新建实例（便于指定资产/关闭缓存）。
- `TOKENIZER_CODES`: `TOKENIZER_ASSET_MISSING`（ENOENT/ENOTDIR）、`TOKENIZER_ASSET_UNREADABLE`（其他读取错误，如 EISDIR）、`TOKENIZER_ASSET_HASH_MISMATCH`（含 expected/actual sha、bytes、assetPath）、`TOKENIZER_ASSET_INVALID`（结构不符合冻结 profile）、`TOKENIZER_INPUT_INVALID`。`TokenizerUnavailableError` 继承 `TokenizerError`，带 `.code/.details`；无估计回退路径。
- 缓存：默认整串 LRU 上限 128 条、总计 1,000,000 UTF-16 code units；piece 缓存上限 32,768 条、每 piece ≤1024 字符、总字符预算复用 1,000,000。返回的 `ids`/`tokens` 是拷贝，调用方修改不污染缓存；`cache:false` 完全关闭缓存。每个 `createRealTokenizer` 都重新读取并校验磁盘资产哈希；通过后进程内复用已编译的不可变模型。已有 tokenizer 实例使用内存模型，磁盘后续篡改会影响下一次加载（测试已验证新调用被拒）。

## 4. 对账与测试证据

### 4.1 固定参考夹具与可复跑脚本

- 参考实现：Hugging Face `tokenizers==0.22.1`（Rust 实现，Python binding），Python 3.14.10，临时 `pip --no-deps --target <temp> tokenizers==0.22.1` 环境；仅用于生成参考结果，运行时不需要。第一次尝试的 tokenizers 1.0.0 API 已无经典 `encode`，未采用。
- 生成脚本 `kernel/tests/m2-tokenizer-reference.py` 直接 `Tokenizer.from_file` 读取仓库冻结的官方 `tokenizer.json`，验证每向量默认 encode 与 `add_special_tokens=False` 一致；输出 `kernel/tests/m2-tokenizer-reference.json`。夹具 SHA-256 `f6addc8c0dc8573e482e5238218e48a278016c9c9cb155cf9d0d2a0338599551`，462,110 B；重跑到临时输出得到完全相同 SHA，可复现。
- 夹具规模：**591 向量 / 35,656 Unicode 码点 / 30,976 tokens**；分类：empty 1、cjk 13、english 9、numbers 6、whitespace 6、emoji 5、unicode 8、control 2、special 2、added_token 22、long_mixed 1（5,054 UTF-16 code units / 2,415 tokens）、fuzz 420、long_fuzz 16、structured_fuzz 80。
- 覆盖中文/日文假名/韩文、英文与代码/JSON/SQL/URL、emoji（ZWJ、肤色、国旗、keycap）、数字 1..3 位切分与多种 Unicode 数字、空格制表/NBSP/EM SPACE/表意空格/U+0085/U+FEFF/ZWSP/U+2028/U+2029、CRLF/CR/LF、组合音标/印地/泰/阿拉伯/希伯来/希腊/西里尔/全角/连字/控制字符、特殊与非 special added token、畸形 token 前缀、长混合中文+英文+emoji、随机 fuzz。

官方参考重建命令（只临时环境需要装包；脚本路径为仓库根相对）：

```powershell
python -m pip install --no-deps --target <temp>\ref tokenizers==0.22.1
$env:PYTHONPATH='<temp>\ref'
python -X utf8 kernel/tests/m2-tokenizer-reference.py kernel/tests/m2-tokenizer-reference.json
```

### 4.2 自有测试（实际执行）

```
node --check kernel/continuity/tokenizer.js
node --test kernel/tests/m2-tokenizer.test.mjs
```

结果：**7 tests, 7 pass, 0 fail**（约 1.4s；Node v24.22.0，Windows）。用例：
1. 冻结资产 hash/bytes 与 591 官方向量逐 IDs、逐 tokens、整数 tokenCount 全一致，分类齐全。
2. 1,283 个 added token 逐个 `[id]` / `[literal]`，并验证 `<｜User｜>` 非 special 但 normalized 仍字面识别、`<image>` 识别、畸形前缀不误识别。
3. 返回拷贝、缓存命中/淘汰/上限/关闭、clearCache、整数计数，不投毒。
4. 5,054 code-unit 混合长文 cached/uncached 一致与整串缓存命中；长连续中文/英文/数字 piece 正确性。
5. `encodeDeepSeekText` 真实整数 IDs、availability 字段、PROVENANCE hash/来源/许可/版本注记。
6. 缺失资产 `TOKENIZER_ASSET_MISSING`、目录不可读 `TOKENIZER_ASSET_UNREADABLE`、同长度改 1 字节 `TOKENIZER_ASSET_HASH_MISMATCH`；不产生估计值；先前进程缓存不掩盖再次篡改；恢复原字节后同路径可用；`inspectTokenizerAvailability` 返回 `available:false` 与错误。
7. 非字符串入参 TypeError、lone surrogate `TokenizerInputError`/`TOKENIZER_INPUT_INVALID`、非法 cache/assetPath 选项显式失败，合法 emoji 仍正常编码。

### 4.3 补充压力对账（临时、未入库）

临时脚本对同一官方库生成 3,361 个额外向量（seed 991733）：1,800 个全 Unicode scalar 随机码点串、1,200 个偏向空白/组合/标点/符号/Emoji/汉字范围串、361 个针对 U+0085/U+FEFF/U+200B/U+2028 等空白/控制邻域的探针；合计 157,139 tokens，JS 与官方 IDs/tokens **全部一致**（约 283ms JS 对账）。该压力脚本位于已清理的临时目录，不属于固定验收夹具；固定证据以 §4.1 的 591 向量为准。

### 4.4 本机性能参考（单次、非 SLA）

- 冷 `createRealTokenizer()`（读 6.37MB + SHA-256 + 编译）约 0.63s；随后首个很短 encode 约 4ms。
- 5,054 字符混合长文：首次约 24.8ms，热整串缓存约 0.6ms；7,500 字符英文重复文本约 2.6ms/0.4ms。
- 连续 CJK（无标点断开）：5,600 字约 74ms/热缓存 0.8ms；21,000 字约 256ms。单次测量受 JIT/磁盘影响，只说明同步实现在本地可用且缓存对重复 system 文本有效。

## 5. 限制与未完成边界

1. **离线文本计量，不是 API 账单计量**：只对传入原始字符串按冻结资产 tokenizer 编码。不应用 `chat_template`、消息角色/工具调用包装、服务端注入内容、Reasoning/隐藏输出、缓存前缀计费差异等；不输出或分摊整调用 usage（prompt+cache hit+completion+reasoning 等需由提供方 usage 字段记账）；不能宣称逐请求与服务端精确相等。若服务端 usage 给出权威 token 数，应以服务端为准并记录所用离线 tokenizer 身份。
2. **模型版本适用边界**：见 §2；官方下载包与公告模型名存在泛称/快照歧义，无模型快照字段，无法独立证明与 2026-12-19 后在线端点持续一致。
3. **Unicode 表实现边界**：Rust regex Unicode 属性表与 JS 引擎 ICU 版本可能不同，未逐一穷举所有 1,114,112 个 scalar；已用系统/符号 curated、全范围随机、空白差异探针和 1283 added tokens 验证。基线 Node v24.22.0；换 Node 大版本后应重跑本对账。
4. **非法输入**：lone surrogate UTF-16 显式拒绝，不属于有效 Unicode 文本对账；业务层应确保输入是正常 JS 字符串。
5. **许可/体积**：见 §2，需 lead/权利人裁定；尚未做打包纳入或发布资产清单改动。
6. **集成未做**：本任务范围仅 tokenizer 能力与自有测试/报告；未修改装配器、usage 账、plugin、存储/真实库/配置/安装，未提交。lead 需将本模块接入 usage 计量路径并由独立验收确认 M2 门。

## 6. 新增/修改文件与哈希

仅新增以下自有文件（未提交）：

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `kernel/continuity/tokenizer.js` | 24,237 | `dc51a9f66c348029465dfa90354d15a22852754c31afcf14991a964213b3e111` |
| `kernel/continuity/tokenizer-assets/deepseek-v4/tokenizer.json` | 6,367,096 | `89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614` |
| `kernel/continuity/tokenizer-assets/deepseek-v4/PROVENANCE.json` | 1,646 | `5f44a654c75a377a57f2ed8a6355953739e0b604d71493f22cad08916bbe0e40` |
| `kernel/tests/m2-tokenizer.test.mjs` | 16,489 | `2babc19d2a59d08569fe8cf58082183faf8e0a8a441ee7a73e423eec19735ed6` |
| `kernel/tests/m2-tokenizer-reference.py` | 12,751 | `850661bccedc5061f3f59601afef16176b0a8c60165fcbc98ad272b5582912c5` |
| `kernel/tests/m2-tokenizer-reference.json` | 462,110 | `f6addc8c0dc8573e482e5238218e48a278016c9c9cb155cf9d0d2a0338599551` |
| `docs/过程/M2-真实tokenizer资产与适配器-2026-12-19.md` | — | 本报告不写入自大小/自哈希；最终值见交付回报 |

## 7. 待 lead 决策/后续

- 发布许可与 6.37MB 资产是否随包：需负责人确认；未确认前不建议对资产作 MIT/可自由分发声明。
- 是否将 `deepseek-v4-tokenizer` + 固定 assetSha256 写入 usage 账的 tokenizer 身份字段，并在服务端 usage 不一致时以提供方为准；由 lead/相关 task 接线。
- 若后续官方发布新 tokenizer：重走资产来源/许可/哈希冻结、适配器结构校验更新、参考夹具生成与压力对账，不能只替换 JSON 绕过固定哈希。
