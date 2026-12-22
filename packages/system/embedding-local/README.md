# engram-embedding-local · K5a

Local, deterministic embedding provider for v5 retrieval. It is offline and has no model download or network call. The built-in `engram-hash-ngram-v1` provider (256 dimensions) uses NFKC case-folded word features, Chinese character/bigram/trigram features and character trigrams; it is a vector-overlap baseline, not a neural semantic model. A real local embedding model can be injected via config.provider {id, dimension, embed}. Provider absence/failure is reported; there is no lexical fallback.

## Service

Plugin: `embeddingLocalPlugin` → service `embeddingLocal`; injects `featureSwitches`; registers `retrieval.embedding` (default true). `EmbeddingLocal` can also be constructed with `{provider}` (provider undefined = built-in, null = unavailable).

- `status()` → `{available, code, reason, modelId, dimension}`.
- `embed(text)` → `{modelId, dimension, vector}` (normalized, frozen, finite).
- `embedMany(texts)` → array of embed results.
- `similarity(a, b)` → cosine in [-1, 1].

Provider contract: `{id: string, dimension: integer 8..4096, embed(text) => number[] or Float32Array, available?: false, reason?}`. A wrong-length/non-finite provider result becomes `EMBEDDING_UNAVAILABLE`. `lexicalTerms(text)` is exported for FTS5 tokenization: words plus Chinese bigrams.

## Errors and boundary

`EMBEDDING_INVALID` (bad input/config), `EMBEDDING_UNAVAILABLE` (switch off, no provider, provider marked unavailable or throws). When unavailable, callers must pause automatic matching with the reason and must not fall back to lexical guesses; explicit known-slug open is a different path. `retrieval.embedding` off makes status unavailable before provider execution. No UI, index, or disclosure implementation lives here.

`node --test "test/*.test.js"`.
