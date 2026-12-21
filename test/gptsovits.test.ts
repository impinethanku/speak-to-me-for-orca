import assert from "node:assert/strict";
import { test } from "node:test";
import { GptSovitsError, gptSovitsProblem, gptSovitsSynthesize, isGptSovitsVoice, type GptSovitsConfig } from "../src/gptsovits.ts";

const config: GptSovitsConfig = {
  url: "http://127.0.0.1:9880/",
  refAudioPath: "C:/voices/ref.wav",
  promptText: "Reference text.",
  promptLang: "zh",
  textLang: "zh",
  mediaType: "ogg",
};
const prosody = { voice: "gptsovits:default", rate: "+50%", pitch: "+0Hz", volume: "+0%" };

test("GPT-SoVITS voice ids and configuration checks", () => {
  assert.equal(isGptSovitsVoice("gptsovits:default"), true);
  assert.equal(isGptSovitsVoice("en-US-AvaNeural"), false);
  assert.equal(gptSovitsProblem(config), undefined);
  assert.match(gptSovitsProblem({ ...config, refAudioPath: " " })!, /reference audio/);
  assert.match(gptSovitsProblem({ ...config, promptText: "" })!, /prompt text/);
  assert.match(gptSovitsProblem({ ...config, textLang: "xx" as never })!, /text language/);
});

test("GPT-SoVITS posts the expected request and keeps OGG audio", async () => {
  const bytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]);
  const real = globalThis.fetch;
  let call: { url: string; init: RequestInit } | undefined;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    call = { url: String(url), init: init ?? {} };
    return new Response(bytes, { status: 200, headers: { "content-type": "audio/ogg" } });
  }) as typeof fetch;
  try {
    const audio = await gptSovitsSynthesize("Hello", config, prosody);
    assert.deepEqual([...audio], [...bytes]);
    assert.equal(call!.url, "http://127.0.0.1:9880/tts");
    const body = JSON.parse(String(call!.init.body)) as Record<string, unknown>;
    assert.equal(body.text, "Hello");
    assert.equal(body.text_lang, "zh");
    assert.equal(body.ref_audio_path, "C:/voices/ref.wav");
    assert.equal(body.prompt_text, "Reference text.");
    assert.equal(body.prompt_lang, "zh");
    assert.equal(body.media_type, "ogg");
    assert.equal(body.streaming_mode, false);
    assert.equal(body.speed_factor, 1.5);
  } finally {
    globalThis.fetch = real;
  }
});

test("GPT-SoVITS turns a JSON error into a response error", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: "bad voice", Exception: "ref not found" }), { status: 400, headers: { "content-type": "application/json" } })) as typeof fetch;
  try {
    await assert.rejects(gptSovitsSynthesize("Hello", config, prosody), (error: unknown) => error instanceof GptSovitsError && error.code === "response" && /bad voice/.test(error.message));
  } finally {
    globalThis.fetch = real;
  }
});
