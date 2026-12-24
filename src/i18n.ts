/** The plugin's own UI strings. Orca's language packs translate Orca, not this panel. */
import { de } from "./locales/de.ts";
import { en, type MessageKey } from "./locales/en.ts";
import { es } from "./locales/es.ts";
import { fr } from "./locales/fr.ts";
import { ja } from "./locales/ja.ts";
import { ko } from "./locales/ko.ts";
import { zhCN } from "./locales/zh-CN.ts";

export type { MessageKey };
export type Params = Record<string, string | number>;

/** Each language the panel speaks, and its words. */
const dictionaries = { en, "zh-CN": zhCN, ko, ja, es, fr, de } satisfies Record<string, Record<MessageKey, string>>;
export type Locale = keyof typeof dictionaries;

/**
 * `zh`, `zh-CN`, `zh-Hans-CN` and `zh-SG` are Simplified Chinese; Traditional Chinese falls back to English for now.
 * Any other tag goes by its language, whatever region follows it (`ko-KR`, `es-419`, `fr-CA`); a language with no
 * dictionary is English.
 */
export const localeOf = (tag?: string | null): Locale => {
  const value = (tag ?? "").toLowerCase();
  if (/^zh(?:-(?:hans|cn|sg)(?:-.*)?)?$/.test(value)) return "zh-CN";
  const language = /^([a-z]+)(?:-|$)/.exec(value)?.[1] ?? "";
  return language !== "zh" && Object.hasOwn(dictionaries, language) ? (language as Locale) : "en";
};

export const translate = (locale: Locale, key: MessageKey, params?: Params): string => {
  const text = (dictionaries[locale] ?? en)[key] ?? en[key];
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : all));
};

/** What stands between a name and its value, and between the entries of a list, as the dictionaries write them. */
export const separators = (locale: Locale) =>
  locale === "zh-CN" || locale === "ja" ? { colon: "：", semicolon: "；" } : locale === "fr" ? { colon: "\u00a0: ", semicolon: "\u00a0; " } : { colon: ": ", semicolon: "; " };

/** The marks that end a value's own sentence or lead on to more: they give way to what the sentence around it puts there. */
const GIVES_WAY = /[\s.．。｡:：;；,，、､]/;
/** One or two dots that stand alone or end a path, as in `cd ..` and `rm -rf .`: they say what to act on, not where a sentence ends. */
const DOT_NAME = /(?:^|[\s/\\])\.{1,2}$/;
/** What opens the brackets that each of these ends. */
const PAIRS: Record<string, string> = { ")": "(", "]": "[", "}": "{", "）": "（", "」": "「", "』": "『", "】": "【", "`": "`" };
/**
 * Where `value` has a mark that closes Markdown emphasis: one with an opening mark of its kind before it. The "*" of
 * `*.*` or `v1.*` closes nothing, and neither does one whose opening mark stands in brackets or backticks that ended
 * before it, as in `f(*args).*`, or in another title: `starts` is where the titles of a list after its first begin.
 * In one pass, as a title can be long.
 */
function closing(value: string, starts: number[]): Set<number> {
  const closes = new Set<number>();
  // Where the marks of each kind, and the brackets, that are still open stand.
  const open = new Map<string, number[]>();
  const brackets = new Map<string, number[]>();
  const push = (to: Map<string, number[]>, kind: string, index: number) => void (to.get(kind)?.push(index) ?? to.set(kind, [index]));
  let title = 0;
  for (const { 0: run, index } of value.matchAll(/([*_~])\1*|[()[\]{}（）「」『』【】`]/g)) {
    for (; title < starts.length && starts[title]! <= index; title++) {
      open.clear();
      brackets.clear();
    }
    const mark = run[0]!;
    if (!/[*_~]/.test(mark)) {
      const from = brackets.get(PAIRS[mark] ?? "")?.pop();
      if (from === undefined) push(brackets, mark, index);
      else for (const marks of open.values()) while (marks.length && marks.at(-1)! > from) marks.pop();
      continue;
    }
    // Three are one and two at once, as in `**Fix *this***`; four or more pair with as many.
    const kinds = run.length === 3 ? [mark, mark + mark] : [run];
    const before = value[index - 1] ?? " ";
    const next = value[index + run.length] ?? " ";
    const ends = !/\s/.test(before) && (!/[\p{P}\p{S}]/u.test(before) || /[\s\p{P}\p{S}]/u.test(next)) && !(mark === "_" && /[\p{L}\p{N}]/u.test(next));
    if (ends && kinds.every((kind) => open.get(kind)?.length)) {
      for (const kind of kinds) open.get(kind)!.pop();
      for (let i = 0; i < run.length; i++) closes.add(index + i);
      continue;
    }
    // One right before a "/" or a single "." starts a file pattern: `*.log`, `~/.config`.
    const pattern = run.length === 1 && (next === "/" || (next === "." && value[index + 2] !== "."));
    const begins = !/\s/.test(next) && (!/[\p{P}\p{S}]/u.test(next) || /[\s\p{P}\p{S}]/u.test(before)) && !(mark === "_" && /[\p{L}\p{N}]/u.test(before));
    if (begins && !pattern) for (const kind of kinds) push(open, kind, index);
  }
  return closes;
}

/** `value` without the marks that close its emphasis. `starts` as for closing. */
export function unemphasized(value: string, starts: number[] = []): string {
  const closes = closing(value, starts);
  return value.split("").filter((_, i) => !closes.has(i)).join("");
}

/**
 * `value` without such marks at its end, or as it is when it is nothing else. Emphasis that closes there stays, and gives up
 * the marks inside it the same way. One at a time: a pattern for them all takes minutes on a long run of spaces that ends in a letter.
 * `starts` as for closing.
 */
export function unmarked(value: string, starts: number[] = []): string {
  const closes = closing(value, starts);
  let end = value.length;
  let kept = "";
  for (; end > 0; end--) {
    if (closes.has(end - 1)) kept = value[end - 1] + kept;
    else if (!GIVES_WAY.test(value[end - 1]!)) break;
    // Looked at from the last dot of a run only, and no further back than the answer needs.
    else if (value[end] !== "." && DOT_NAME.test(value.slice(Math.max(0, end - 3), end))) break;
  }
  const said = value.slice(0, end);
  // Where the last title of a list begins, unless a cut left nothing of it: one of nothing but marks keeps them.
  const last = starts.at(-1);
  const at = last !== undefined && value.slice(last).trim() ? last : 0;
  return end > at && !(kept && /^[\s*_~]*$/.test(said.slice(at))) ? said + kept : value;
}

/** Titles in one line, with one mark between two of them. The last one keeps its own. */
export const titleList = (locale: Locale, titles: string[]): string => titles.map((title, i) => (i < titles.length - 1 ? unmarked(title) : title)).join(separators(locale).semicolon);

/** Where each title after the first begins in titleList's line. */
export const titleStarts = (locale: Locale, titles: string[]): number[] => {
  let at = 0;
  return titles.slice(0, -1).map((title) => (at += unmarked(title).length + separators(locale).semicolon.length));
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

/**
 * The voice preview speaks the voice's own language: Chinese for a zh voice, the sentence in `voice.sampleEn` otherwise.
 * Each dictionary has that sentence in its own language, so `sampleFor` takes it from the voice's.
 */
export const sampleKeyFor = (voiceLocale?: string): MessageKey => (/^zh/i.test(voiceLocale ?? "") ? "voice.sampleZh" : "voice.sampleEn");

/**
 * The preview sentence, all in one language, the voice's: Korean for a ko voice, English for a voice in a language
 * with no dictionary or when its locale is not known. A voice with no name to give says "your voice" in the
 * sentence's language, not the panel's.
 */
export const sampleFor = (voiceLocale: string | undefined, name?: string): string => {
  const key = sampleKeyFor(voiceLocale);
  const locale: Locale = key === "voice.sampleZh" ? "zh-CN" : localeOf(voiceLocale);
  return translate(locale, key, { name: name ?? translate(locale, "voice.yourVoice") });
};
