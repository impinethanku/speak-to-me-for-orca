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
  assert.equal(stripMarkdown("代码：\n```\nconst a = 1;\n```", "zh-CN"), "代码：\n（代码块）");
});

test("Chinese long sentences are split at Chinese punctuation", () => {
  const text = "甲".repeat(250) + "，" + "乙".repeat(250);
  const parts = splitSentences(text);
  assert.ok(parts.length > 1);
  assert.equal(parts.map((p) => p.text).join(""), text);
  assert.ok(parts[0].text.endsWith("，"));
});

test("the inserted language follows the reply before the voice", () => {
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "你好，世界"), "zh-CN");
  assert.equal(speechLangOf("zh-CN-XiaoxiaoNeural", "Hello"), "zh-CN");
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "Hello"), "en");
});

test("Japanese text is not detected as Chinese", () => {
  assert.equal(speechLangOf("ja-JP-NanamiNeural", "日本語の説明です。"), "ja");
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "日本語の説明です。"), "ja");
  // A voice that reads English only, or a Chinese one, keeps English insertions for it as before.
  assert.equal(speechLangOf("en-US-AriaNeural", "日本語の説明です。"), "en");
  assert.equal(speechLangOf("zh-CN-XiaoxiaoNeural", "日本語の説明です。"), "en");
});

test("a little quoted kana does not make a reply Japanese, the words around it do", () => {
  const voice = "en-US-AvaMultilingualNeural";
  const table: [string, string[]][] = [
    ["ja", [
      // Short answers, also with no hiragana in them.
      "はい。",
      "了解です。",
      "完了しました。",
      "OKです",
      "ビルド完了",
      "サーバーエラー",
      "目的を確認しました。",
      "終了しました。",
      // Full of English words.
      "README.md を更新し、build と test を実行しました。",
      "PR をマージして deploy しました",
      "git push しました",
      // Product and command names around a word or two of Japanese.
      "Claude Code セットアップ完了",
      "CI パス、PR OK",
      "ビルド完了：all tests passed",
      "Pull Request マージ",
      "Run the build をしてください",
      "The API を fix しました",
    ]],
    ["en", [
      "I renamed the カタカナ button and fixed the tests.",
      "I fixed テスト.",
      "Renamed カタカナ button.",
      "The button now says ありがとうございます.",
      "Renamed 設定 to フォルダを開く.",
      "I changed the menu to ファイルを開いて保存する.",
      "The strings are: ひらく、とじる、もどる。",
    ]],
    ["ko", [
      "버튼 이름을 カタカナ로 바꿨습니다.",
      "「ありがとう」라는 문구를 추가했습니다.",
      "「ファイルを開く」 메뉴를 추가했습니다.",
    ]],
    ["zh-CN", [
      "我把按钮改名为カタカナ。",
      "菜单里的「ひらがな」选项已经打开。",
      "修复了カタカナ的显示问题。",
      "改成了「ひらがな」。",
    ]],
  ];
  for (const [lang, texts] of table) for (const text of texts) assert.equal(speechLangOf(voice, text), lang, text);
  // A voice of Japanese only, and one that reads English only, keep what they had.
  for (const text of table.flatMap(([, texts]) => texts)) {
    assert.equal(speechLangOf("ja-JP-NanamiNeural", text), "ja", text);
    assert.equal(speechLangOf("en-US-AriaNeural", text), "en", text);
  }
});

test("code blocks do not choose the insertion language", () => {
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "示例代码如下：\n```js\nconst firstVariable = 1;\nconst secondVariable = 2;\n```"), "zh-CN");
});

test("a Korean reply with Han characters is not read as Chinese", () => {
  for (const voice of ["ko-KR-SunHiNeural", "en-US-AvaMultilingualNeural"]) {
    assert.equal(speechLangOf(voice, "이 문서는 大韓民國憲法 해설입니다."), "ko", voice);
    assert.equal(speechLangOf(voice, "한국어 답변입니다."), "ko", voice);
  }
  // Chinese is still Chinese for a voice that reads it; a Korean voice says its own insertions.
  assert.equal(speechLangOf("en-US-AvaMultilingualNeural", "设置里的 한국어 选项已经打开。"), "zh-CN");
  assert.equal(speechLangOf("ko-KR-SunHiNeural", "设置里的 한국어 选项已经打开。"), "ko");
  // A voice that reads English only cannot say Korean insertions.
  assert.equal(speechLangOf("en-US-AriaNeural", "한국어 답변입니다."), "en");
});

test("a Chinese reply full of file names and identifiers is still Chinese, an English one quoting Chinese is not", () => {
  const voice = "en-US-AvaMultilingualNeural";
  assert.equal(speechLangOf(voice, "我修改了 README.md 和 package.json 里的 version 字段"), "zh-CN");
  assert.equal(speechLangOf(voice, "已更新 src/locales/zh-CN.ts 中的 voice.inUse 和 player.prevTitle。"), "zh-CN");
  assert.equal(speechLangOf(voice, "The menu now says 设置 instead of Settings."), "en");
  assert.equal(speechLangOf(voice, "I renamed the button to 打开文件夹 so it matches Orca."), "en");
  assert.equal(speechLangOf(voice, "README.md 파일의 大韓民國 표기를 고쳤습니다."), "ko");
  assert.equal(speechLangOf(voice, "I fixed the README."), "en");
});

test("the words that hold a sentence together choose the language, not how many Chinese names it quotes", () => {
  const voice = "en-US-AvaMultilingualNeural";
  const english = [
    "Renamed 设置 to 打开文件夹.",
    "The button now says 打开文件夹.",
    "Added 简体中文 and 繁體中文 labels.",
    "The error was 找不到文件.",
    "I tested `npm test` and 全部通过.",
    "Fixed it: the 设置 menu.",
    // Not in the list it was made from.
    "Updated the 关于 page.",
    "Translated 保存 as Save.",
    "It shows 已完成 when done.",
    "Changed 打开 to 打开文件夹 in the menu.",
    "设置 is now 選項.",
    "Merged PR #19: the 设置 page and the 关于 dialog.",
  ];
  // Not Chinese either: a multilingual voice reads these with their own insertions.
  const korean = ["한국어 답변입니다. 漢字 표기는 中華民國입니다.", "설정 메뉴를 修正했습니다."];
  const chinese = [
    "我修改了 README.md 和 package.json 里的 version 字段",
    "在 src/i18n.ts、src/text.ts、panel/panel.ts 和 test/text.test.ts 里改了。",
    "改了 package.json 和 README.md。",
    "已修复 PR #19 的问题，见 CHANGELOG.md。",
    "更新了 Node 24、macOS 15 和 Windows 11 的说明。",
    "修改了 3 个文件：a.ts b.ts c.ts d.ts e.ts f.ts g.ts。",
    "版本 v1.5.1 发布",
    // Not in the list it was made from.
    "我已经把 README.md 改好了",
    "已删除 node_modules 目录",
    "请运行 npm test 看看结果",
    "README.md 已更新",
    "把 timeout 改成 30 秒",
    "新增 zh-CN 语言",
    "把按钮文字改成 “Open the folder”。",
    "这个 PR 修改了 src/text.ts，现在 speechLangOf 会看句子的结构。",
  ];
  for (const text of english) assert.equal(speechLangOf(voice, text), "en", text);
  for (const text of korean) assert.equal(speechLangOf(voice, text), "ko", text);
  assert.equal(speechLangOf(voice, "完了しました。設定を変更。"), "ja");
  for (const text of chinese) assert.equal(speechLangOf(voice, text), "zh-CN", text);
  // Hard to tell even for a person: these go to Chinese.
  for (const text of ["Done. 完成", "Commit abc123def 已推送。"]) assert.equal(speechLangOf(voice, text), "zh-CN", text);
});

test("a long run of symbols or digits is judged in time in proportion to its length", () => {
  // Each of these took seconds when the time grew with the square of the length.
  for (const text of ["-".repeat(100_000), "1".repeat(100_000), ".".repeat(100_000), "](".repeat(50_000), `a${"-".repeat(100_000)}5`]) {
    const started = performance.now();
    speechLangOf("en-US-AvaMultilingualNeural", text);
    assert.ok(performance.now() - started < 1_000, text.slice(0, 4));
  }
});

test("the insertion language for each kind of voice and reply", () => {
  const replies = {
    en: "I fixed the README.",
    zh: "我修改了 README.md 和 package.json 里的 version 字段",
    ko: "한국어 답변입니다.",
    ja: "日本語の説明です。",
    es: "He corregido el archivo y las pruebas.",
    fr: "J'ai corrigé le fichier et les tests.",
    de: "Ich habe die Datei und die Tests korrigiert.",
  };
  const expected: Record<string, string[]> = {
    // A multilingual voice: Chinese, Japanese and Korean by their letters; Spanish, French and German are not guessed.
    "en-US-AvaMultilingualNeural": ["en", "zh-CN", "ko", "ja", "en", "en", "en"],
    "de-DE-SeraphinaMultilingualNeural": ["en", "zh-CN", "ko", "ja", "en", "en", "en"],
    // English only, or offline: as before, Chinese for Chinese text and English otherwise.
    "en-US-AriaNeural": ["en", "zh-CN", "en", "en", "en", "en", "en"],
    "say:Alex": ["en", "zh-CN", "en", "en", "en", "en", "en"],
    // A Chinese voice: as before.
    "zh-CN-XiaoxiaoNeural": ["zh-CN", "zh-CN", "zh-CN", "en", "zh-CN", "zh-CN", "zh-CN"],
    // A voice of one language says its own.
    "ko-KR-SunHiNeural": Array(7).fill("ko"),
    "ja-JP-NanamiNeural": Array(7).fill("ja"),
    "es-MX-DaliaNeural": Array(7).fill("es"),
    "fr-CA-SylvieNeural": Array(7).fill("fr"),
    "de-AT-IngridNeural": Array(7).fill("de"),
  };
  for (const [voice, langs] of Object.entries(expected)) {
    assert.deepEqual(Object.values(replies).map((text) => speechLangOf(voice, text)), langs, voice);
  }
});

test("an English reply that quotes Korean keeps English insertions on a multilingual voice", () => {
  for (const text of ["I renamed the 설정 button to 환경 설정 and fixed the tests.", 'The label now says "읽는 단어 표시" in the panel.']) {
    assert.equal(speechLangOf("en-US-AvaMultilingualNeural", text), "en", text);
  }
});

test("the code-block note is in the language asked for", () => {
  assert.equal(stripMarkdown("코드:\n```\nconst a = 1;\n```", "ko"), "코드:\n(코드 블록)");
  assert.equal(stripMarkdown("コード：\n```\nconst a = 1;\n```", "ja"), "コード：\n（コードブロック）");
  assert.equal(stripMarkdown("Code:\n```\nconst a = 1;\n```", "de"), "Code:\n(Codeblock)");
});
