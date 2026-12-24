import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The worker loads the background reader, which keeps its settings in Orca's data folder.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = process.env.ORCA_USER_DATA_PATH = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
delete process.env.SPEAK_TO_ME_TTS_CMD;
delete process.env.TTS_CMD;
const { closed, revisions, speak, tipMarks } = await import("../src/worker.ts");
const background = await import("../src/background.ts");
const { titleList, titleStarts, translate } = await import("../src/i18n.ts");

/** A TTS server that answers "slow" after `delay` ms and everything else at once. */
async function tts(t: { after: (fn: () => void) => void }, delay: number) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const answer = () => {
        res.writeHead(200, { "content-type": "audio/wav" });
        res.end(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]));
      };
      if (JSON.parse(body).input === "slow") setTimeout(answer, delay);
      else answer();
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  return `http://localhost:${(server.address() as { port: number }).port}`;
}

const input = (text: string, voice: string, url: string) => ({ text, voice, rate: "+0%", pitch: "+0Hz", volume: "+0%", server: { url, voice: "alloy" } });

test("a slow server voice does not hold up the next server request", async (t) => {
  const url = await tts(t, 1_500);
  const done: string[] = [];
  const slow = speak(input("slow", "api:alloy", url)).then(() => done.push("slow"));
  const fast = speak(input("fast", "api:alloy", url)).then(() => done.push("fast"));
  await Promise.all([slow, fast]);
  assert.deepEqual(done, ["fast", "slow"]);
});

test("a slow server voice does not hold up offline voices", async (t) => {
  const url = await tts(t, 1_500);
  const done: string[] = [];
  const slow = speak(input("slow", "api:alloy", url)).then(() => done.push("server"));
  // A custom offline engine with no command set fails at once, once its turn comes.
  const offline = speak(input("hello", "custom:any", url)).then(
    () => done.push("offline"),
    () => done.push("offline"),
  );
  await Promise.all([slow, offline]);
  assert.deepEqual(done, ["offline", "server"]);
});

test("the background reader's speech ends with its signal", async (t) => {
  const { synth } = await import("../src/worker.ts");
  let asked = 0;
  const server = createServer((_req, res) => {
    asked++;
    res.writeHead(200, { "content-type": "audio/wav" });
    res.end(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
  });
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  const url = `http://localhost:${(server.address() as { port: number }).port}`;
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(synth("hello", input("hello", "api:alloy", url), stopped.signal), /cancelled/);
  assert.equal(asked, 0, "nothing was sent for a reading already stopped");
});

test("the status bar's tooltips take full-width brackets and stops in Chinese and Japanese, English ones in the other languages", () => {
  const tip = (locale: Parameters<typeof tipMarks>[0]) => {
    const { left, right, end, gap } = tipMarks(locale);
    return `Stop${left}Ctrl+M${right}${end}${gap}Next`;
  };
  assert.equal(tip("en"), "Stop (Ctrl+M). Next");
  assert.equal(tip("zh-CN"), "Stop（Ctrl+M）。Next");
  assert.equal(tip("ja"), "Stop（Ctrl+M）。Next");
  for (const locale of ["ko", "es", "fr", "de"] as const) assert.equal(tip(locale), "Stop (Ctrl+M). Next", locale);
});

test("a computer with no Orca chats of its own still gets the chats' revisions", async () => {
  const before = process.env.ORCA_USER_DATA_PATH;
  process.env.ORCA_USER_DATA_PATH = mkdtempSync(join(tmpdir(), "speak-to-me-nochats-")); // no chat database in it
  try {
    assert.deepEqual(await revisions(), new Map());
  } finally {
    if (before === undefined) delete process.env.ORCA_USER_DATA_PATH;
    else process.env.ORCA_USER_DATA_PATH = before;
  }
});

const LOCALES = ["en", "zh-CN", "ko", "ja", "es", "fr", "de"] as const;

test("a tooltip that ends its sentence after an error or a title has one mark there, in every language", () => {
  for (const locale of LOCALES) {
    const { end, gap } = tipMarks(locale);
    const plain = closed(locale, "status.problem", "problem", "It broke");
    assert.equal(plain, translate(locale, "status.problem", { problem: "It broke" }), locale);
    for (const problem of ["It broke.", "It broke。", "It broke...", "It broke. "]) assert.equal(closed(locale, "status.problem", "problem", problem), plain, `${locale} ${problem}`);
    // A half-width mark brings no room for the next sentence along, which in Chinese and Japanese follows at once.
    for (const mark of ["?", "!", "？", "！"]) assert.equal(closed(locale, "status.problem", "problem", `It broke${mark}`), plain.replace(`It broke${end}`, `It broke${mark}${gap || /[？！]/.test(mark) ? "" : " "}`), `${locale} ${mark}`);
    assert.equal(closed(locale, "status.next", "list", "Fix it; Done."), translate(locale, "status.next", { list: "Fix it; Done" }), locale);
    assert.equal(closed(locale, "status.reading", "name", "Fix it."), translate(locale, "status.reading", { name: "Fix it" }), locale);
    // The panel's own errors, as the status bar gets them.
    for (const key of ["errors.gptNotConfigured", "errors.gptUrl", "errors.gptUrlInvalid", "errors.gptTimeout", "errors.gptAudio"] as const)
      assert.doesNotMatch(closed(locale, "status.problem", "problem", translate(locale, key)), /[.。]\s*[.。]/, `${locale} ${key}`);
  }
});

test("a mark a value ends on is not followed by a second one, in every language", () => {
  /** What the value says at the end of a sentence, and whether the sentence still adds its own stop there. */
  const cases: [value: string, said: string, stop: boolean][] = [
    // A shortened title, as most long ones are.
    ["Fix the lo…", "Fix the lo…", false],
    ["Fix it….", "Fix it…", false],
    ["Fix it‥", "Fix it‥", false],
    ["修复登录……", "修复登录……", false],
    // A mark inside closing quotes, of every language's kind.
    ['Say "Done."', 'Say "Done."', false],
    ["Say 'Done.'", "Say 'Done.'", false],
    ["Say “Done.”", "Say “Done.”", false],
    ["Say “Done.”.", "Say “Done.”", false],
    ["Say “Done?”", "Say “Done?”", false],
    ["Say “Fix the lo…”", "Say “Fix the lo…”", false],
    ["„Fertig.“", "„Fertig.“", false],
    ["»Fertig.«", "»Fertig.«", false],
    ["« Fini. »", "« Fini. »", false],
    ["「完了。」", "「完了。」", false],
    ["『完了！』", "『完了！』", false],
    ["Say “Done”", "Say “Done”", true],
    ["Say “Done”.", "Say “Done”", true],
    // A mark that leads on to something: the sentence ends there instead.
    ["Fix it:", "Fix it", true],
    ["Fix it：", "Fix it", true],
    ["Fix it;", "Fix it", true],
    ["Fix it；", "Fix it", true],
    ["Fix it,", "Fix it", true],
    ["Fix it，", "Fix it", true],
    ["Fix it、", "Fix it", true],
    // The half-width Japanese marks.
    ["Fix it｡", "Fix it", true],
    ["Fix it､", "Fix it", true],
    ["「完了｡｣", "「完了｡｣", false],
    ["Fix it?!", "Fix it?!", false],
    ["Fix it?.", "Fix it?", false],
    // Markdown emphasis around a whole title.
    ["**Done.**", "**Done**", true],
    ["**TODO:**.", "**TODO**", true],
    ["**Fix *this,***", "**Fix *this***", true],
    ["**Done?**.", "**Done?**", false],
    ["*Done?*", "*Done?*", false],
    ["__Fix the lo…__", "__Fix the lo…__", false],
    ["**Done**", "**Done**", true],
    ["****Fix.****", "****Fix****", true],
    // Three dots after a mark start no file pattern.
    ["*...and more.*", "*...and more*", true],
    // The same marks where they close nothing.
    ["Delete *.*", "Delete *.*", true],
    ["Rename **/*.* to a.*.", "Rename **/*.* to a.*", true],
    ["rm a.__", "rm a.__", true],
    ["v1.~", "v1.~", true],
    ["Move *.log to a.*", "Move *.log to a.*", true],
    // The opening mark stands in brackets or code that ended before.
    ["Fix (*ptr) in foo.*", "Fix (*ptr) in foo.*", true],
    ["f(*args).*", "f(*args).*", true],
    ["Move `*args` to a.*.", "Move `*args` to a.*", true],
    ["*Fix f(x) now.*", "*Fix f(x) now*", true],
    ["Fix 「*ptr」 in foo.*", "Fix 「*ptr」 in foo.*", true],
    ["Fix 『*ptr』 in foo.*", "Fix 『*ptr』 in foo.*", true],
    ["Fix 【*ptr】 in foo.*", "Fix 【*ptr】 in foo.*", true],
    ["**Fix 「it」.**", "**Fix 「it」**", true],
    // Brackets are a part of the sentence, which still ends after them.
    ["Fix it (etc.)", "Fix it (etc.)", true],
    ["Fix it", "Fix it", true],
    // Nothing but marks: they are all there is to show.
    ["...", "...", false],
    ["。", "。", false],
    [":", ":", true],
    ["**.**", "**.**", false],
    ["*:", "*", true],
    // One or two dots that stand alone or end a path are a command's own.
    ["cd ..", "cd ..", false],
    ["rm -rf .", "rm -rf .", false],
    ["cd ../..", "cd ../..", false],
    ["dir ..\\..", "dir ..\\..", false],
    ["**cd ..**", "**cd ..**", false],
  ];
  for (const locale of LOCALES) {
    const { end, gap } = tipMarks(locale);
    for (const [key, name] of [["status.next", "list"], ["status.problem", "problem"], ["status.reading", "name"]] as const) {
      const sentence = translate(locale, key);
      for (const [value, said, stop] of cases) {
        // In Korean, Japanese and German the name stands inside the sentence, whose own stop comes later and stays.
        // A half-width end takes a space before the next sentence where the language itself puts none.
        const next = !gap && /[!-~«»]$/.test(said) && !sentence.endsWith(`{${name}}${end}`) ? " " : "";
        const wanted = (stop ? sentence : sentence.replace(`{${name}}${end}`, `{${name}}${next}`)).replace(`{${name}}`, () => said);
        assert.equal(closed(locale, key, name, value), wanted, `${locale} ${key} ${value}`);
      }
    }
  }
  assert.equal(closed("zh-CN", "status.reading", "name", "Fix it?"), "正在朗读 Fix it? 点击打开聊天。");
  assert.equal(closed("en", "status.reading", "name", "Fix the lo…"), "Reading Fix the lo… Click to open the chat.");
  assert.equal(titleList("en", ["**A:**", "Delete *.*", "**B.**"]), "**A**; Delete *.*; **B.**");
  assert.equal(titleList("en", ["cd ..", "git add .", "Done."]), "cd ..; git add .; Done.");
  // A last title of nothing but marks is shown all the same: the count before the list has it.
  const next = (titles: string[]) => closed("en", "status.next", "list", titleList("en", titles), titleStarts("en", titles));
  assert.equal(next(["Done", "..."]), "Next: Done; ...");
  assert.equal(next(["Done", ":"]), "Next: Done; :.");
  assert.equal(next(["Done", "**.**"]), "Next: Done; **.**");
  assert.equal(next(["Done", "Fix it:"]), "Next: Done; Fix it.");
  // A line cut right after a title's separator still ends as a sentence.
  assert.equal(closed("en", "status.next", "list", "Done; ", [6]), "Next: Done.");
  assert.equal(closed("en", "status.next", "list", "$& {list}."), "Next: $& {list}.", "a value is written as it is");
});

test("an error or a title as long as a server likes to make it is put in a tooltip at once", () => {
  const started = performance.now();
  for (const long of [`${" ".repeat(80_000)}x`, `It broke${". ".repeat(80_000)}x`, `${"…".repeat(80_000)}x`]) {
    closed("en", "status.problem", "problem", long);
    titleList("en", [long, long]);
  }
  assert.ok(performance.now() - started < 1_000, `${Math.round(performance.now() - started)} ms`);
});

/** What stands between a field's name and its value, as each language writes it. */
const COLONS = { en: ": ", "zh-CN": "：", ko: ": ", ja: "：", es: ": ", fr: "\u00a0: ", de: ": " };
const gpt = { url: "http://127.0.0.1:9880", refAudioPath: "ref.wav", promptText: "Ref.", promptLang: "zh", textLang: "zh", mediaType: "ogg" };
const GPT_CASES = [
  ["an empty address", { url: " " }, "errors.gptNotConfigured"],
  ["an address without http", { url: "localhost:9880" }, "errors.gptUrl"],
  ["an address of another kind", { url: "ftp://localhost:9880" }, "errors.gptUrl"],
  ["an address that cannot be read", { url: "127.0.0.1:9880" }, "errors.gptUrl"],
  ["an address with nothing after http://", { url: "http://" }, "errors.gptUrlInvalid"],
  ["an address with a space in it", { url: "http://my server:9880" }, "errors.gptUrlInvalid"],
  ["an address with a port that does not exist", { url: "http://127.0.0.1:99999" }, "errors.gptUrlInvalid"],
  ["an address with an unclosed bracket", { url: "http://[::1" }, "errors.gptUrlInvalid"],
  ["an https address that cannot be read", { url: " HTTPS://:9880 " }, "errors.gptUrlInvalid"],
  ["a user name and password in the address", { url: "http://me:secret@127.0.0.1:9880" }, "errors.gptUrlInvalid"],
  ["only a user name in the address", { url: "https://secret@127.0.0.1:9880/" }, "errors.gptUrlInvalid"],
  ["a query in the address", { url: "http://127.0.0.1:9880?x=1" }, "errors.gptUrlInvalid"],
  ["a bare ? after the address", { url: "http://127.0.0.1:9880/?" }, "errors.gptUrlInvalid"],
  ["a fragment in the address", { url: "http://127.0.0.1:9880/#" }, "errors.gptUrlInvalid"],
  ["an address with half of http://", { url: "http:" }, "errors.gptUrl"],
  ["no address at all", { url: undefined }, "errors.gptNotConfigured"],
  ["no reference audio path at all", { refAudioPath: undefined }, "errors.gptNotConfigured"],
  ["no reference text at all", { promptText: undefined }, "errors.gptNotConfigured"],
  ["an empty reference audio path", { refAudioPath: "" }, "errors.gptNotConfigured"],
  ["an empty reference text", { promptText: " " }, "errors.gptNotConfigured"],
  ["an unsupported text language", { textLang: "xx" }, "voice.gptTextLang", "xx"],
  ["an unsupported prompt language", { promptLang: "xx" }, "voice.gptPromptLang", "xx"],
  ["an unsupported format", { mediaType: "flac" }, "voice.gptMedia", "flac"],
  ["no text language at all", { textLang: undefined }, "voice.gptTextLang", ""],
  ["a prompt language that is null", { promptLang: null }, "voice.gptPromptLang", ""],
  ["a format left empty", { mediaType: "" }, "voice.gptMedia", ""],
  ["a text language of spaces only", { textLang: " " }, "voice.gptTextLang", ""],
  ["a prompt language of spaces only", { promptLang: " " }, "voice.gptPromptLang", ""],
  ["a format of spaces only", { mediaType: " " }, "voice.gptMedia", ""],
  ["settings that can be sent", {}, undefined],
] as const;

for (const [name, change, key, refused] of GPT_CASES) test(`GPT-SoVITS with ${name}: what the panel and the background reading say, in every language`, async (t) => {
  const real = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = (async () => (sent++, new Response(new Uint8Array([0x4f, 0x67, 0x67, 0x53]), { status: 200 }))) as typeof fetch;
  t.after(() => void (globalThis.fetch = real));
  const gptsovits = { ...gpt, ...change } as never;
  const voice = { voice: "gptsovits:default", rate: "+0%", pitch: "+0Hz", volume: "+0%" };
  const reply = { id: `chat:G:${name}`, conversationId: "chat:G", at: 0, prompt: "Hi", fromAgent: false, answer: "Short.", full: "Short.", done: true, idle: true, ready: true };
  let problem = "";
  const played: string[] = [];
  background.watchState((state) => (problem = state.problem));
  background.start({
    chats: async () => [], revisions: async () => new Map(), chatReplies: async () => [], lastAsked: async () => 0,
    pulse: async () => ({ conversationId: "chat:G", fingerprint: "" }), replies: async () => [reply],
    speak, // the worker's own
    synth: async () => { throw new Error("unused"); },
    log: () => {},
    player: () => ({ write: (chunk) => void played.push(String(chunk)), end: async () => {}, stop: () => {} }),
  });
  t.after(() => background.stop());
  for (const locale of LOCALES) {
    background.panelPulse(false, { autoRead: true, wanted: "current", include: "answer", rules: {}, ...voice, locale, gptsovits } as never);
    // A value refused here is said to be one that cannot be used, by the field's name in the panel, not to be an error of the server's.
    // With nothing chosen there, the person is told to choose.
    const field = key && translate(locale, key);
    const said = key && (refused === undefined ? field : refused ? translate(locale, "voice.voiceUnavailable", { voice: field + COLONS[locale] + refused }) : translate(locale, "errors.gptChoose", { field: field! }));
    assert.ok(!said?.includes("secret"), locale);
    if (refused !== undefined) assert.ok(!said!.includes(translate(locale, "errors.gptResponse", { error: "" }).trim()), locale);
    // Played in the panel.
    const heard = speak({ text: "Hello", ...voice, gptsovits });
    if (said) await assert.rejects(heard, { message: said }, locale);
    else assert.equal((await heard).format, "ogg");
    // Read in the background, with the saved settings.
    await background.readLatest();
    for (let i = 0; i < 200 && background.readingNow(); i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(problem, said ?? "", locale);
  }
  assert.equal(sent, key ? 0 : 2 * LOCALES.length, "settings that are refused are not sent");
  assert.equal(played.length, key ? 0 : LOCALES.length);
});
