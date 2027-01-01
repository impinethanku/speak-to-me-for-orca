import assert from "node:assert/strict";
import child_process from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import type { Reply } from "../src/replies.ts";

// The worker as Orca starts it, to see what it writes in the status bar. Its files go to a folder of their own.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-tips-"));
const dir = (process.env.HOME = process.env.USERPROFILE = process.env.ORCA_USER_DATA_PATH = process.env.TEMP);
// No voice of this computer's own is looked for: no command set for one, and every program is missing.
delete process.env.SPEAK_TO_ME_TTS_CMD;
delete process.env.TTS_CMD;
const realExecFile = child_process.execFile;
child_process.execFile = ((...args: unknown[]) => void (args.at(-1) as (error: Error) => void)(new Error("no such program"))) as never;
syncBuiltinESMExports();

const { default: activate, deactivate, speak, voices } = await import("../src/worker.ts");
const background = await import("../src/background.ts");
const { net } = await import("../src/tts.ts");

mock.timers.enable({ apis: ["setInterval", "Date"], now: 400_000_000 });
/** The tooltip each status bar item was last given. */
const tips = new Map<string, string | undefined>();
await activate({
  panels: { handle: () => {}, post: () => {} },
  commands: { register: () => {} },
  host: { call: async (_method: string, item: { id: string; tooltip?: string }) => void tips.set(item.id, item.tooltip) },
  log: () => {},
} as never);
after(() => {
  deactivate();
  mock.timers.reset();
  child_process.execFile = realExecFile;
  syncBuiltinESMExports();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const base = { autoRead: true, wanted: "current", include: "answer", rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%", anywhere: false, barTitle: 20 };
const LOCALES = ["en", "zh-CN", "ko", "ja", "es", "fr", "de"] as const;
const run = async (seconds: number) => {
  for (let i = 0; i < seconds; i++) {
    mock.timers.tick(1_000);
    for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
  }
};

/** One chat is read aloud and the others wait: what the "reading" item says in each language. */
let round = 0;
async function whileReading(reading: string, ...waiting: string[]) {
  const n = ++round;
  const chats = [reading, ...waiting].map((title, i) => ({ id: `chat:${n}-${i}`, epoch: "e", title }));
  let rev = "1";
  const reply = (id: string): Reply => ({ id: `${id}:1`, conversationId: id, at: Date.now(), prompt: "Hi", fromAgent: false, answer: "Short.", full: "Short.", done: true, idle: true, ready: true });
  background.start({
    chats: async () => chats,
    revisions: async () => new Map(chats.map((c) => [c.id.slice("chat:".length), rev])),
    chatReplies: async (id) => (rev === "1" ? [] : [reply(`chat:${id}`)]),
    lastAsked: async () => 0,
    pulse: async () => ({ conversationId: null, fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: () => new Promise(() => {}),
    log: () => {},
  });
  background.panelPulse(false, base as never);
  await run(2);
  rev = "2";
  await run(6);
  const said = LOCALES.map((locale) => {
    background.panelPulse(false, { ...base, locale } as never);
    background.refreshState();
    return tips.get("reading");
  });
  background.stopReading();
  // Each that waited is read next and stopped too, so nothing is left for the next round.
  for (const _ of waiting) {
    await run(2);
    background.stopReading();
  }
  return said;
}

test("the status bar says what is read and what is next with one mark after each title, in every language", async () => {
  assert.deepEqual(await whileReading("Fix it.", "Ship it."), [
    "Reading Fix it. Click to open the chat. Next: Ship it.",
    "正在朗读 Fix it。点击打开聊天。接下来：Ship it。",
    "Fix it의 답을 읽는 중입니다. 누르면 채팅을 엽니다(원격 채팅 제외). 다음 차례: Ship it.",
    "Fix it を読み上げ中です。クリックするとチャットを開きます。次：Ship it。",
    "Leyendo Fix it. Haz clic para abrir el chat. Siguiente: Ship it.",
    "Lecture à voix haute\u00a0: Fix it. Cliquez pour ouvrir le chat. Ensuite : Ship it.",
    "Liest Fix it vor. Klicke, um den Chat zu öffnen. Als Nächstes: Ship it.",
  ]);
});

test("the status bar puts one mark between two titles that wait, in every language", async () => {
  const said = await whileReading("Fix it", "Ship it.", "Really?", "Done:");
  assert.deepEqual(said.map((tip) => tip!.slice(tip!.indexOf("Ship it"))), ["Ship it; Really?; Done.", "Ship it；Really?；Done。", "Ship it; Really?; Done.", "Ship it；Really?；Done。", "Ship it; Really?; Done.", "Ship it\u00a0; Really?\u00a0; Done.", "Ship it; Really?; Done."]);
});

test("a star in one waiting title does not pair with a star in the next, in every language", async () => {
  const said = await whileReading("Fix it", "Fix *args", "**Ship it.**", "Delete a.*");
  const lists = ["Fix *args; **Ship it**; Delete a.*.", "Fix *args；**Ship it**；Delete a.*。"];
  assert.deepEqual(said.map((tip) => tip!.slice(tip!.indexOf("Fix *args"))), [lists[0], lists[1], lists[0], lists[1], lists[0], lists[0]!.replaceAll("; ", "\u00a0; "), lists[0]]);
});

test("the status bar puts nothing after the \"…\" of a title cut short, in every language", async () => {
  assert.deepEqual(await whileReading("Fix the login page of the shop", "Ship the new version today"), [
    "Reading Fix the login page o… Click to open the chat. Next: Ship the new version…",
    "正在朗读 Fix the login page o…点击打开聊天。接下来：Ship the new version…",
    "Fix the login page o…의 답을 읽는 중입니다. 누르면 채팅을 엽니다(원격 채팅 제외). 다음 차례: Ship the new version…",
    "Fix the login page o… を読み上げ中です。クリックするとチャットを開きます。次：Ship the new version…",
    "Leyendo Fix the login page o… Haz clic para abrir el chat. Siguiente: Ship the new version…",
    "Lecture à voix haute\u00a0: Fix the login page o… Cliquez pour ouvrir le chat. Ensuite : Ship the new version…",
    "Liest Fix the login page o… vor. Klicke, um den Chat zu öffnen. Als Nächstes: Ship the new version…",
  ]);
});

test("the status bar says why a reply was not read with one mark after the reason, in every language", async () => {
  const latest = { id: "chat:P:1", conversationId: "chat:P", at: 0, prompt: "Hi", fromAgent: false, answer: "Short.", full: "Short.", done: true, idle: true, ready: true };
  background.start({
    chats: async () => [], revisions: async () => new Map(), chatReplies: async () => [], lastAsked: async () => 0,
    pulse: async () => ({ conversationId: "chat:P", fingerprint: "" }), replies: async () => [latest],
    speak, // the worker's own, which refuses this address
    synth: async () => { throw new Error("unused"); },
    log: () => {},
  });
  const gptsovits = { url: "localhost:9880", refAudioPath: "ref.wav", promptText: "Ref.", promptLang: "zh", textLang: "zh", mediaType: "ogg" };
  const said: (string | undefined)[] = [];
  for (const locale of LOCALES) {
    background.panelPulse(false, { ...base, voice: "gptsovits:default", locale, gptsovits } as never);
    await background.readLatest();
    for (let i = 0; i < 200 && background.readingNow(); i++) await new Promise((resolve) => setImmediate(resolve));
    said.push(tips.get("autoread"));
  }
  assert.deepEqual(said, [
    "The last reply was not read: Enter a GPT-SoVITS server URL that starts with http:// or https://. Press the shortcut for the latest reply to try again.",
    "上一条回复未能朗读：请填写以 http:// 或 https:// 开头的 GPT-SoVITS 服务器地址。请按“朗读最新回复”的快捷键重试。",
    "답을 읽지 못했습니다: http:// 또는 https://로 시작하는 GPT-SoVITS 서버 주소를 입력하세요. 들으려면 답을 못 읽은 채팅에서 마지막 답 읽기 단축키를 누르세요.",
    "最後の返信を読み上げられませんでした：http:// または https:// で始まる GPT-SoVITS サーバーの URL を入力してください。もう一度試すには、最新の返信のショートカットを押してください。",
    "La última respuesta no se leyó: Indica una URL del servidor de GPT-SoVITS que empiece por http:// o https://. Pulsa el atajo de la respuesta más reciente para volver a intentarlo.",
    "La dernière réponse n'a pas été lue\u00a0: Indiquez une URL du serveur GPT-SoVITS qui commence par http:// ou https://. Appuyez sur le raccourci de la dernière réponse pour réessayer.",
    "Die letzte Antwort wurde nicht vorgelesen: Gib eine URL des GPT-SoVITS-Servers an, die mit http:// oder https:// beginnt. Drücke das Tastenkürzel für die neueste Antwort, um es erneut zu versuchen.",
  ]);
});

test("the voice list comes with saved GPT-SoVITS settings that lack a field, without the GPT-SoVITS voice", async (t) => {
  const real = net.fetch;
  net.fetch = (async () => new Response(JSON.stringify([{ ShortName: "en-US-AvaNeural", Locale: "en-US", Gender: "Female" }]))) as typeof fetch;
  t.after(() => void (net.fetch = real));
  const whole = { url: "http://127.0.0.1:9880", refAudioPath: "ref.wav", promptText: "Ref.", promptLang: "zh", textLang: "zh", mediaType: "ogg" };
  const names = async (gptsovits: object) => {
    background.panelPulse(false, { ...base, gptsovits } as never);
    return (await voices()).voices.map((v) => v.ShortName).filter((name) => name === "en-US-AvaNeural" || name.startsWith("gptsovits:"));
  };
  assert.deepEqual(await names(whole), ["en-US-AvaNeural", "gptsovits:default"]);
  for (const field of ["url", "refAudioPath", "promptText"]) assert.deepEqual(await names({ ...whole, [field]: undefined }), ["en-US-AvaNeural"], field);
});
