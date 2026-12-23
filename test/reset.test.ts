import assert from "node:assert/strict";
import { test } from "node:test";
import { resetSettings } from "../panel/reset.ts";

const defaultRules = { code: "mention", links: "skip" } as { code: string; links: string; skipLines?: string[] };
const defaults = {
  voice: "en-US-AvaMultilingualNeural",
  rate: 0,
  rules: { ...defaultRules },
  favourites: [] as string[],
  botVoices: {} as Record<string, string>,
  mutedBots: [] as string[],
  mutedWords: [] as string[],
  apiTts: { url: "", key: "", model: "", voice: "", oldModels: [] as string[] },
  gptsovits: { url: "", refAudioPath: "", promptText: "", promptLang: "zh", textLang: "zh", mediaType: "ogg" },
};

test("a reset keeps the server and the lines to skip, and puts a server voice back to the default voice", () => {
  const apiTts = { url: "http://localhost:8080", key: "secret", model: "kokoro", voice: "af_bella", oldModels: ["tts-1"] };
  const current = {
    ...defaults,
    voice: "api:af_bella",
    rate: 30,
    rules: { code: "skip", links: "read", skipLines: ["HEARTBEAT"] },
    favourites: ["en-US-AvaNeural"],
    botVoices: { reviewer: "en-GB-SoniaNeural" },
    mutedBots: ["research"],
    mutedWords: ["HEARTBEAT_OK"],
    apiTts,
    gptsovits: { url: "http://127.0.0.1:9880", refAudioPath: "ref.wav", promptText: "Ref.", promptLang: "zh", textLang: "zh", mediaType: "ogg" },
  };
  const after = resetSettings(defaults, defaultRules, current);
  assert.deepEqual(after.apiTts, apiTts);
  assert.deepEqual(after.gptsovits, current.gptsovits);
  assert.deepEqual(after.rules, { code: "mention", links: "skip", skipLines: ["HEARTBEAT"] });
  assert.equal(after.voice, defaults.voice);
  assert.equal(after.rate, 0);
  assert.deepEqual([after.favourites, after.botVoices, after.mutedBots, after.mutedWords], [current.favourites, current.botVoices, current.mutedBots, current.mutedWords]);
});

test("a reset with no lines to skip adds none", () => {
  const after = resetSettings(defaults, defaultRules, { ...defaults, rules: { code: "read", links: "read" } });
  assert.deepEqual(after.rules, defaultRules);
});
