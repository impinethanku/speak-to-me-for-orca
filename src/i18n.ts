/** The plugin's own UI strings. Orca's language packs translate Orca, not this panel. */
import { en, type MessageKey } from "./locales/en.ts";
import { zhCN } from "./locales/zh-CN.ts";

export type { MessageKey };
export type Locale = "en" | "zh-CN";
export type Params = Record<string, string | number>;

/** `zh`, `zh-CN`, `zh-Hans-CN` and `zh-SG` are Simplified Chinese; Traditional Chinese falls back to English for now. */
export const localeOf = (tag?: string | null): Locale => {
  const value = (tag ?? "").toLowerCase();
  return /^zh(?:-(?:hans|cn|sg)(?:-.*)?)?$/.test(value) ? "zh-CN" : "en";
};

export const translate = (locale: Locale, key: MessageKey, params?: Params): string => {
  const text = (locale === "zh-CN" ? zhCN : en)[key] ?? en[key];
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : all));
};

/**
 * An error a person sees, in the status bar or the panel. Its message is the English text, as the log
 * has it; `errorIn` gives it in the panel's language.
 */
export class ShownError extends Error {
  key: MessageKey;
  params?: Params;
  constructor(key: MessageKey, params?: Params) {
    super(translate("en", key, params));
    this.key = key;
    this.params = params;
  }
}

/** An error's text in `locale`: a ShownError translated, any other (a program's or a server's own words) as it is. */
export const errorIn = (locale: Locale, error: unknown): string =>
  error instanceof ShownError ? translate(locale, error.key, error.params) : error instanceof Error ? error.message : String(error);

/** A voice's gender as the panel shows it: Female and Male in the panel's language, any other value (none, Windows' Neutral) as it is. */
export const genderName = (locale: Locale, gender: string): string =>
  gender === "Female" ? translate(locale, "voice.female") : gender === "Male" ? translate(locale, "voice.male") : gender;

/** The voice preview speaks the voice's own language: Chinese for a zh voice, English otherwise or when its locale is not known. */
export const sampleKeyFor = (voiceLocale?: string): MessageKey => (/^zh/i.test(voiceLocale ?? "") ? "voice.sampleZh" : "voice.sampleEn");

/** The preview sentence, all in one language: a voice with no name to give says "your voice" in the sentence's language, not the panel's. */
export const sampleFor = (voiceLocale: string | undefined, name?: string): string => {
  const key = sampleKeyFor(voiceLocale);
  const locale: Locale = key === "voice.sampleZh" ? "zh-CN" : "en";
  return translate(locale, key, { name: name ?? translate(locale, "voice.yourVoice") });
};
