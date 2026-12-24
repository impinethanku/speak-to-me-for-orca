import assert from "node:assert/strict";
import { test } from "node:test";
import { GPTSOVITS_DEFAULTS, GPTSOVITS_VOICE, GptSovitsError, gptSovitsListed, gptSovitsProblem, gptSovitsSampleLocale, gptSovitsSaved, gptSovitsSynthesize, isGptSovitsVoice, type GptSovitsConfig } from "../src/gptsovits.ts";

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

test("an error the server words at length is cut, whichever field it is in", async (t) => {
  const real = globalThis.fetch;
  t.after(() => void (globalThis.fetch = real));
  const long = `bad voice${" ".repeat(80_000)}x`;
  // A list is no text of its own: the answer is told as it came.
  for (const [answer, start] of [[{ message: long }, "bad voice"], [{ Exception: long }, "bad voice"], [{ error: long }, "bad voice"], [{ message: [long] }, '{"message":["bad voice']] as const) {
    globalThis.fetch = (async () => new Response(JSON.stringify(answer), { status: 400 })) as typeof fetch;
    await assert.rejects(gptSovitsSynthesize("Hello", config, prosody), (error: Error) => error.message.startsWith(start) && error.message.length <= 500, start);
  }
});

test("the voice is listed only with settings a request accepts", () => {
  assert.deepEqual(gptSovitsListed(config).map((v) => v.ShortName), [GPTSOVITS_VOICE]);
  // Whatever a request refuses is not offered: an empty prompt text, no reference audio, no settings at all.
  for (const bad of [{ ...config, promptText: " " }, { ...config, refAudioPath: "" }, { ...config, url: "127.0.0.1:9880" }, undefined]) {
    assert.ok(gptSovitsProblem(bad));
    assert.deepEqual(gptSovitsListed(bad), []);
  }
  // Fresh settings are not listed until the reference voice is filled in; then they are.
  assert.deepEqual(gptSovitsListed(GPTSOVITS_DEFAULTS), []);
  assert.equal(gptSovitsListed({ ...GPTSOVITS_DEFAULTS, refAudioPath: "ref.wav", promptText: "Ref." }).length, 1);
});

test("saved settings with a field missing or not a text are not listed, and do not fail", () => {
  for (const field of ["url", "refAudioPath", "promptText"] as const)
    for (const value of [undefined, null, 5]) {
      const saved = { ...config, [field]: value } as never;
      assert.deepEqual(gptSovitsListed(saved), [], `${field} ${value}`);
    }
  assert.deepEqual(gptSovitsListed({} as never), []);
});

test("what the saved GPT-SoVITS settings lack is filled in, so no box says \"undefined\" and the preview's language is known", () => {
  for (const saved of [undefined, null, {}, "x"]) assert.deepEqual(gptSovitsSaved(saved), GPTSOVITS_DEFAULTS, String(saved));
  assert.deepEqual(gptSovitsSaved({ ...config, refAudioPath: "", old: 1 }), { ...config, refAudioPath: "" }, "what the person saved stays, an emptied box too");
  for (const field of Object.keys(config) as (keyof GptSovitsConfig)[])
    for (const value of [undefined, null, 5]) assert.deepEqual(gptSovitsSaved({ ...config, [field]: value }), { ...config, [field]: field === "url" ? "" : GPTSOVITS_DEFAULTS[field] }, `${field} ${value}`);
  for (const field of ["promptLang", "textLang", "mediaType"] as const) assert.deepEqual(gptSovitsSaved({ ...config, [field]: " " }), { ...config, [field]: GPTSOVITS_DEFAULTS[field] }, `${field} of spaces only`);
  // The same settings used as they are, without the panel's filling in.
  for (const value of [undefined, null, 5, ""] as never[]) {
    assert.equal(gptSovitsSampleLocale({ ...config, textLang: value, promptLang: "ko" }), "ko", String(value));
    assert.equal(gptSovitsSampleLocale({ ...config, textLang: "auto", promptLang: value }), undefined, String(value));
  }
});

test("settings saved with a recording but no address are not sent to the address the panel suggests", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    asked.push(String(url));
    return new Response(new Uint8Array([0x4f, 0x67, 0x67, 0x53]), { status: 200 });
  }) as typeof fetch;
  try {
    for (const url of [undefined, null, 9880]) {
      const saved = gptSovitsSaved({ ...config, url });
      await assert.rejects(gptSovitsSynthesize("Hello", saved, prosody), (error: unknown) => error instanceof GptSovitsError && error.code === "config", String(url));
      assert.deepEqual(gptSovitsListed(saved), [], String(url));
    }
    // Either of the two is enough: a recording or its words.
    for (const filled of [{ refAudioPath: "ref.wav" }, { promptText: "Ref." }]) assert.equal(gptSovitsSaved(filled).url, "", JSON.stringify(filled));
    assert.deepEqual(asked, []);
  } finally {
    globalThis.fetch = real;
  }
});

test("settings that cannot be sent are told apart from an error the server gave", async () => {
  await assert.rejects(gptSovitsSynthesize("Hello", { ...config, refAudioPath: "" }, prosody), (error: unknown) => error instanceof GptSovitsError && error.code === "config");
});

test("the preview is in the text language, or the reference audio's when that is automatic", () => {
  const locale = (textLang: GptSovitsConfig["textLang"], promptLang: GptSovitsConfig["promptLang"]) => gptSovitsSampleLocale({ ...config, textLang, promptLang });
  assert.equal(locale("ko", "zh"), "ko");
  assert.equal(locale("all_ja", "zh"), "ja");
  assert.equal(locale("auto", "en"), "en");
  assert.equal(locale("auto_yue", "en"), "zh-HK");
  assert.equal(locale("auto", "auto"), undefined);
});

test("replies are sent in any language unless the person chose one", async () => {
  assert.equal(GPTSOVITS_DEFAULTS.textLang, "auto");
  const real = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push((JSON.parse(String(init!.body)) as { text_lang: string }).text_lang);
    return new Response(new Uint8Array([0x4f, 0x67, 0x67, 0x53]), { status: 200 });
  }) as typeof fetch;
  try {
    const fresh = { ...GPTSOVITS_DEFAULTS, refAudioPath: "ref.wav", promptText: "Ref." };
    await gptSovitsSynthesize("안녕하세요", fresh, prosody);
    await gptSovitsSynthesize("你好", { ...fresh, textLang: "zh" }, prosody); // a saved choice is sent as it is
    assert.deepEqual(sent, ["auto", "zh"]);
  } finally {
    globalThis.fetch = real;
  }
});

test("spaces around the server URL do not break the request", async () => {
  const real = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    urls.push(String(new Request(url, { method: "POST" }).url)); // throws on a URL fetch itself would refuse
    return new Response(new Uint8Array([0x4f, 0x67, 0x67, 0x53]), { status: 200 });
  }) as typeof fetch;
  try {
    for (const url of ["http://127.0.0.1:9880 ", " http://127.0.0.1:9880/ "]) {
      assert.equal(gptSovitsProblem({ ...config, url }), undefined);
      await gptSovitsSynthesize("Hello", { ...config, url }, prosody);
    }
    assert.deepEqual(urls, ["http://127.0.0.1:9880/tts", "http://127.0.0.1:9880/tts"]);
  } finally {
    globalThis.fetch = real;
  }
});
