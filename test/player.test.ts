import assert from "node:assert/strict";
import { test } from "node:test";
import { filePlayer, fixturePlayer } from "../src/player.ts";
import * as background from "../src/background.ts";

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

test("a GPT-SoVITS voice is read through the worker as OGG", async () => {
  const reply = { id: "chat:A:1", conversationId: "chat:A", at: 0, prompt: "Hi", fromAgent: false, answer: "Short.", full: "Short.", done: true, idle: true, ready: true };
  const spoken: string[] = [];
  background.start({
    chats: async () => [], revisions: async () => new Map(), chatReplies: async () => [], lastAsked: async () => 0,
    pulse: async () => ({ conversationId: "chat:A", fingerprint: "" }), replies: async () => [reply],
    speak: async (input) => {
      spoken.push((input as { text: string }).text);
      return { audio: Buffer.from("OggS").toString("base64"), boundaries: [] };
    },
    synth: async () => { throw new Error("unused"); },
    log: () => {},
  });
  background.panelPulse(false, {
    autoRead: true, wanted: "current", include: "answer", rules: {}, voice: "gptsovits:default",
    rate: "+0%", pitch: "+0Hz", volume: "+0%",
    gptsovits: { url: "http://127.0.0.1:9880", refAudioPath: "ref.wav", promptText: "Ref.", promptLang: "zh", textLang: "zh", mediaType: "ogg" },
  } as never);
  try {
    await background.readLatest();
    for (let i = 0; i < 50 && !spoken.length; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(spoken.length, 1);
    assert.equal(spoken[0], "Short.");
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
