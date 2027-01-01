import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { translate } from "../src/i18n.ts";
import type { MessageKey } from "../src/locales/en.ts";
import { ko } from "../src/locales/ko.ts";
import { filePlayer, fixturePlayer, PlayerError, type Player } from "../src/player.ts";

// The module keeps its settings in Orca's data folder; point it at an empty one before loading it.
const temp = (process.env.TEMP = process.env.TMP = process.env.TMPDIR = process.env.ORCA_USER_DATA_PATH = mkdtempSync(join(tmpdir(), "speak-to-me-test-")));
const background = await import("../src/background.ts");

const never = new AbortController().signal;

test("WAV pieces play one at a time, never concatenated", async () => {
  const played: Buffer[] = [];
  const play = async (audio: Buffer) => {
    played.push(Buffer.from(audio));
  };
  const player = filePlayer("wav", never, play as never);
  const a = Buffer.from("RIFF....WAVEa");
  const b = Buffer.from("RIFF....WAVEb");
  const c = Buffer.from("RIFF....WAVEc");
  player.write(a);
  player.write(b);
  await new Promise((resolve) => setImmediate(resolve));
  player.write(c);
  await player.end();
  assert.deepEqual(played, [a, b, c]);
});


test("a piece written while another plays is not joined to it", async () => {
  const played: Buffer[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const play = async (audio: Buffer) => {
    played.push(Buffer.from(audio));
    if (played.length === 1) await gate;
  };
  const player = filePlayer("wav", never, play as never);
  const a = Buffer.from("first");
  const b = Buffer.from("second");
  player.write(a);
  player.write(b);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await player.end();
  assert.equal(played.length, 2);
  assert.deepEqual(played[0], a);
  assert.deepEqual(played[1], b);
});

test("stop drops the pieces still waiting", async () => {
  const played: Buffer[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const play = async (audio: Buffer) => {
    played.push(Buffer.from(audio));
    await gate;
  };
  const player = filePlayer("wav", never, play as never);
  player.write(Buffer.from("first"));
  player.write(Buffer.from("second"));
  await new Promise((resolve) => setImmediate(resolve));
  player.stop();
  // The first piece then ends on its own: what waited behind it must be gone, not played next.
  release();
  await player.end();
  assert.equal(played.length, 1);
});

test("fixturePlayer records what it is given", () => {
  const player = fixturePlayer();
  player.write(Buffer.from("x"));
  assert.equal(player.chunks.length, 1);
});

/** A PATH with no ffplay, only a stand-in `aplay` that notes what it was asked to play. */
async function withoutFfplay(work: (played: () => string) => Promise<void>) {
  const { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const bin = mkdtempSync(join(tmpdir(), "speak-to-me-bin-"));
  const log = join(bin, "played");
  writeFileSync(join(bin, "aplay"), `#!/bin/sh\necho "$1" >> "${log}"\n`);
  chmodSync(join(bin, "aplay"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    await work(() => (existsSync(log) ? readFileSync(log, "utf8") : ""));
  } finally {
    process.env.PATH = path;
  }
}

test("on Linux without ffplay, an online voice's MP3 is not given to a system player and says what to install", { skip: process.platform !== "linux" }, () =>
  withoutFfplay(async (played) => {
    const { playOnce, PlayerError } = await import("../src/player.ts");
    await assert.rejects(playOnce(Buffer.from("ID3 mp3"), undefined, never, "mp3"), (error: unknown) => error instanceof PlayerError && error.missing && /ffmpeg/.test(error.message));
    assert.equal(played(), "", "aplay was not asked to play MP3");
    // WAV still plays through the system player.
    await playOnce(Buffer.from("RIFF....WAVE"), undefined, never, "wav");
    assert.match(played(), /\.wav/);
  }));

test("without ffplay a reading still ends, through playOnce and the player createPlayer picks", { skip: process.platform !== "linux" }, () =>
  withoutFfplay(async () => {
    const { createPlayer, playOnce, PlayerError } = await import("../src/player.ts");
    // Nothing that can play MP3: it ends at once, telling what is missing.
    const missing = (error: unknown) => error instanceof PlayerError && error.missing;
    await assert.rejects(playOnce(Buffer.from("ID3 mp3"), 1, never, "mp3"), missing);
    const mp3 = createPlayer("mp3", never, "linux");
    mp3.write(Buffer.from("ID3 mp3"));
    await assert.rejects(mp3.end(), missing);
    // WAV plays through the system player and the reading ends.
    const wav = createPlayer("wav", never, "linux");
    wav.write(Buffer.from("RIFF....WAVEa"));
    wav.write(Buffer.from("RIFF....WAVEb"));
    await wav.end();
  }));

const gptPrefs = {
  autoRead: true, wanted: "current", include: "answer", rules: {}, voice: "gptsovits:default",
  rate: "+0%", pitch: "+0Hz", volume: "+0%",
  gptsovits: { url: "http://127.0.0.1:9880", refAudioPath: "ref.wav", promptText: "Ref.", promptLang: "zh", textLang: "zh", mediaType: "ogg" },
} as never;
/** Long enough to be read as two pieces. */
const long = Array.from({ length: 6 }, (_, i) => `Sentence number ${i} is here to make several pieces.`).join(" ");

/** Reads one reply with a GPT-SoVITS voice. No GPT-SoVITS server and no player run: `speak` and the player are stand-ins. `failsAtEnd`: what the player's end rejects with. */
async function readWithGpt(answer: string, speak: (text: string, signal?: AbortSignal) => Promise<string>, locale = "en", failsAtEnd?: PlayerError) {
  const reply = { id: `chat:A:${answer.length}`, conversationId: "chat:A", at: 0, prompt: "Hi", fromAgent: false, answer, full: answer, done: true, idle: true, ready: true };
  const player = { formats: [] as string[], written: [] as string[], ended: 0, stopped: 0 };
  const problems: string[] = [];
  background.watchState(({ problem }) => problems.push(problem));
  background.start({
    chats: async () => [], revisions: async () => new Map(), chatReplies: async () => [], lastAsked: async () => 0,
    pulse: async () => ({ conversationId: "chat:A", fingerprint: "" }), replies: async () => [reply],
    speak: async (input, signal) => ({ audio: Buffer.from(await speak((input as { text: string }).text, signal)).toString("base64"), boundaries: [] }),
    synth: async () => { throw new Error("unused"); },
    log: () => {},
    player: (format): Player => {
      player.formats.push(format);
      return { write: (chunk) => void player.written.push(String(chunk)), end: async () => {
        player.ended++;
        if (failsAtEnd) throw failsAtEnd;
      }, stop: () => void player.stopped++ };
    },
  });
  background.panelPulse(false, { ...(gptPrefs as object), locale } as never);
  await background.readLatest();
  const settle = async (until: () => boolean) => {
    for (let i = 0; i < 200 && !until(); i++) await new Promise((resolve) => setImmediate(resolve));
  };
  return { player, problems, settle };
}

test("a GPT-SoVITS voice is read through the worker as OGG, and its player is closed", async () => {
  try {
    const { player, settle } = await readWithGpt("Short.", async () => "OggS");
    await settle(() => !background.readingNow());
    assert.deepEqual(player, { formats: ["ogg"], written: ["OggS"], ended: 1, stopped: 0 });
    // The settings went to this test's own folder, not to the real one in Orca's data folder.
    assert.ok(existsSync(join(temp, "speak-to-me", "prefs.json")));
  } finally {
    background.stop();
  }
});

test("when GPT-SoVITS fails after the first piece, the player is still closed", async () => {
  try {
    let made = 0;
    const { player, problems, settle } = await readWithGpt(long, async () => {
      if (made++) throw new Error("the server went away");
      return "OggS";
    });
    await settle(() => !background.readingNow());
    assert.equal(made, 2);
    assert.deepEqual(player, { formats: ["ogg"], written: ["OggS"], ended: 1, stopped: 0 });
    assert.equal(problems.at(-1), "the server went away");
    assert.equal(background.readingNow(), false);
  } finally {
    background.stop();
  }
});

test("a player that fails at the end of a GPT-SoVITS reading says so in the panel's language", async () => {
  try {
    const { player, problems, settle } = await readWithGpt(long, async () => "OggS", "ko", new PlayerError("errors.noSound", true));
    await settle(() => !background.readingNow());
    assert.equal(player.written.length, 2);
    assert.equal(problems.at(-1), ko["errors.noSound"]);
    assert.equal(background.readingNow(), false);
  } finally {
    background.stop();
  }
});

test("a GPT-SoVITS server lost partway through a reading is told in the panel's language, as the worker puts it", async () => {
  const real = globalThis.fetch;
  try {
    let asked = 0;
    globalThis.fetch = (async () => {
      if (asked++) throw new TypeError("fetch failed");
      return new Response("OggS", { status: 200 });
    }) as typeof fetch;
    const { speak } = await import("../src/worker.ts");
    const { player, problems, settle } = await readWithGpt(
      long,
      async (text, signal) => Buffer.from((await speak({ text, voice: "gptsovits:default", rate: "+0%", pitch: "+0Hz", volume: "+0%" }, signal)).audio, "base64").toString(),
      "ko",
    );
    await settle(() => !background.readingNow());
    assert.equal(asked, 2);
    assert.deepEqual(player.written, ["OggS"]);
    assert.equal(problems.at(-1), ko["errors.gptConnection"].replace("{error}", "fetch failed"));
  } finally {
    globalThis.fetch = real;
    background.stop();
  }
});

test("stopping a GPT-SoVITS reading while the next piece is made stops its player", async () => {
  try {
    let made = 0;
    const { player, settle } = await readWithGpt(long, (_text, signal) =>
      made++ ? new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new Error("cancelled")))) : Promise.resolve("OggS"));
    await settle(() => made === 2);
    assert.equal(background.readingNow(), true);
    background.stopReading();
    await settle(() => player.stopped > 0);
    assert.equal(player.stopped, 1);
    assert.equal(background.readingNow(), false);
  } finally {
    background.stop();
  }
});

test("filePlayer passes OGG and AAC through to the player", async () => {
  for (const format of ["ogg", "aac"] as const) {
    const seen: string[] = [];
    const player = filePlayer(format, never, (async (_audio: Buffer, _seconds?: number, _signal?: AbortSignal, ext?: string) => { seen.push(ext!); }) as never);
    player.write(Buffer.from("audio"));
    await player.end();
    assert.deepEqual(seen, [format]);
  }
});

test("on Windows without ffplay, an offline voice's WAV says to install FFmpeg", { skip: process.platform !== "win32" }, async (t) => {
  // C:\\ffmpeg may hold a real ffplay, so every spawn is made to fail as a missing program does.
  t.mock.method(childProcess, "spawn", () => {
    const child = Object.assign(new EventEmitter(), { kill: () => true });
    process.nextTick(() => child.emit("error", new Error("ENOENT")));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => (t.mock.restoreAll(), syncBuiltinESMExports()));
  const { playOnce } = await import("../src/player.ts");
  await assert.rejects(playOnce(Buffer.from("RIFF....WAVE"), undefined, new AbortController().signal, "wav"), { key: "errors.ffmpegMissing" });
});

test("on Linux without any player, an offline voice's WAV says to install FFmpeg in every language", async (t) => {
  // The player module looks at the system as it loads, so a copy of its own is loaded as on Linux.
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  const tried: string[] = [];
  t.mock.method(childProcess, "spawn", (exe: string) => {
    tried.push(exe);
    const child = Object.assign(new EventEmitter(), { kill: () => true });
    process.nextTick(() => child.emit("error", new Error("ENOENT")));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => (Object.defineProperty(process, "platform", platform), t.mock.restoreAll(), syncBuiltinESMExports()));
  const linux = "../src/player.ts?linux";
  const { playOnce } = (await import(linux)) as typeof import("../src/player.ts");
  const error = await playOnce(Buffer.from("RIFF....WAVE"), undefined, new AbortController().signal, "wav").then(() => assert.fail("it played"), (e: { key: MessageKey }) => e);
  assert.ok(tried.includes("aplay"));
  const install = { en: /install ffmpeg/, ko: /FFmpeg를 설치/, ja: /ffmpeg をインストール/, "zh-CN": /安装 FFmpeg/, es: /instala ffmpeg/, fr: /installez ffmpeg/, de: /installiere ffmpeg/ } as const;
  for (const [locale, words] of Object.entries(install)) assert.match(translate(locale as keyof typeof install, error.key), words, locale);
});

test("on Windows without ffplay, an online voice's streamed MP3 says to install FFmpeg", { skip: process.platform !== "win32" }, async (t) => {
  t.mock.method(childProcess, "spawn", () => {
    const child = Object.assign(new EventEmitter(), { kill: () => true });
    process.nextTick(() => child.emit("error", new Error("ENOENT")));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => (t.mock.restoreAll(), syncBuiltinESMExports()));
  const { createPlayer } = await import("../src/player.ts");
  const player = createPlayer("mp3", new AbortController().signal, "win32");
  await assert.rejects(player.end(), { key: "errors.ffmpegMissing" });
});
