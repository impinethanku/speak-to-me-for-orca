/**
 * Turning pasted chat text into what gets spoken, and lining the spoken words back up with it.
 * Pure functions, shared by the panel and the tests.
 */

import type { Locale } from "./i18n.ts";

/** Sentences longer than this are split at a comma or space, so the first audio arrives quickly. */
const MAX_SENTENCE = 300;

/** The language of the words inserted around a reply, and of the code-block placeholder: a panel language, so its words come from that dictionary. */
export type SpeechLang = Locale;

/** What stands for a fenced code block, in each language. */
const CODE_BLOCK: Record<SpeechLang, string> = {
  en: "(code block)",
  "zh-CN": "（代码块）",
  ko: "(코드 블록)",
  ja: "（コードブロック）",
  es: "(bloque de código)",
  fr: "(bloc de code)",
  de: "(Codeblock)",
};

/**
 * Chat replies are Markdown. Reading out `**`, `#` and fenced code is noise, so the syntax goes and
 * the words stay. Code blocks are replaced by a short note rather than read symbol by symbol.
 */
export function stripMarkdown(markdown: string, lang: SpeechLang = "en"): string {
  return markdown
    .replace(/\r\n?/g, "\n")
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?(^\1[ \t]*$|(?![\s\S]))/gm, `${CODE_BLOCK[lang] ?? CODE_BLOCK.en}\n`)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // images: keep the alt text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // links: keep the label
    .replace(/<\/?[a-z][^>\n]*>/gi, "") // inline HTML tags
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]*([-*+]|\d+[.)])[ \t]+/gm, "")
    .replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, "")
    .replace(/^\|?[ \t]*:?-{3,}.*\n?/gm, "") // table separator rows
    .replace(/^[ \t]*\|[ \t]*|[ \t]*\|[ \t]*$/gm, "") // the bars at a table row's ends
    .replace(/[ \t]*\|[ \t]*/g, ", ") // table cells
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(^|[^\w*])[*_](?=\S)([^*_\n]*?\S)[*_](?!\w)/g, "$1$2")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type Sentence = { text: string; from: number; to: number };

/**
 * The language of the words inserted around a reply. A voice of one language (ko-, ja-, es-, fr-, de-, not
 * Multilingual) says them in its own. Otherwise Chinese text is read with Chinese insertions even when the voice is the
 * multilingual default; a multilingual voice reads text written in Japanese (not text that only quotes some kana) and
 * plainly Korean text with theirs too. Spanish,
 * French and German text is not told apart from English by its letters, so it gets English unless the voice is of that
 * language. A voice that reads English only never gets Korean or Japanese words it cannot say.
 */
export const speechLangOf = (voice: string, text = ""): SpeechLang => {
  const own = OWN_LANGUAGE.exec(voice)?.[1].toLowerCase() as SpeechLang | undefined;
  const multilingual = /Multilingual/.test(voice);
  if (own && !multilingual) return own;
  // Code and link destinations are not prose: their letters must not choose the insertion language.
  // A destination ends at a "]" too, so a run of unclosed "](" is gone through once, not once for each.
  const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`]*`/g, " ").replace(/\]\([^)\]]*\)/g, "]");
  const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(prose);
  if (kana && !multilingual) return "en";
  // The words that hold a sentence together say its language, whatever names it quotes: "Renamed 设置 to
  // 打开文件夹." is English, "改了 package.json 和 README.md。" is Chinese. A Korean word carries its own
  // endings, so it counts against Chinese too.
  const words = prose.match(/[^\s\p{Script=Han}，。、：；！？（）]+/gu) ?? [];
  // A file name, path, number or identifier ("package.json", "v1.5.1") is no word here.
  const names = words.map((w) => LATIN_WORD.exec(w)?.[1]).filter((w) => w !== undefined);
  const latin = names.map((w) => w.toLowerCase());
  const korean = words.filter((w) => /\p{Script=Hangul}/u.test(w)).length;
  const chinese = (prose.match(ZH_GLUE) ?? []).length;
  const other = latin.filter((w) => EN_GLUE.has(w)).length + korean;
  const zhOnly = (prose.match(ZH_ONLY) ?? []).length;
  // A quoted name has a run of hiragana or two ("フォルダを開く"), among English, Korean or Chinese words, so it takes
  // twice as many runs as those words for the particles and endings of a Japanese sentence; "を" right after a Latin
  // word ("build をして") is such a sentence by itself. With no hiragana and none of those words, it is Japanese when it
  // has no more Latin words than runs of katakana ("ビルド完了"), starts in katakana ("ビルド完了：all tests passed"),
  // or its Latin words are all capitalized names ("Claude Code セットアップ完了").
  if (kana) {
    const hiragana = (prose.match(/\p{Script=Hiragana}+/gu) ?? []).length;
    if (hiragana > 2 * (other + zhOnly) || /\p{Script=Latin}\s*を/u.test(prose)) return "ja";
    if (!hiragana && !other && !zhOnly && !/[我把]/.test(prose)) {
      const katakana = (prose.match(/[\p{Script=Katakana}ー]+/gu) ?? []).length;
      if (katakana >= latin.length || /^\s*\p{Script=Katakana}/u.test(prose) || names.every((w) => /^\p{Lu}/u.test(w))) return "ja";
    }
  }
  // Neither, as in "版本 v1.5.1 发布": Han characters against plain Latin words.
  const han = (prose.match(/\p{Script=Han}/gu) ?? []).length;
  // Hangul counts too, so a Korean answer with a few Han characters is not read as Chinese.
  const hangul = (prose.match(/\p{Script=Hangul}/gu) ?? []).length;
  // Beside kana, the marks and characters Japanese writes too (了, 的, "、。") do not say Chinese by themselves.
  if ((!kana || zhOnly || /[我把]/.test(prose)) && (chinese !== other ? chinese > other : han > latin.length + hangul)) return "zh-CN";
  if (/^zh/i.test(voice)) return "zh-CN";
  // Korean words outnumber the Latin words and the runs of Han characters it quotes ("README.md 파일의 大韓民國 표기를 고쳤습니다.").
  if (multilingual && korean > latin.length + (prose.match(/\p{Script=Han}+/gu) ?? []).length) return "ko";
  return "en";
};

/** A voice whose name starts with one of these languages reads it; one that also says Multilingual reads others too. */
const OWN_LANGUAGE = /^(ko|ja|es|fr|de)-/i;
/** Chinese particles, pronouns and punctuation that a quoted name or label seldom has. */
const ZH_GLUE = /[的了是在和把被吗呢吧这那我你也都就已，。、：；！？]/gu;
/** Characters of Chinese sentences that Japanese does not write, and 了 outside the Japanese words that have it (完了, 了解). */
const ZH_ONLY = /[这那吗呢吧们么个为钮单选项经开设说过时进对还没让给请发从应页啊哦嘛你问题显复见现较关闭动实两长门间类]|(?<![完終修満校読魅投])了(?![解承])/gu;
/** A word of Latin letters, with the punctuation around it ("it:", "README."). No two classes overlap, so it takes time in proportion to its length. */
const LATIN_WORD = /^[^\p{L}\p{N}'’-]*(\p{Script=Latin}[\p{Script=Latin}'’-]*)[^\p{L}\p{N}'’-]*$/u;
/** English words that a quoted Chinese name never is. */
const EN_GLUE = new Set(["the", "a", "an", "to", "of", "in", "on", "at", "by", "for", "with", "from", "and", "or", "but", "is", "are", "was", "were", "be", "been", "it", "its", "this", "that", "i", "you", "we", "they", "not", "now", "so", "as", "has", "have", "had", "will", "can", "do", "does", "did"]);

const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** Splits `text` into speakable pieces, each with its character span in `text`. */
export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  const push = (from: number, to: number) => {
    // Trim the span itself so highlights cover only visible characters.
    while (from < to && /\s/.test(text[from])) from++;
    while (to > from && /\s/.test(text[to - 1])) to--;
    if (/[\p{L}\p{N}]/u.test(text.slice(from, to))) out.push({ text: text.slice(from, to), from, to });
  };
  // Line breaks end a sentence too: list items and headings often have no full stop.
  for (const line of text.matchAll(/[^\n]+/g)) {
    for (const { segment, index } of segmenter.segment(line[0])) {
      let from = line.index + index;
      const end = from + segment.length;
      while (end - from > MAX_SENTENCE) {
        const window = text.slice(from, from + MAX_SENTENCE);
        const cut = Math.max(...[", ", "; ", ": ", "，", "；", "："].map((mark) => window.lastIndexOf(mark)));
        let at = cut > MAX_SENTENCE / 3 ? cut + 1 : window.lastIndexOf(" ") > 0 ? window.lastIndexOf(" ") : MAX_SENTENCE;
        if (/^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(from + at - 1, from + at + 1))) at--; // never split a surrogate pair
        push(from, from + at);
        from += at;
      }
      push(from, end);
    }
  }
  return out;
}

/** Edge reports time in 100-nanosecond units. */
const HNS_PER_SECOND = 1e7;
/** A boundary found further ahead than this is a false match, not the next word. */
const MAX_SKIP = 60;

export type Boundary = { offset: number; duration: number; text: string };
export type Word = {
  /** Seconds from the start of the clip. */
  start: number;
  end: number;
  /** Character span in the sentence, or -1/-1 when the spoken word could not be located. */
  from: number;
  to: number;
};

/** Lowercase that keeps the length: a character whose lowercase is longer ("İ") stays as it is. */
const lower = (text: string) =>
  text.replace(/[\s\S]/gu, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c));

/**
 * Lines the service's word boundaries up with character offsets in the text that was sent.
 * Boundaries carry the word but not where it came from, so each one is searched for forward
 * from the end of the previous match.
 */
export function align(text: string, boundaries: Boundary[]): Word[] {
  const haystack = lower(text);
  let cursor = 0;
  return boundaries.map((b) => {
    const start = b.offset / HNS_PER_SECOND;
    const end = (b.offset + b.duration) / HNS_PER_SECOND;
    const needle = lower(b.text);
    const at = haystack.indexOf(needle, cursor);
    if (at < 0 || at - cursor > MAX_SKIP) return { start, end, from: -1, to: -1 };
    cursor = at + needle.length;
    return { start, end, from: at, to: cursor };
  });
}

/** Index of the word being spoken at `time`, or -1 before the first one. */
export function wordAt(words: Word[], time: number): number {
  let i = -1;
  while (i + 1 < words.length && words[i + 1].start <= time) i++;
  return i;
}

/** 10 -> "+10%", the form the service takes prosody in. */
export const signed = (n: number, unit: string) => `${n >= 0 ? "+" : ""}${Math.round(n)}${unit}`;

/** "en-US-EmmaMultilingualNeural" -> "Emma Multilingual". */
export const voiceName = (shortName: string, locale: string) =>
  shortName.slice(locale.length + 1).replace(/Neural$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
