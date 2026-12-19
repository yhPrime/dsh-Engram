#!/usr/bin/env python3
"""Generate reference token IDs/tokens using the official Python tokenizers library.

This is an OFFLINE reproducibility helper, not a runtime dependency of dsh-engram.
Prepare a temporary reference environment (network only for that one-time setup):
  python -m pip install --no-deps --target <temp>/ref tokenizers==0.22.1
  set PYTHONPATH=<temp>/ref   (PowerShell: $env:PYTHONPATH = '<temp>/ref')
  python -X utf8 kernel/tests/m2-tokenizer-reference.py kernel/tests/m2-tokenizer-reference.json

The runtime adapter kernel/continuity/tokenizer.js implements the frozen asset's
pretokenizer + ByteLevel BPE + added-token extraction in pure JavaScript. The
generated JSON is checked into tests as reference evidence; m2-tokenizer.test.mjs
compares every id and token string against the JS adapter without Python.
"""
import hashlib
import json
import pathlib
import random
import sys

import tokenizers
from tokenizers import Tokenizer

ROOT = pathlib.Path(__file__).resolve().parents[2]
ASSET = ROOT / "kernel" / "continuity" / "tokenizer-assets" / "deepseek-v4" / "tokenizer.json"
DEFAULT_OUT = ROOT / "kernel" / "tests" / "m2-tokenizer-reference.json"
EXPECTED_ASSET_SHA = "89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614"

def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()

def main():
    out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_OUT
    raw = ASSET.read_bytes()
    actual_sha = sha256_bytes(raw)
    assert actual_sha == EXPECTED_ASSET_SHA, (actual_sha, EXPECTED_ASSET_SHA)
    asset = json.loads(raw.decode("utf-8"))
    added_by_id = {entry["id"]: entry for entry in asset["added_tokens"]}
    tok = Tokenizer.from_file(str(ASSET))
    assert tok.encode("Hello!").ids == tok.encode("Hello!", add_special_tokens=False).ids

    vectors = []
    seen_ids = set()

    def add(category, vector_id, text):
        assert vector_id not in seen_ids, vector_id
        seen_ids.add(vector_id)
        enc = tok.encode(text)
        # Default encode has no BOS/EOS here; make that explicit per vector.
        enc2 = tok.encode(text, add_special_tokens=False)
        assert enc.ids == enc2.ids and enc.tokens == enc2.tokens
        assert len(enc.ids) == len(enc.tokens)
        vectors.append({
            "id": vector_id,
            "category": category,
            "text": text,
            "ids": enc.ids,
            "tokens": enc.tokens,
        })

    # --- curated common cases ---
    curated = [
        ("empty", "empty", ""),
        ("cjk", "zh_hello", "你好，世界！"),
        ("cjk", "zh_sentence", "忆痕记忆自主迁移需要中文分词"),
        ("cjk", "zh_mixed_english", "中文English混合123和标点。"),
        ("cjk", "cjk_boundaries", "一龥぀ゟ゠ヿ"),
        ("cjk", "cjk_extension_a_outside_profile", "㐀䶵"),
        ("cjk", "cjk_letters_interleaved", "汉字abc汉字def"),
        ("cjk", "cjk_newlines", "中文\n换行\r\n结束"),
        ("cjk", "cjk_repeated", "重複中文重複中文重複中文"),
        ("cjk", "zh_terms", "中文词汇：经验、召回、技能、沉淀、账本。"),
        ("cjk", "zh_brackets", "「引号」《书名》【括号】"),
        ("cjk", "ja_kana", "こんにちは世界カタカナテスト"),
        ("cjk", "ja_mixed", "ひらがなとカタカナ、漢字。"),
        ("cjk", "ko_hangul", "안녕하세요 세계 한국어 테스트"),
        ("english", "en_hello", "Hello, world!"),
        ("english", "en_pangram", "The quick brown fox jumps over the lazy dog."),
        ("english", "py_code", "def fib(n):\n    return n if n < 2 else fib(n-1) + fib(n-2)\n"),
        ("english", "sql", "SELECT id, title FROM nodes WHERE status = 'active' ORDER BY id DESC;"),
        ("english", "url", "https://example.com/path?q=abc&lang=zh#frag"),
        ("english", "identifiers", "CamelCase snake_case kebab-case UPPER lower 0xDEADBEEF"),
        ("english", "contractions", "don't can't we're it's I'll"),
        ("english", "ascii_punctuation", "!\"#$%&'()*+,-./:;<=>?@[\\]^_\x60{|}~"),
        ("english", "json", '{"ok":true,"items":[1,2,3],"text":"Hello\\nworld"}'),
        ("numbers", "digits_runs", "0123456789 1234567890123"),
        ("numbers", "digits_lengths", "0 1 12 123 1234 12345 123456 1234567 12345678 123456789"),
        ("numbers", "dates_prices", "The year 2026 and price 12.50 at 09:29:18."),
        ("numbers", "arabic_indic", "١٢٣٤٥٦٧٨٩٠"),
        ("numbers", "fullwidth_superscript_roman", "１２３４５６７８９０ ²³¹ ①②③ Ⅷ Ⅻ"),
        ("numbers", "digits_letters", "123abc456def7890"),
        ("whitespace", "spaces_lead_trail", "  leading  and   trailing  "),
        ("whitespace", "newlines_mixed", "line1\nline2\r\nline3\rline4\n\n\nline5"),
        ("whitespace", "tabs_unicode_spaces", "\tindent\t\tand\r\nspaces \u00a0nbsp\u2003emspace\u3000ideographic\u1680ogham\u2009thin"),
        ("whitespace", "nel_ls_ps_bom_zwsp", "\u0085nel\u2028ls\u2029ps\ufeffbom\u200bzwsp\u2060wj"),
        ("whitespace", "space_bytes", " \t\n\r\v\f\u00a0"),
        ("whitespace", "nbsp_between", "word\u00a0\u00a0word"),
        ("emoji", "emoji_family", "emoji 😀🚀👨‍👩‍👧‍👦"),
        ("emoji", "emoji_modifiers", "👍🏽 👩🏽‍💻 🏳️‍🌈 ❤️ © ® ™"),
        ("emoji", "emoji_keys_flags", "1️⃣ 2️⃣ #️⃣ *️⃣ 🇨🇳 🇺🇸"),
        ("emoji", "emoji_sequence", "😀😃😄😁😆😅😂🤣😊😇"),
        ("emoji", "emoji_mixed", "emoji text😀中文👨‍👩‍👧‍👦end"),
        ("unicode", "accents_composed_vs_decomposed", "café vs cafe\u0301 naïve résumé"),
        ("unicode", "combining_marks", "e\u0301\u0302\u0303 a\u0308\u0327"),
        ("unicode", "indic_arabic_hebrew", "हिन्दी परीक्षा العربية اختبار עברית בדיקה"),
        ("unicode", "thai", "ไทยทดสอบ ภาษาไทย"),
        ("unicode", "greek_cyrillic", "Ελληνικά Русский українська"),
        ("unicode", "fullwidth_ascii", "全角ＡＢＣ１２３ abc"),
        ("unicode", "zero_width_joiners", "\u200d \u200c \u200b zero-width"),
        ("unicode", "ligatures_circled", "ﬁ ﬂ ﬃ ① ② ③"),
        ("control", "c0_c1_controls", "\u0000\u0001\u0007\u001b\u007f\u009f"),
        ("control", "nul_between_text", "a\u0000b"),
        ("special", "fake_token_prefix", "<｜User malformed <image"),
        ("special", "dash_like_mix", "<｜begin▁of▁sentence｜>x<｜end▁of▁sentence｜>"),
    ]
    for category, vector_id, text in curated:
        add(category, vector_id, text)

    # All representative added-token ids: first 3 (also in model vocab), upper
    # ranges, non-special added IDs, and boundary IDs. Content is read from the
    # frozen asset so the fixture is exact even for full-width/private glyphs.
    special_ids = [0, 1, 2, 128000, 128001, 128010, 128799, 128800, 128801, 128803,
                   128804, 128845, 128846, 129235, 129236, 129264, 129279]
    for sid in special_ids:
        assert sid in added_by_id, sid
        add("added_token", "added_single_%d" % sid, added_by_id[sid]["content"])
    pairs = [("a", "<｜User｜>", "b"), ("x", "<image>", "y"),
             ("中文", "<｜Assistant｜>", "中文"), ("<｜fim▁hole｜>", "x", ""),
             ("<｜begin▁of▁sentence｜>", "<｜end▁of▁sentence｜>", "z")]
    for i, (left, lit, right) in enumerate(pairs):
        add("added_token", "added_context_%d" % i, left + lit + right)

    # Verify every added token individually against the official implementation.
    all_added_ok = 0
    for entry in asset["added_tokens"]:
        enc = tok.encode(entry["content"])
        assert enc.ids == [entry["id"]], (entry, enc.ids)
        assert enc.tokens == [entry["content"]], (entry, enc.tokens)
        all_added_ok += 1

    # Long mixed text (~several thousand characters), deterministic.
    paragraphs = [
        "忆痕记忆自主工作台：在离线环境中验证真实 tokenizer 的计量能力。"
        "我们需要中文、English、numbers 1234567890、emoji 😀🚀👨‍👩‍👧‍👦 与换行\r\n\r\n"
        "The quick brown fox jumps over the lazy dog while code runs: const x = fib(42);\n",
        "  —— 对标点符号、空白\t\tU+00A0\u00a0与组合字符 cafe\u0301 的边界测试 ——  ",
        "日本語のテスト、한국어 테스트, العربية, हिन्दी, ไทย, Ελληνικά, Русский. ",
        "重复片段：经验、召回、技能、沉淀、账本；经验、召回、技能、沉淀、账本。123456789012345 ",
    ]
    long_mixed = "\n".join(paragraphs[i % len(paragraphs)] for i in range(60))
    add("long_mixed", "long_mixed_paragraphs", long_mixed)

    # Deterministic fuzz corpus from a broad character palette.
    rng = random.Random(20261219)
    palette = [
        "a", "b", "Z", "x", "q", "器", "忆", "痕", "记", "忆", "自", "主", "分", "词", "一", "龥",
        "぀", "ゟ", "゠", "ヿ", "あ", "カ", "한", "글", "é", "e", "u", "\u0301", "\u0308", "\u0327",
        "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "١", "٢", "３", "²", "①", "Ⅻ",
        "😀", "🚀", "👍", "🏽", "👨", "👩", "👧", "👦", "\u200d", "️", "©", "™", "🇨", "🇳",
        "，", "。", "！", "？", "、", "：", "；", "「", "」", "《", "》", "（", "）",
        "!", "?", ".", ",", ":", ";", "'", '"', "-", "_", "/", "\\", "(", ")", "[", "]", "{", "}",
        "<", ">", "|", "~", "\x60", "^", "@", "#", "$", "%", "&", "*", "+", "=",
        " ", " ", " ", "\t", "\n", "\r", "\r\n", "\v", "\f", "\u00a0", "\u0085", "\u2003", "\u3000",
        "\u2028", "\u2029", "\u1680", "\u2009", "\u200b", "\ufeff", "\u2060",
        "ﬁ", "Ａ", "１", "α", "Ж", "ا", "ב", "क", "ि", "ก", "ั", "\u0000",
    ]
    # Avoid splitting surrogate-pair palette items; all entries are complete code points.
    for i in range(420):
        n = rng.choice([0, 1, 2, 3, 4, 7, 12, 20, 32, 48, 64, 96, 140])
        text = "".join(rng.choice(palette) for _ in range(n))
        add("fuzz", "fuzz_%04d" % i, text)
    for i in range(16):
        n = rng.choice([220, 320, 480, 700])
        text = "".join(rng.choice(palette) for _ in range(n))
        add("long_fuzz", "long_fuzz_%02d" % i, text)

    # A few structured random English/code snippets with spaces/newlines.
    words = ["alpha", "Beta", "gamma", "tokenizer", "dsh", "engram", "don't", "123", "42",
             "忆痕", "中文", "😀", "foo_bar", "x=1", "SELECT", "return", "()", "{}", ";", ",", "."]
    for i in range(80):
        parts = [rng.choice(words) for _ in range(rng.randint(1, 35))]
        text = ""
        for part in parts:
            text += part + rng.choice([" ", " ", " ", "\n", "\t", "", ", ", ": ", " — "])
        add("structured_fuzz", "structured_%03d" % i, text)

    categories = {}
    for v in vectors:
        c = categories.setdefault(v["category"], {"vectors": 0, "chars": 0, "tokens": 0})
        c["vectors"] += 1
        c["chars"] += len(v["text"])
        c["tokens"] += len(v["ids"])

    document = {
        "schemaVersion": 1,
        "purpose": "Official tokenizers reference vectors for offline JS adapter parity tests",
        "reference": {
            "library": "tokenizers (Hugging Face, Rust implementation via Python binding)",
            "version": tokenizers.__version__,
            "python": sys.version.split()[0],
            "method": "Tokenizer.from_file(asset).encode(text); verified equal to add_special_tokens=False",
            "truncation": None,
            "padding": None,
        },
        "asset": {
            "filename": "tokenizer.json",
            "sha256": actual_sha,
            "bytes": len(raw),
            "formatVersion": asset["version"],
        },
        "allAddedTokensSingleTokenVerified": all_added_ok,
        "summary": {
            "vectors": len(vectors),
            "chars": sum(len(v["text"]) for v in vectors),
            "tokens": sum(len(v["ids"]) for v in vectors),
            "categories": categories,
        },
        "vectors": vectors,
    }
    out.write_text(json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"out": str(out), "vectors": document["summary"]["vectors"],
                      "chars": document["summary"]["chars"], "tokens": document["summary"]["tokens"],
                      "allAddedTokens": all_added_ok, "referenceVersion": tokenizers.__version__}, ensure_ascii=False))

if __name__ == "__main__":
    main()
