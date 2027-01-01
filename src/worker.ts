/**
 * The plugin's worker: finds agent replies and turns text into speech. The panel has no network
 * and no file access, so it asks for both with `plugin.request`.
 *
 *   conversations  -> chats and terminal sessions that have replies, newest first
 *   replies        -> the replies of one conversation
 *   pulse          -> a cheap fingerprint of one conversation, so the panel notices new replies
 *   speak, voices  -> Edge neural speech (src/tts.ts)
 */

import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Activate } from "orca/worker";
import { close, listVoices, synthesize, type Prosody, type Voice } from "./tts.ts";
import * as chat from "./sources/chat.ts";
import { openChat } from "./openchat.ts";
import * as terminal from "./sources/transcripts.ts";
import * as remote from "./sources/remote.ts";
import { isSilent, type Conversation, type Reply } from "./replies.ts";
import { engine } from "./sqlite.ts";
import { focus } from "./sources/focus.ts";
import * as bg from "./background.ts";
import { botFolder, bots } from "./bots.ts";
import { FILE as KEYS_FILE, setShortcut, shortcuts } from "./shortcuts.ts";
import { label } from "./keys.ts";
import { errorIn, separators, ShownError, titleList, titleStarts, translate, unemphasized, unmarked, type Locale, type MessageKey, type Params } from "./i18n.ts";
import { fit, TEXT_MAX, TIP_MAX } from "./fit.ts";
import { stopAnywhere, watchAnywhere } from "./globalkeys.ts";
import { keepChecking, updates } from "./update.ts";
import { offlineSynthesize, offlineVoices } from "./engines.ts";
import { isApiVoice, isOfflineVoice, OFFLINE_ENGINES } from "./voices.ts";
import { serverSynthesize, serverVoice } from "./servervoice.ts";
import { GptSovitsError, gptSovitsListed, gptSovitsSynthesize, isGptSovitsVoice, type GptSovitsConfig } from "./gptsovits.ts";

// ---------- speech ----------

/** Tries per clip. The wait before each retry doubles, so a throttling service is not pushed harder. */
const ATTEMPTS = 4;
const RETRY_DELAY_MS = 500;
/** Matches the panel's longest piece with room to spare; anything bigger is not from our panel. */
const MAX_TEXT = 2000;
/** No retry starts after this long, so a request settles before the panel's 60 s timeout. */
const RETRY_BUDGET_MS = 20_000;

type SpeakInput = Prosody & { text: string; lang?: string; gptsovits?: GptSovitsConfig };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The service queues clients that send bursts, delaying every answer by seconds. Requests
 * therefore go out one at a time, whatever the panel asks for. Offline voices share this line.
 * Server voices stay out of it: one request can take up to a minute while the server warms its
 * model, and in the line that would hold Edge, offline voices and later server requests until the
 * panel gave up on them.
 */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(job: () => Promise<T>): Promise<T> => {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
};
/** GPT-SoVITS is slow and has its own server lock; it must not hold up Edge requests. */
let gptQueue: Promise<unknown> = Promise.resolve();
const gptSerial = <T>(job: () => Promise<T>): Promise<T> => {
  const next = gptQueue.then(job, job);
  gptQueue = next.catch(() => {});
  return next;
};

/** What the person is told when GPT-SoVITS could not read, by the error's code. A `value` is told by its field instead (`gptError`). */
const GPT_ERRORS: Record<Exclude<GptSovitsError["code"], "value">, MessageKey> = {
  config: "errors.gptNotConfigured",
  url: "errors.gptUrl",
  address: "errors.gptUrlInvalid",
  connection: "errors.gptConnection",
  response: "errors.gptResponse",
  audio: "errors.gptAudio",
  timeout: "errors.gptTimeout",
};

/**
 * A GPT-SoVITS error in `locale`. A language or format refused here never reached the server, so it is not told as an
 * error of the server's: it is said to be one that cannot be used, by the name its field has in the panel. With
 * nothing chosen there, it says to choose.
 */
function gptError(locale: Locale, { code, message, refused }: GptSovitsError): string {
  if (code !== "value") return translate(locale, GPT_ERRORS[code], { error: message });
  const field = refused ? translate(locale, refused.field) : message;
  return refused?.value ? translate(locale, "voice.voiceUnavailable", { voice: `${field}${separators(locale).colon}${refused.value}` }) : translate(locale, "errors.gptChoose", { field });
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: "invalid_params" });
}

let lastPrefs: bg.Prefs | undefined;

export async function speak(input: unknown, signal?: AbortSignal) {
  const { text, voice, rate, pitch, volume, lang, server, gptsovits } = (input ?? {}) as Partial<SpeakInput>;
  if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) throw invalid("text must be 1-2000 characters");
  if (![voice, rate, pitch, volume].every((v) => typeof v === "string")) throw invalid("voice, rate, pitch and volume are strings");
  if (lang !== undefined && typeof lang !== "string") throw invalid("lang is a string");
  const prosody = { voice, rate, pitch, volume, lang, server } as Prosody;
  if (isGptSovitsVoice(prosody.voice)) {
    const config = gptsovits ?? bg.currentPrefs()?.gptsovits;
    if (!config) throw invalid(translate(bg.currentLocale(), "errors.gptNotConfigured"));
    return gptSerial(async () => {
      try {
        const audio = (await gptSovitsSynthesize(text, config, prosody, signal)).toString("base64");
        return { audio, boundaries: [], format: config.mediaType };
      } catch (error) {
        if (error instanceof GptSovitsError) throw new Error(gptError(bg.currentLocale(), error));
        throw error;
      }
    });
  }
  if (isApiVoice(prosody.voice)) {
    // Not in the line: each server request runs as soon as it comes, with its own timeout.
    const clip = await serverSynthesize(text, prosody, signal);
    return { audio: Buffer.from(clip.audio).toString("base64"), boundaries: clip.boundaries, format: clip.format };
  }
  if (isOfflineVoice(prosody.voice)) {
    // Offline voice: a WAV the panel decodes like Edge's MP3, without word timings.
    return serial(async () => {
      const clip = await offlineSynthesize(text, prosody, signal);
      return { audio: Buffer.from(clip.audio).toString("base64"), boundaries: clip.boundaries, format: clip.format };
    });

  }
  return serial(async () => {
    const started = Date.now();
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) throw Object.assign(new Error("cancelled"), { code: "cancelled" });
      try {
        const { audio, boundaries } = await synthesize(text, prosody);
        return { audio: Buffer.from(audio).toString("base64"), boundaries, format: "mp3" };
      } catch (error) {
        if (attempt >= ATTEMPTS || Date.now() - started > RETRY_BUDGET_MS || /Not a (voice|prosody)/.test(String(error))) throw error;
        await sleep(RETRY_DELAY_MS * 2 ** (attempt - 1));
      }
    }
  });
}

/**
 * Speech for the reader in the background, outside the line above. Stopping or skipping aborts
 * `signal`, which ends a server request or an offline engine with it. Edge's socket takes no signal.
 */
export const synth = (text: string, prosody: Prosody, signal?: AbortSignal) =>
  isApiVoice(prosody.voice)
    ? serverSynthesize(text, prosody as Prosody, signal)
    : isOfflineVoice(prosody.voice)
      ? offlineSynthesize(text, prosody as Prosody, signal)
      : synthesize(text, prosody as Prosody);

/**
 * Edge voices, then every offline engine this machine has ("win:", "say:", "pocket:", "sherpa:"), then the
 * server voice. Without a connection the offline ones still load. `failed` names the lists that did not
 * come this time ("edge", or an engine such as "win"), so the panel can tell a list that came only in
 * part from a whole one.
 */
export async function voices(): Promise<{ voices: Voice[]; failed: string[] }> {
  const [edge, offline] = await Promise.allSettled([listVoices(), offlineVoices()]);
  const installed = offline.status === "fulfilled" ? offline.value.voices : [];
  const failed = [...(edge.status === "rejected" ? ["edge"] : []), ...(offline.status === "fulfilled" ? offline.value.failed : OFFLINE_ENGINES)];
  const server = serverVoice(lastPrefs?.apiTts);
  const gpt = gptSovitsListed(lastPrefs?.gptsovits);
  if (edge.status === "fulfilled") return { voices: [...edge.value, ...installed, ...gpt, ...server], failed };
  if (installed.length || server.length || gpt.length) return { voices: [...installed, ...gpt, ...server], failed };
  throw edge.reason;
}

// ---------- replies ----------

type Known = chat.ChatConversation | terminal.TranscriptConversation | remote.RemoteConversation;
/** The last listing, so `replies` and `pulse` know where a conversation lives without listing again. */
const known = new Map<string, Known>();
let listedAt = 0;
let listing: Promise<{ conversations: Conversation[]; problems: string[] }> | undefined;
/** Listing walks the transcript folders; the panel's pulse asks often, so answers are reused briefly. */
const LIST_TTL_MS = 8_000;

/**
 * Chats on the paired Orca servers in the settings. A slow or offline server must not hold up local
 * replies: the listing and the reads answer with what is known, and the CLI runs beside the reading.
 */
const remotes = remote.remoteChats(() => bg.currentPrefs()?.remoteEnvironments ?? []);
function remoteList(): { conversations: remote.RemoteConversation[]; problems: string[] } {
  const { conversations, problems } = remotes.list();
  return { conversations, problems: problems.map((problem) => translate(bg.currentLocale(), "errors.remoteUnreadable", problem)) };
}

const remoteConversation = (id: string) => remotes.list().conversations.find((c) => c.id === id);

export const publicShape = ({ id, source, agent, title, place, path, updatedAt, askedAt, background }: Known & { background?: boolean }): Conversation => ({
  id,
  source,
  agent,
  title,
  place,
  path,
  updatedAt,
  askedAt,
  ...(background ? { background } : {}),
});

async function list(force = false) {
  if (!force && listing && Date.now() - listedAt < LIST_TTL_MS) return listing;
  listedAt = Date.now();
  listing = (async () => {
    const problems: string[] = [];
    let chats: chat.ChatConversation[] = [];
    if (chat.available()) {
      try {
        chats = await chat.conversations();
      } catch (error) {
        problems.push(translate(bg.currentLocale(), "errors.chatsUnreadable", { message: (error as Error).message }));
      }
    }
    const nativeIds = new Set(chats.flatMap((c) => c.nativeIds));
    let terminals: terminal.TranscriptConversation[] = [];
    try {
      terminals = await terminal.conversations(nativeIds);
    } catch (error) {
      problems.push(translate(bg.currentLocale(), "errors.transcriptsUnreadable", { message: (error as Error).message }));
    }
    const remoteChats = remoteList();
    problems.push(...remoteChats.problems);
    known.clear();
    for (const c of [...chats, ...terminals, ...remoteChats.conversations]) known.set(c.id, c);
    const conversations = [...known.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(publicShape);
    return { conversations, problems };
  })();
  listing.catch(() => (listing = undefined));
  return listing;
}

async function find(id: string): Promise<Known> {
  if (!known.has(id)) await list(true);
  const c = known.get(id);
  if (!c) throw Object.assign(new Error(translate(bg.currentLocale(), "errors.conversationGone")), { code: "action_failed" });
  return c;
}

export async function replies(input: unknown): Promise<Reply[]> {
  const { conversationId, limit = 30 } = (input ?? {}) as { conversationId?: string; limit?: number };
  if (typeof conversationId !== "string") throw invalid("conversationId is required");
  if (conversationId.startsWith("remote:")) {
    const conversation = remoteConversation(conversationId);
    if (!conversation) throw Object.assign(new Error(translate(bg.currentLocale(), "errors.conversationGone")), { code: "action_failed" });
    return remote.toReplies(conversation, await remotes.read(conversation)).filter((r) => !isSilent(r.answer)).slice(-limit);
  }
  const c = await find(conversationId);
  const list = c.source === "chat"
    ? await chat.replies((c as chat.ChatConversation).id.slice("chat:".length), (c as chat.ChatConversation).epoch, limit)
    : await terminal.replies(c as terminal.TranscriptConversation, limit);
  // Optional fields are left out rather than sent as undefined, which Orca's bridge refuses.
  return JSON.parse(JSON.stringify(list)) as Reply[];
}

/** Changes whenever the conversation may have a new or longer reply. Costs one lookup or one stat. */
async function fingerprint(c: Known): Promise<string> {
  if (c.id.startsWith("remote:")) return `${c.id}|${(c as remote.RemoteConversation).updatedAt}`;
  if (c.source === "chat") return `${c.id}|${await chat.revision(c.id.slice("chat:".length))}`;
  const s = await stat((c as terminal.TranscriptConversation).file);
  return `${c.id}|${s.size}|${s.mtimeMs}`;
}

export function latestAsked(conversations: Conversation[]): Conversation | undefined {
  return conversations.reduce<Conversation | undefined>((best, c) => (!best || c.askedAt > best.askedAt ? c : best), undefined);
}

/**
 * The conversation on screen in Orca: the focused chat tab; else, for a terminal or other tab, the
 * conversation last typed into in that workspace's folder; else the one last typed into anywhere.
 * A chat only Orca's own runs wrote in is not guessed while there is another one.
 * `how` says which, so the panel can be honest about a guess.
 */
export async function current(conversations: Conversation[]): Promise<{ id: string | null; how: "tab" | "folder" | "latest" | "empty-chat" }> {
  const f = await focus();
  if (f?.chatSessionId) {
    const id = remote.conversationForSession(conversations, f.chatSessionId);
    if (id) return { id, how: "tab" };
    // A chat with no reply yet is not listed; show it as empty rather than another chat.
    return { id: null, how: "empty-chat" };
  }
  const own = conversations.filter((c) => !c.background);
  if (f?.path) {
    const here = latestAsked(own.filter((c) => c.path === f.path));
    if (here) return { id: here.id, how: "folder" };
  }
  return { id: latestAsked(own.length ? own : conversations)?.id ?? null, how: "latest" };
}

/** `current` follows the conversation on screen; any other value is a conversation id to stay on. */
export async function pulse(input: unknown) {
  const { conversationId = "current" } = (input ?? {}) as { conversationId?: string };
  const { conversations } = await list();
  let id: string | null = conversationId;
  let how: string = "picked";
  if (conversationId === "current") ({ id, how } = await current(conversations));
  if (!id) return { conversationId: null, fingerprint: "", how };
  const c = await find(id).catch(() => undefined);
  if (!c) return { conversationId: null, fingerprint: "", how };
  return { conversationId: c.id, fingerprint: await fingerprint(c), how, bot: botFolder((c as { home?: string }).home) ?? null };
}

/** Every chat's revision. A computer with no Orca chats of its own has no chat database to ask, and still reads remote ones. */
export async function revisions(): Promise<Map<string, string>> {
  const revs = chat.available() ? await chat.revisions() : new Map<string, string>();
  for (const c of remotes.list().conversations) revs.set(c.id, String(c.updatedAt));
  return revs;
}

/**
 * Speech sockets and file reads can fail after the request that started them has answered. Such a
 * stray error must cost one log line, never the worker: Orca stops a plugin that keeps crashing.
 */
let guarded = false;
function guard() {
  if (guarded) return;
  guarded = true;
  process.on("unhandledRejection", (reason) => console.error("Speak to Me: unhandled rejection:", reason));
  process.on("uncaughtException", (error) => console.error("Speak to Me: uncaught exception:", error));
}

/**
 * An answer as Orca's panel bridge takes it: plain JSON, or it refuses the whole answer. Optional
 * fields are left out rather than sent as undefined; no answer at all is null.
 */
const plain = (answer: unknown): unknown => JSON.parse(JSON.stringify(answer) ?? "null");

let stopChecking = () => {};

const activate: Activate = (orca) => {
  guard();

  // The notice of a newer release: GitHub is asked at most once a day, and the panel hears the answer with its pulse.
  const { version } = JSON.parse(readFileSync(new URL("../orca-plugin.json", import.meta.url), "utf8")) as { version: string };
  const update = updates({ installed: version, file: join(chat.orcaDir(), "speak-to-me", "update.json") });
  stopChecking = keepChecking(update.check);

  /**
   * Every panel request is registered here, so none can answer with something the bridge refuses.
   * An error meant for the person goes to the panel in its language; any other goes as it is.
   */
  const handle = (name: string, handler: Parameters<typeof orca.panels.handle>[1]) =>
    orca.panels.handle(name, async (input, context) => {
      try {
        return plain(await handler(input, context));
      } catch (error) {
        throw error instanceof ShownError ? new Error(errorIn(bg.currentLocale(), error)) : error;
      }
    });
  handle("speak", (input, { signal }) => speak(input, signal));
  handle("voices", () => voices());
  handle("conversations", async (input) => {

    const { force = false } = (input ?? {}) as { force?: boolean };
    return { ...(await list(force)), engine: await engine() };
  });
  handle("replies", (input) => replies(input));
  handle("setMuted", (input) => bg.setMuted(Boolean((input as { muted?: boolean } | undefined)?.muted)));
  handle("playing", (input) => {
    const { id, finished, sounded, chat } = (input ?? {}) as bg.Playing;
    bg.panelPlays(id, finished, sounded, chat);
  });
  handle("bots", () => bots());
  handle("shortcuts", () => shortcuts());
  handle("setShortcut", (input) => {
    const { command = "", key = "" } = (input ?? {}) as { command?: string; key?: string };
    const result = setShortcut(command, key, undefined, bg.currentLocale());
    bg.refreshState(); // the tooltips name the keys
    anywhere(); // and the keys outside Orca follow
    return result;
  });
  handle("pulse", async (input) => {
    const { visible = true, prefs, playing } = (input ?? {}) as { visible?: boolean; prefs?: bg.Prefs; playing?: bg.Playing };
    bg.panelPulse(visible, prefs, playing);
    // Off, GitHub is not asked; on again, it is asked right away, without holding up this answer.
    const on = prefs?.updateNotice;
    if (typeof on === "boolean") void update.setOn(on).then((ask) => (ask ? update.check() : undefined)).catch(() => {});
    return { ...(await pulse(input)), muted: bg.isMuted(), waiting: bg.waitingUp(), update: await update.current() };
  });
  bg.start({
    chats: async () => [...(chat.available() ? await chat.conversations() : []), ...remotes.list().conversations],
    revisions,
    chatReplies: async (sessionId, epoch, look) => {
      if (!sessionId.startsWith("remote:")) return chat.replies(sessionId, epoch, 30, look);
      const conversation = remoteConversation(sessionId);
      // Listed from an earlier adding of the server: nothing of it is read, and the next listing sees the chat for the first time.
      if (!conversation || conversation.epoch !== epoch) return [];
      const read = remotes.latest(conversation);
      return read && remote.latestReplies(conversation, read);
    },
    lastAsked: async (sessionId) => {
      if (!sessionId.startsWith("remote:")) return chat.lastAsked(sessionId);
      const conversation = remoteConversation(sessionId);
      return conversation ? remotes.asked(conversation) : 0;
    },
    pulse: (wanted) => pulse({ conversationId: wanted }),
    replies: (conversationId) => replies({ conversationId }),
    speak,
    log: (message) => orca.log(message),
    synth,
  });
  // The panel owns playback (audio needs its page), so the shortcut only tells it to act.
  const latest = () => {
    // The worker reads aloud, so the shortcut works with the sidebar closed.
    if (bg.readingNow()) return bg.stopReading();
    if (bg.panelPlaying()) return orca.panels.post("skip");
    void bg.readLatest();
  };
  orca.commands.register("speakToMe.latest", latest);
  const skip = () => {
    bg.skip();
    orca.panels.post("skip"); // a reply played from the panel stops there
  };
  orca.commands.register("speakToMe.skip", skip);
  // The same keys while another window is in front (Windows), unless turned off in the panel.
  // Nothing is watched until the panel's settings are known, so a lost setting never turns it back on.
  let anywhereOn = false;
  const anywhere = () => {
    let keys: Record<string, string> = {};
    try {
      keys = anywhereOn ? shortcuts().current : {};
    } catch {
      // unreadable shortcut file: nothing is watched
    }
    const actions: Record<string, () => void> = { skip, toggleAutoRead: () => void bg.toggleMuted(), latest };
    watchAnywhere(keys, (command) => actions[command]?.(), (line) => orca.log(line));
  };
  bg.watchPrefs((prefs) => {
    lastPrefs = prefs;
    anywhereOn = prefs ? (prefs.anywhere ?? true) : false;
    anywhere();
  });
  // Keys changed in Orca's own keybindings file (and reloaded there) are followed outside Orca too.
  if (process.platform === "win32") watchFile(KEYS_FILE, { interval: 2000 }, () => (anywhere(), bg.refreshState()));

  orca.commands.register("speakToMe.toggleAutoRead", () => void bg.toggleMuted());
  orca.commands.register("speakToMe.openReading", () => {
    const chat = bg.readingChat();
    if (!chat) return;
    openChat(chat.id, chat.bot).catch((error) => orca.log(`Speak to Me: could not open the chat: ${(error as Error).message}`));
  });
  // The status bar item shows on/off; having one also keeps this worker running, so replies are read
  // after a restart and Orca does not stop it when idle.
  bg.watchState(({ muted, ready, problem, speaking, sounding, waiting, waitingCount, locale }) => {
    const t = (key: MessageKey, params?: Params) => translate(locale, key, params);
    // The keys in use now, as the person set them in the panel; none set, none named.
    let keys: Record<string, string> = {};
    try {
      keys = shortcuts().current;
    } catch {
      // the tooltips just leave the key out
    }
    const { left, right, end, gap } = tipMarks(locale);
    const hint = (command: "toggleAutoRead" | "skip") => (keys[command] ? `${left}${label(keys[command], process.platform, locale)}${right}` : "");
    const named = fit(speaking, TEXT_MAX);
    // With several sessions talking at once the depth says how much is still waiting, and the tooltip
    // names what is next, so nothing arrives out of nowhere.
    const depth = waitingCount > 0 ? ` +${waitingCount}` : "";
    const nextUp = waiting.length ? `${gap}${closed(locale, "status.next", "list", titleList(locale, waiting), titleStarts(locale, waiting))}` : "";
    void orca.host
      .call("statusBar.update", named ? { id: "reading", visible: true, text: `${named}${depth}`, tone: "warning", tooltip: fit(`${closed(locale, "status.reading", "name", named)}${nextUp}`, TIP_MAX) } : { id: "reading", visible: false })
      .catch(() => {});
    // Shown while a reply sounds, whether or not its chat has a name to show.
    void orca.host
      .call("statusBar.update", { id: "stop", visible: sounding, tooltip: `${t("status.stop")}${hint("skip")}${end}` })
      .catch(() => {});
    void orca.host
      .call("statusBar.update", {
        id: "autoread",
        // Always the same text, so the item keeps its width; the icon and colour say the state.
        text: "Speak to Me",
        icon: muted ? "pause" : !ready ? "info" : problem ? "warning" : "play",
        tone: muted || !ready ? "neutral" : problem ? "warning" : "accent",
        tooltip: muted
          ? `${t("status.paused")}${hint("toggleAutoRead")}${end}`
          : !ready
            ? t("status.notReady")
            : problem
              ? fit(closed(locale, "status.problem", "problem", problem), TIP_MAX)
              : `${t("status.readingNew")}${hint("toggleAutoRead")}${end}`,
      })
      .catch(() => {});
  });
};

/**
 * How the status bar's tooltips put a key in brackets, end a sentence and start the next: Chinese and Japanese
 * take full-width brackets and "。", with no space between sentences; the other languages write them as English does.
 */
export const tipMarks = (locale: Locale) =>
  locale === "zh-CN" || locale === "ja" ? { left: "（", right: "）", end: "。", gap: "" } : { left: " (", right: ")", end: ".", gap: " " };

/** A mark that stays and ends the tooltip's sentence too: "?", "!" or "…", or any of these and a full stop inside closing quotes. */
const ENDS = /[\p{Sentence_Terminal}…‥⋯][\s"'`“”„‘’«»‹›」』｣＂＇]*$/u;
/** Ends half a character wide: a Chinese or Japanese sentence right after it needs a space, which the full-width marks bring along. */
const NARROW = /[!-~«»‹›]$/;

/**
 * A tooltip with `value` in it, whose sentence may end right after. An error or a title can end in a mark of its own,
 * and one is enough: a full stop, colon or comma gives way to the sentence's stop, and after any mark that stays
 * the sentence adds none. An error can be as long as a server makes it; more than a tooltip holds is never shown.
 * For a list of titles, `starts` is where each after the first begins (titleStarts).
 */
export function closed(locale: Locale, key: MessageKey, name: string, value: string, starts: number[] = []): string {
  const said = unmarked(fit(value, TIP_MAX), starts);
  const sentence = translate(locale, key);
  const slot = `{${name}}`;
  const { end, gap } = tipMarks(locale);
  const space = !gap && NARROW.test(said) && !sentence.endsWith(slot + end) ? " " : "";
  return (ENDS.test(unemphasized(said, starts)) ? sentence.replace(slot + end, slot + space) : sentence).replace(slot, () => said);
}

export default activate;
export const deactivate = () => (stopChecking(), unwatchFile(KEYS_FILE), stopAnywhere(), bg.stop(), close());
