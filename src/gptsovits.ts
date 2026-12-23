/** GPT-SoVITS `api_v2.py` client: one configured server, one reference voice, non-streaming audio. */
import type { Prosody } from "./tts.ts";

export const GPTSOVITS_VOICE = "gptsovits:default";
export const isGptSovitsVoice = (voice: string) => voice.startsWith("gptsovits:");

export type GptSovitsMediaType = "ogg" | "wav" | "aac";
export type GptSovitsLang =
  | "auto"
  | "auto_yue"
  | "en"
  | "zh"
  | "ja"
  | "yue"
  | "ko"
  | "all_zh"
  | "all_ja"
  | "all_yue"
  | "all_ko";

export type GptSovitsConfig = {
  url: string;
  /** A path on the GPT-SoVITS server, not on the computer running Orca. */
  refAudioPath: string;
  promptText: string;
  promptLang: GptSovitsLang;
  textLang: GptSovitsLang;
  mediaType: GptSovitsMediaType;
};

/** The settings before the person changes any. The text language is `auto`: replies come in any language. */
export const GPTSOVITS_DEFAULTS: GptSovitsConfig = { url: "http://127.0.0.1:9880", refAudioPath: "", promptText: "", promptLang: "zh", textLang: "auto", mediaType: "ogg" };

const LANGS = new Set<GptSovitsLang>(["auto", "auto_yue", "en", "zh", "ja", "yue", "ko", "all_zh", "all_ja", "all_yue", "all_ko"]);

export class GptSovitsError extends Error {
  /** `config`: refused here, before anything was sent. */
  readonly code: "config" | "connection" | "response" | "audio" | "timeout";
  constructor(code: GptSovitsError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** Returns the first problem with the configuration, or undefined when it can be sent. */
export function gptSovitsProblem(config: GptSovitsConfig | undefined): string | undefined {
  if (!config) return "not configured";
  let url: URL;
  try {
    url = new URL(config.url);
  } catch {
    return "invalid URL";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "only http and https URLs are supported";
  if (!config.refAudioPath.trim()) return "reference audio path is required";
  if (!config.promptText.trim()) return "prompt text is required";
  if (!LANGS.has(config.promptLang)) return `unsupported prompt language: ${config.promptLang}`;
  if (!LANGS.has(config.textLang)) return `unsupported text language: ${config.textLang}`;
  if (!["ogg", "wav", "aac"].includes(config.mediaType)) return `unsupported media type: ${config.mediaType}`;
  return undefined;
}

/** The voice as the list shows it, only when its settings can be sent: the panel and the worker list by the same rule the request checks. */
export const gptSovitsListed = (config: GptSovitsConfig | undefined) => (gptSovitsProblem(config) ? [] : [{ ShortName: GPTSOVITS_VOICE, Locale: "zh", Gender: "" }]);

/** The language of the voice's preview: the text language, or the reference recording's when that is automatic. Undefined when both are. */
export function gptSovitsSampleLocale({ textLang, promptLang }: GptSovitsConfig): string | undefined {
  const lang = [textLang, promptLang].find((l) => l !== "auto")?.replace(/^(?:all|auto)_/, "");
  return lang === "yue" ? "zh-HK" : lang;
}

const speedOf = (rate: string) => Math.max(0.5, Math.min(2, 1 + (Number.parseFloat(rate) || 0) / 100));

const audioBytes = (bytes: Uint8Array, media: GptSovitsMediaType): boolean => {
  const head = Buffer.from(bytes.slice(0, 12));
  if (media === "ogg") return head.subarray(0, 4).toString("ascii") === "OggS";
  if (media === "wav") return head.subarray(0, 4).toString("ascii") === "RIFF" && head.subarray(8, 12).toString("ascii") === "WAVE";
  return head[0] === 0xff && (head[1]! & 0xf6) === 0xf0;
};

const errorText = async (response: Response, bytes: Uint8Array): Promise<string> => {
  const text = new TextDecoder().decode(bytes);
  try {
    const data = JSON.parse(text) as { message?: string; Exception?: string; error?: string };
    return data.message || data.Exception || data.error || text.slice(0, 500);
  } catch {
    return text.slice(0, 500);
  }
};

/** One clip from GPT-SoVITS. The service has no word timings, so the caller returns no boundaries. */
export async function gptSovitsSynthesize(text: string, config: GptSovitsConfig, prosody: Prosody, signal?: AbortSignal): Promise<Buffer> {
  const problem = gptSovitsProblem(config);
  if (problem) throw new GptSovitsError("config", problem);
  const body = {
    text,
    text_lang: config.textLang,
    ref_audio_path: config.refAudioPath.trim(),
    prompt_text: config.promptText.trim(),
    prompt_lang: config.promptLang,
    media_type: config.mediaType,
    streaming_mode: false,
    text_split_method: "cut5",
    batch_size: 1,
    speed_factor: speedOf(prosody.rate),
    seed: -1,
  };
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) controller.abort(signal.reason);
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 110_000);
  let response!: Response;
  let bytes!: Uint8Array;
  try {
    response = await fetch(`${config.url.trim().replace(/\/+$/, "")}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (timedOut) throw new GptSovitsError("timeout", "GPT-SoVITS did not answer in time");
    if (signal?.aborted) throw error;
    throw new GptSovitsError("connection", (error as Error).message);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
  if (!response.ok) throw new GptSovitsError("response", await errorText(response, bytes));
  if (!audioBytes(bytes, config.mediaType)) {
    if (response.headers.get("content-type")?.includes("application/json")) throw new GptSovitsError("response", await errorText(response, bytes));
    throw new GptSovitsError("audio", `GPT-SoVITS did not return ${config.mediaType} audio`);
  }
  return Buffer.from(bytes);
}
