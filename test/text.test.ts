import { test } from "node:test";
import assert from "node:assert/strict";
import { align, signed, speechLangOf, splitSentences, stripMarkdown, voiceName, wordAt } from "../src/text.ts";

const b = (text: string, i: number) => ({ text, offset: i * 1e7, duration: 5e6 });

test("align maps boundaries to character spans, forward only", () => {
  const text = "The cat saw the other cat.";
  const words = align(text, ["The", "cat", "saw", "the", "other", "cat"].map(b));
  assert.deepEqual(words.map((w) => text.slice(w.from, w.to)), ["The", "cat", "saw", "the", "other", "cat"]);
  assert.equal(words[5].from, 22); // the second "cat", not the first
  assert.equal(words[1].start, 1);
  assert.equal(words[1].end, 1.5);
});

test("align skips a word it cannot find without derailing the rest", () => {
  const text = "It cost $5 today.";
  const words = align(text, ["It", "cost", "five dollars", "today"].map(b));
  assert.equal(words[2].from, -1);
  assert.equal(text.slice(words[3].from, words[3].to), "today");
});

test("wordAt", () => {
  const words = align("a b c", ["a", "b", "c"].map(b));
  assert.equal(wordAt(words, -0.1), -1);
  assert.equal(wordAt(words, 0), 0);
  assert.equal(wordAt(words, 1.2), 1);
  assert.equal(wordAt(words, 99), 2);
});

test("splitSentences gives spans that point back into the text", () => {
  const text = "First one. Second one?\n- item without stop\n\n  Third!  ";
  const sentences = splitSentences(text);
  assert.deepEqual(sentences.map((s) => s.text), ["First one.", "Second one?", "- item without stop", "Third!"]);
  for (const s of sentences) assert.equal(text.slice(s.from, s.to), s.text);
});

test("splitSentences drops pieces with nothing to say", () => {
  assert.deepEqual(splitSentences("---\n\n...\n"), []);
});

test("splitSentences breaks long sentences, preferring commas", () => {
  const long = Array.from({ length: 40 }, (_, i) => `clause number ${i}`).join(", ") + ".";
  const parts = splitSentences(long);
  assert.ok(parts.length > 1);
  for (const p of parts) {
    assert.ok(p.text.length <= 300, `too long: ${p.text.length}`);
    assert.equal(long.slice(p.from, p.to), p.text);
  }
  assert.ok(parts[0].text.endsWith(","));
  const unbroken = "x".repeat(700);
  assert.equal(splitSentences(unbroken).map((p) => p.text).join(""), unbroken);
});

test("stripMarkdown keeps the words and drops the syntax", () => {
  const md = [
    "# Title",
    "",
    "Some **bold**, _italic_ and `code` with a [link](https://x.y).",
    "",
    "```js",
    "const a = 1;",
    "```",
    "",
    "- one",
    "2. two",
    "> quoted",
    "",
    "| a | b |",
    "|---|---|",
    "",
    "snake_case_name stays, 2 * 3 * 4 too.",
  ].join("\n");
  const out = stripMarkdown(md);
  assert.match(out, /^Title\n/);
  assert.match(out, /Some bold, italic and code with a link\./);
  assert.match(out, /\(code block\)/);
  assert.doesNotMatch(out, /const a/);
  assert.match(out, /^one$/m);
  assert.match(out, /^two$/m);
  assert.match(out, /^quoted$/m);
  assert.match(out, /snake_case_name stays, 2 \* 3 \* 4 too\./);
  assert.doesNotMatch(out, /[#`]/);
});

test("stripMarkdown drops an unclosed code fence to the end", () => {
  assert.equal(stripMarkdown("Look:\n```\nrm -rf /\n"), "Look:\n(code block)");
});

test("signed and voiceName", () => {
  assert.equal(signed(10, "%"), "+10%");
  assert.equal(signed(-5, "Hz"), "-5Hz");
  assert.equal(signed(0, "%"), "+0%");
  assert.equal(voiceName("en-US-EmmaMultilingualNeural", "en-US"), "Emma Multilingual");
});

test("align keeps offsets right after characters whose lowercase is longer", () => {
  const text = "İİİ ok then";
  const words = align(text, ["İİİ", "ok", "then"].map(b));
  assert.deepEqual(words.map((w) => text.slice(w.from, w.to)), ["İİİ", "ok", "then"]);
});

test("splitSentences never cuts an emoji in half", () => {
  const text = "a".repeat(299) + "😀b".repeat(10);
  const parts = splitSentences(text);
  assert.equal(parts.map((p) => p.text).join(""), text);
  for (const p of parts) assert.doesNotMatch(p.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
});

test("a lone surrogate before a long word does not stop the splitter", () => {
  const text = "\ud800 " + "a".repeat(400);
  assert.equal(splitSentences(text).at(-1)?.to, text.length);
  const emoji = "a".repeat(299) + "\u{1F600}" + "b".repeat(50);
  assert.ok(splitSentences(emoji).every((s) => s.text.isWellFormed()));
});

test("stripMarkdown leaves no stray commas or gaps around a table", () => {
  assert.equal(stripMarkdown("Keys:\n\n| Key | Does |\n|---|---|\n| M | mutes |\n"), "Keys:\n\nKey, Does\nM, mutes");
});

test("Chinese code blocks get a Chinese placeholder", () => {
  assert.equal(stripMarkdown("代码：\n```\nconst a = 1;\n```", "zh"), "代码：\n（代码块）");
});

test("Chinese long sentences are split at Chinese punctuation", () => {
  const text = "甲".repeat(250) + "，" + "乙".repeat(250);
  const parts = splitSentences(text);
  assert.ok(parts.length > 1);
  assert.equal(parts.map((p) => p.text).join(""), text);
  assert.ok(parts[0].text.endsWith("，"));
});

test("the inserted language follows the reply before the voice", () => {
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "你好，世界"), "zh");
  assert.equal(speechLangOf("zh-CN-XiaoxiaoNeural", "Hello"), "zh");
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "Hello"), "en");
});

test("Japanese text is not detected as Chinese", () => {
  assert.equal(speechLangOf("ja-JP-NanamiNeural", "日本語の説明です。"), "en");
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "日本語の説明です。"), "en");
});

test("code blocks do not choose the insertion language", () => {
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "示例代码如下：\n```js\nconst firstVariable = 1;\nconst secondVariable = 2;\n```"), "zh");
});

test("a Korean reply with Han characters is not read as Chinese", () => {
  for (const voice of ["ko-KR-SunHiNeural", "en-US-AvaMultilingualNeural"]) {
    assert.equal(speechLangOf(voice, "이 문서는 大韓民國憲法 해설입니다."), "en", voice);
    assert.equal(speechLangOf(voice, "한국어 답변입니다."), "en", voice);
    assert.equal(speechLangOf(voice, "设置里的 한국어 选项已经打开。"), "zh", voice);
  }
});

test("a Chinese reply full of file names and identifiers is still Chinese, an English one quoting Chinese is not", () => {
  const voice = "en-US-AvaMultilingualNeural";
  assert.equal(speechLangOf(voice, "我修改了 README.md 和 package.json 里的 version 字段"), "zh");
  assert.equal(speechLangOf(voice, "已更新 src/locales/zh-CN.ts 中的 voice.inUse 和 player.prevTitle。"), "zh");
  assert.equal(speechLangOf(voice, "The menu now says 设置 instead of Settings."), "en");
  assert.equal(speechLangOf(voice, "I renamed the button to 打开文件夹 so it matches Orca."), "en");
  assert.equal(speechLangOf(voice, "README.md 파일의 大韓民國 표기를 고쳤습니다."), "en");
  assert.equal(speechLangOf(voice, "I fixed the README."), "en");
});
