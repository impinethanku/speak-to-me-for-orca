/**
 * Chats on a paired Orca server. The plugin API only reaches this computer's Orca, so remote chats
 * are read with the `orca` CLI, which can select a paired environment. The CLI is spawned by the
 * worker; the panel never runs it.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { CALLED_BY_MEMBER, OWNER_ITEM, isBackgroundRun, isSilent, oneLine, summarize, type Reply, type Step } from "../replies.ts";
import { cli } from "../openchat.ts";

const run = promisify(execFile);
const TIMEOUT_MS = 15_000;
const MAX_BUFFER = 16 * 1024 * 1024;

export type RemoteAgent = {
  orcaSessionId: string;
  kind: string;
  agent: string;
  state: string;
  title: string;
  updatedAt: number;
};

/** `shortened`: Orca cut the text to its start and "…" to fit. */
export type RemoteEntry = { kind: string; role?: string; text?: string; name?: string; state?: string; shortened?: boolean };
export type RemoteRead = {
  entries: RemoteEntry[];
  state?: string;
  /** Set by `follow`: the number of the chat's turn before the first message of the person's in `entries`. */
  before?: number;
  /** Set by `follow`, one for each reply in `entries`: the chat gave the same answer to the same question before. */
  again?: boolean[];
  /** Set by `follow`: turn -> whether the agent was still working right before it was asked, as the read before showed. */
  working?: Map<number, boolean>;
};

export type RemoteConversation = {
  id: string;
  source: "chat";
  agent: string;
  title: string;
  place: string;
  path: string;
  updatedAt: number;
  askedAt: number;
  epoch: string;
  environment: string;
  sessionId: string;
  state: string;
  /** It appeared after its server was first listed, so what it holds was said since then. */
  fresh?: boolean;
};

/** Runs the Orca CLI. Tests pass a fake; the worker uses the real one. */
export type Exec = (args: string[]) => Promise<string>;

const execCli: Exec = async (args) => {
  const exe = (await cli()) || "orca";
  const { stdout } = await run(exe, args, { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true, encoding: "utf8" });
  return stdout;
};

function parse<T>(stdout: string): T {
  const value = JSON.parse(stdout) as { ok?: boolean; error?: { message?: string }; result?: T };
  if (!value.ok || !value.result) throw new Error(value.error?.message ?? "Orca CLI returned no result");
  return value.result;
}

/** The chats on one paired Orca environment, newest first. */
export async function listRemote(environment: string, exec: Exec = execCli): Promise<RemoteAgent[]> {
  const result = parse<{ agents: RemoteAgent[] }>(await exec(["agent", "list", "--environment", environment, "--json"]));
  return (result.agents ?? []).filter((a) => typeof a.orcaSessionId === "string" && a.orcaSessionId);
}

/** One remote chat's newest entries, newest first, as the CLI returns them. */
export async function readRemote(environment: string, sessionId: string, exec: Exec = execCli): Promise<RemoteRead> {
  return parse<RemoteRead>(await exec(["agent", "read", sessionId, "--environment", environment, "--limit", "100", "--json"]));
}

export const remoteId = (environment: string, sessionId: string) => `remote:${encodeURIComponent(environment)}:${sessionId}`;

/** The listed conversation for an Orca session id: a local chat, or a chat on a paired server. */
export function conversationForSession(conversations: { id: string }[], sessionId: string): string | null {
  const local = `chat:${sessionId}`;
  if (conversations.some((c) => c.id === local)) return local;
  return conversations.find((c) => c.id.startsWith("remote:") && c.id.endsWith(`:${sessionId}`))?.id ?? null;
}

export function remoteParts(id: string): { environment: string; sessionId: string } | undefined {
  if (!id.startsWith("remote:")) return undefined;
  const rest = id.slice("remote:".length);
  const at = rest.indexOf(":");
  if (at < 0) return undefined;
  try {
    return { environment: decodeURIComponent(rest.slice(0, at)), sessionId: rest.slice(at + 1) };
  } catch {
    return undefined;
  }
}

/** Remote agents become the same shape the panel lists for local chats. */
export function conversations(environment: string, agents: RemoteAgent[]): RemoteConversation[] {
  return agents
    .filter((a) => a.kind === "chat")
    .sort((a, b) => b.updatedAt - a.updatedAt) // the CLI lists them by workspace
    .map((a) => ({
      id: remoteId(environment, a.orcaSessionId),
      source: "chat" as const,
      agent: a.agent || "agent",
      title: a.title || "Chat",
      place: "",
      path: "",
      updatedAt: a.updatedAt,
      askedAt: 0,
      // `updatedAt` is the revision; the epoch must stay stable or a queued reply is dropped as restarted.
      // `remoteChats` adds which adding of the server it is from.
      epoch: "remote",
      environment,
      sessionId: a.orcaSessionId,
      state: a.state,
    }))
    .slice(0, 40);
}

const hashOf = (...parts: string[]) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 16);
const isPrompt = (entry: RemoteEntry) => entry.kind === "message" && entry.role === "user";

/**
 * How Orca words what another agent sends: mail, several at once, a notice of mail, a worker's task. The CLI does not
 * say who wrote a message, so only the words tell. Mail about what the person did to an item is theirs.
 */
const AGENT_MAIL = /^(?:──── From: |\[Orca: \d+ messages, |You have \d+ orchestration message|You are working inside Orca, )/;
const isMail = (text: string) => AGENT_MAIL.test(text) && !OWNER_ITEM.test(text);
/** `Reply.quiet`, as far as the words tell. */
const isQuiet = (text: string) => isMail(text) || isBackgroundRun(text) || CALLED_BY_MEMBER.test(text);

/** `at`: where it starts in the entries. `joins`: mail that came while the agent was, or may have been, working for the person. */
type Draft = { prompt: string; steps: Step[]; turn: number; quiet: boolean; joins: boolean; at: number };
type Turn = Draft & { answer: string; full: string; hash: string; finished: boolean };

/**
 * The CLI's entries split at each user message, the way `sources/chat.ts` splits a journal. They come in
 * conversation order, oldest first. `turn` counts the person's messages in the chat, also those before the read.
 */
function draftsOf(read: RemoteRead): Draft[] {
  const drafts: Draft[] = [];
  let draft: Draft | undefined;
  let asked = read.before ?? 0;
  for (const [at, entry] of (read.entries ?? []).entries()) {
    if (isPrompt(entry)) {
      const prompt = entry.text ?? "";
      // Mail that comes while the agent works for the person joins that turn, and its answer is the person's too. When no read
      // was made in between, one line right before it may be a note or the answer. A command such as /compact has no answer.
      const last = draft?.steps.at(-1);
      const working = read.working?.get(++asked) ?? (last?.kind !== "text" || !last.text.trim().includes("\n"));
      const joins: boolean = draft?.quiet === false && working && !(!last && draft.prompt.startsWith("/")) && isMail(prompt);
      draft = { prompt, steps: [], turn: asked, quiet: !joins && isQuiet(prompt), joins, at };
      drafts.push(draft);
    } else if (entry.kind === "message" && entry.role === "assistant") {
      if (!draft) drafts.push((draft = { prompt: "", steps: [], turn: asked, quiet: false, joins: false, at }));
      if (entry.text?.trim()) draft.steps.push({ kind: "text", text: entry.text });
    } else if (entry.kind === "tool") {
      if (!draft) drafts.push((draft = { prompt: "", steps: [], turn: asked, quiet: false, joins: false, at }));
      draft.steps.push({ kind: "tool" });
    }
  }
  return drafts;
}

/** The turns that have an answer. */
function turnsOf(conversation: RemoteConversation, read: RemoteRead): Turn[] {
  const ready = (read.state ?? conversation.state) === "done";
  return draftsOf(read)
    .filter((d) => d.steps.some((s) => s.kind === "text"))
    .map((d, index, all) => {
      const { answer, full } = summarize(d.steps);
      return { ...d, answer, full, hash: hashOf(d.prompt, answer), finished: index < all.length - 1 || (ready && d.steps.at(-1)?.kind === "text") };
    });
}

/**
 * Turns the CLI's entries into replies.
 * Only the answer after the last tool call is read; the full text is kept for the panel.
 */
export function toReplies(conversation: RemoteConversation, read: RemoteRead): Reply[] {
  const ready = (read.state ?? conversation.state) === "done";
  const turns = turnsOf(conversation, read);
  // The same question answered the same way again is another reply: it is named by its turn too.
  // A read nobody followed knows only itself.
  const again = read.again ?? turns.map((t, index) => turns.findIndex((other) => other.hash === t.hash) !== index);
  // Turns are counted anew when the server is taken out of the settings and added again, while the
  // reader still knows the ids it read before: which adding it is (`remoteChats` puts it in the epoch) is in the id.
  const era = conversation.epoch.split(":")[1];
  const chat = era ? `${conversation.id}@${era}` : conversation.id;
  return turns.map(
    (t, index) =>
      ({
        id: `${chat}:${t.hash}${again[index] ? `:${t.turn}` : ""}`,
        conversationId: conversation.id,
        at: conversation.updatedAt,
        prompt: oneLine(t.prompt),
        fromAgent: isMail(t.prompt),
        ...(isBackgroundRun(t.prompt) ? { background: true } : {}),
        ...(t.quiet ? { quiet: true } : {}),
        ...(t.joins ? { joins: true } : {}),
        answer: t.answer,
        full: t.full,
        done: t.finished,
        idle: ready,
        ready: t.finished,
      }) satisfies Reply,
  );
}

/** Auto-read only wants the newest turn that is not quiet; older ones are history for the panel. */
export function latestReplies(conversation: RemoteConversation, read: RemoteRead): Reply[] {
  const drafts = draftsOf(read);
  let own = drafts.findLastIndex((d) => !d.quiet);
  // Mail joined right after a text, which may have been the answer already: both are read.
  const before = drafts[own]?.joins && drafts[own - 1].prompt && drafts[own - 1].steps.at(-1)?.kind === "text";
  const both = before && drafts[own].steps.some((s) => s.kind === "text");
  if (before && !both) own--;
  // Quiet turns after it are left out. Not when its message has slid out of the read: the reply would get another id and be read again.
  const next = drafts[own]?.prompt ? drafts[own + 1] : undefined;
  if (next) read = { ...read, entries: read.entries.slice(0, next.at), state: "done" };
  const entries = [...(read.entries ?? [])];
  const lastUser = entries.findLastIndex(isPrompt);
  // The person asked again but the agent has not answered yet: the previous answer is old news.
  if (lastUser >= 0 && !entries.slice(lastUser + 1).some((entry) => entry.kind === "message" && entry.role === "assistant" && entry.text?.trim())) return [];
  return toReplies(conversation, read).slice(both ? -2 : -1).filter((r) => !isSilent(r.answer));
}

/**
 * An entry as it is remembered from one read to the next: whether the person wrote it ("u") or another sent it ("m"), and a hash
 * of what it says. Tool states and pending marks change while a turn runs and are left out.
 */
const markOf = (entry: RemoteEntry) => `${!isPrompt(entry) ? "-" : isQuiet(entry.text ?? "") ? "m" : "u"}${hashOf(entry.kind, entry.role ?? "", entry.name ?? "", entry.text ?? "")}`;
const askedIn = (marks: string[]) => marks.filter((mark) => mark[0] !== "-").length;
/** A hash of the start of a text. */
const startOf = (text: Buffer) => createHash("sha256").update(text).digest("hex").slice(0, 16);
/**
 * By how many UTF-8 bytes the start Orca shows of a message can get shorter when it first shortens
 * it: it makes room for "…" (3) and for the `shortened` mark (17), and cuts at a whole character (3).
 */
const CUT_SHORT = 23;
/** `startOf` a text cut 0 to `CUT_SHORT` bytes short. What they share is hashed once, and each goes on from there. */
function startsOf(text: Buffer): string[] {
  const most = Math.min(CUT_SHORT, text.length);
  const hash = createHash("sha256").update(text.subarray(0, text.length - most));
  const starts: string[] = [];
  for (let short = most; short >= 0; short--) {
    starts[short] = hash.copy().digest("hex").slice(0, 16);
    if (short) hash.update(text.subarray(text.length - short, text.length - short + 1));
  }
  return starts;
}

/** What is remembered of a chat from one read to the next. No text is kept, only what lining up needs. */
export type Followed = {
  /** `markOf` each entry of the last read. */
  marks: string[];
  /** When its last entry is a message of the agent's: how many bytes its text had, and `startOf` it cut 0 to `CUT_SHORT` bytes short. */
  size: number;
  starts: string[];
  /** The number of the turn before its first message of the person's. */
  before: number;
  /** How many messages the person has been seen to write. */
  told: number;
  /** Question and answer -> the turn that first had them. Only grows. A read lined up in the wrong place still gives a reply's id to another. */
  turnOf: Map<string, number>;
  /** Whether the agent was working, and `RemoteRead.working`. */
  busy: boolean;
  working: Map<number, boolean>;
};

/**
 * How many of the last read's entries have left the start of this one. A read holds only the
 * newest entries, and they carry no id, number or time, so two reads are lined up by what they
 * say: the least that fits, so that when in doubt nothing counts as new. All of them when nothing fits.
 * This relies on Orca only adding at the end: an entry that is finished reads the same in every later read.
 */
function slidOut(last: Followed, now: RemoteEntry[], marks: string[]): number {
  const n = last.marks.length;
  // The last entry may be the agent's message as it was a moment ago, still being written: it is known
  // by its start. Orca shortens a long one to its start and "…", and that start can be `CUT_SHORT` bytes less
  // than was shown before.
  const grown = (entry: RemoteEntry) => {
    if (entry.kind !== "message" || entry.role !== "assistant") return false;
    const text = Buffer.from(entry.shortened ? (entry.text ?? "").replace(/…$/, "") : (entry.text ?? ""));
    const short = Math.max(0, last.size - text.length);
    return short <= (entry.shortened ? CUT_SHORT : 0) && startOf(text.subarray(0, last.size - short)) === last.starts[short];
  };
  for (let k = Math.max(0, n - now.length); k < n; k++) if (last.marks.slice(k).every((mark, i) => mark === marks[i] || (k + i === n - 1 && grown(now[i])))) return k;
  return n;
}

/** How many of the person's messages in `marks` are not among `had`, the same words as often as they come. */
const unseen = (marks: string[], had: string[]) =>
  marks.filter((mark, i) => mark[0] === "u" && marks.slice(0, i + 1).filter((m) => m === mark).length > had.filter((m) => m === mark).length).length;

/**
 * Places a read after the one before it in the same chat (`last`), and writes on it what
 * `toReplies` needs to keep every reply's id from read to read: entries sliding out of the read,
 * the same words again and a cleared chat renumber nothing. `told` going up says the person wrote.
 */
export function follow(conversation: RemoteConversation, read: RemoteRead, last?: Followed): Followed {
  const entries = read.entries ?? [];
  const marks = entries.map((entry) => markOf(entry));
  let told = askedIn(marks);
  read.before = 0;
  read.working = new Map(last?.working);
  if (last) {
    const top = last.before + askedIn(last.marks);
    const out = slidOut(last, entries, marks);
    // Nothing lined up: the chat was cleared or rewound, a message of the person's was moved or taken away, or more
    // was said than one read holds. All of the read is new, and
    // a turn is left out, so that what the read starts with is not taken for the turn the last one ended on.
    const apart = out > 0 && out === last.marks.length;
    read.before = apart ? top + 1 : last.before + askedIn(last.marks.slice(0, out));
    // The person wrote what comes after the last read's end; with nothing lined up, what that read did not have.
    const next = last.marks.length - out;
    if (marks[next]?.[0] === "m") read.working.set(read.before + askedIn(marks.slice(0, next + 1)), last.busy);
    told = last.told + (apart ? unseen(marks, last.marks) : marks.slice(last.marks.length - out).filter((mark) => mark[0] === "u").length);
  }
  const turnOf = last?.turnOf ?? new Map<string, number>();
  const turns = turnsOf(conversation, read);
  // A turn still being written changes with every read: it is not remembered until it is over.
  for (const t of turns) if (t.finished && !turnOf.has(t.hash)) turnOf.set(t.hash, t.turn);
  read.again = turns.map((t) => (turnOf.get(t.hash) ?? t.turn) !== t.turn);
  const end = entries.at(-1);
  const text = end?.kind === "message" && end.role === "assistant" ? Buffer.from(end.text ?? "") : undefined;
  return { marks, size: text?.length ?? 0, starts: text ? startsOf(text) : [], before: read.before, told, turnOf, busy: (read.state ?? conversation.state) !== "done", working: read.working };
}

/** The listing is asked for again after this long. */
const LIST_TTL_MS = 10_000;
/** A read handed to the reader is reused for this long, by the reader and the panel. */
const READ_TTL_MS = 3_000;
/** A server that cannot be listed keeps the chats of its last listing for this long. */
const KEEP_MS = 5 * 60_000;
/** A chat whose read failed is not read again for this long. */
const RETRY_MS = 10_000;
/** A server just listed has up to forty chats to look at; this many are read at once. */
const READS_AT_ONCE = 4;

type Kept = {
  /** The revision (`updatedAt`) the chat was listed with when `read` was asked for. */
  rev?: number;
  read?: RemoteRead;
  /** When `read` was first handed to the reader; 0 until then. */
  servedAt: number;
  error?: Error;
  failedAt: number;
  running?: Promise<RemoteRead>;
  askedAt: number;
};

/**
 * The remote chats the reader and the panel share: one listing of the servers in the settings, and
 * one read per chat. The reader's tick must never wait for a server, so `list`, `latest` and `asked`
 * answer at once with what is known, and the CLI runs beside them.
 */
export function remoteChats(environments: () => string[], exec: Exec = execCli) {
  let listed: { conversations: RemoteConversation[]; problems: { environment: string; message: string }[] } = { conversations: [], problems: [] };
  let listedAt = 0;
  let listedFor = "[]";
  let refreshing: Promise<void> | undefined;
  /** Goes up when the servers in the settings change: what a refresh started before brings is not taken. */
  let generation = 0;
  /**
   * Server -> its first listing: the sessions it held and the newest change among them. Those were
   * there before; a chat that appears later and has changed since is new. `era` tells one adding of
   * the server to the settings from the next.
   */
  const first = new Map<string, { sessions: Set<string>; newest: number; era: number }>();
  let eras = 0;
  const lastGood = new Map<string, { at: number; chats: RemoteConversation[] }>();
  const reads = new Map<string, Kept>();
  /**
   * Server -> chat -> what `follow` remembers of it. Kept while the server is in the settings, also
   * for a chat that is not listed just now: forgotten, a reply already read could come back under
   * another id and be read again.
   */
  const followed = new Map<string, Map<string, Followed>>();
  let reading = 0;
  /** The chats whose read waits for one of the `READS_AT_ONCE` places, in the order they asked. */
  let waiting: RemoteConversation[] = [];

  /** What is kept for a chat goes when the chat is no longer listed; a read still running is left to end first. */
  function forget() {
    const ids = new Set(listed.conversations.map((c) => c.id));
    for (const [id, kept] of reads) if (!ids.has(id) && !kept.running) reads.delete(id);
    waiting = waiting.filter((c) => ids.has(c.id));
  }

  function list() {
    const wanted = environments();
    if (JSON.stringify(wanted) !== listedFor) {
      listedFor = JSON.stringify(wanted);
      generation++;
      listedAt = 0;
      refreshing = undefined;
      // A removed server's chats go at once, and it starts over if it is added again.
      for (const known of [first, lastGood, followed]) for (const environment of [...known.keys()]) if (!wanted.includes(environment)) known.delete(environment);
      listed = { conversations: listed.conversations.filter((c) => wanted.includes(c.environment)), problems: [] };
      forget();
    }
    if (!refreshing && Date.now() - listedAt > LIST_TTL_MS) {
      const mine = generation;
      const refresh = (async () => {
        const results = await Promise.allSettled(wanted.map((environment) => listRemote(environment, exec)));
        if (mine !== generation) return;
        const problems: { environment: string; message: string }[] = [];
        const chats = results.flatMap((result, index) => {
          const environment = wanted[index];
          if (result.status === "rejected") {
            problems.push({ environment, message: (result.reason as Error).message });
            // One listing that failed is not a server gone: its chats stay, and so do their replies waiting to be read.
            const last = lastGood.get(environment);
            return last && Date.now() - last.at < KEEP_MS ? last.chats : [];
          }
          const before = first.get(environment);
          const base = before ?? { sessions: new Set(result.value.map((a) => a.orcaSessionId)), newest: Math.max(0, ...result.value.map((a) => a.updatedAt)), era: ++eras };
          if (!before) {
            first.set(environment, base);
            followed.set(environment, new Map());
          }
          // The epoch changes when the server is taken out of the settings and added again: the reader then
          // sees its chats for the first time, and what they said meanwhile is not read out.
          // A session missing from the first listing that shows up with nothing changed since is not new.
          const chats = conversations(environment, result.value).map((c) => ({
            ...c,
            epoch: `remote:${base.era}`,
            ...(before && !before.sessions.has(c.sessionId) && c.updatedAt > before.newest ? { fresh: true } : {}),
          }));
          lastGood.set(environment, { at: Date.now(), chats });
          return chats;
        });
        listed = { conversations: chats, problems };
        listedAt = Date.now();
        forget();
      })();
      refreshing = refresh;
      void refresh.catch(() => {}).finally(() => {
        if (refreshing === refresh) refreshing = undefined;
      });
    }
    return listed;
  }

  /** Reads the chat beside whoever asked. Undefined when it has to wait: enough reads run already, or its last one just failed. */
  function start(c: RemoteConversation): Promise<RemoteRead> | undefined {
    const kept = reads.get(c.id) ?? { servedAt: 0, failedAt: 0, askedAt: 0 };
    reads.set(c.id, kept);
    if (kept.running) return kept.running;
    if (kept.error && Date.now() - kept.failedAt < RETRY_MS) return undefined;
    const at = waiting.findIndex((w) => w.id === c.id);
    if (reading >= READS_AT_ONCE) {
      // It waits in line and is read when its turn comes, as it is listed by then. Without the line,
      // the chats asked for first would take every free place again, and the rest would never be read.
      waiting.splice(at < 0 ? waiting.length : at, 1, c);
      return undefined;
    }
    if (at >= 0) waiting.splice(at, 1);
    reading++;
    const run = readRemote(c.environment, c.sessionId, exec)
      .then(
        (read) => {
          // Not for a server taken out of the settings meanwhile.
          const chats = followed.get(c.environment);
          if (chats) {
            const last = chats.get(c.id);
            const now = follow(c, read, last);
            chats.set(c.id, now);
            // The person wrote again. What the first read shows was written before anyone listened.
            if (last && now.told > last.told) kept.askedAt = Date.now();
          }
          return Object.assign(kept, { rev: c.updatedAt, read, servedAt: 0, error: undefined }).read!;
        },
        (error: Error) => {
          throw Object.assign(kept, { error, failedAt: Date.now() }).error;
        },
      )
      .finally(() => {
        reading--;
        kept.running = undefined;
        while (reading < READS_AT_ONCE && waiting.length) start(waiting.shift()!);
      });
    run.catch(() => {}); // told to whoever asks next
    kept.running = run;
    return run;
  }

  const current = (c: RemoteConversation) => {
    const kept = reads.get(c.id);
    return kept?.read && kept.rev === c.updatedAt ? kept : undefined;
  };

  /**
   * For the reader's tick: the chat as read at the revision it is listed with, or undefined while
   * that read is on its way, to be asked for again. A read made before the listing changed is never
   * given for the new revision, or the new reply would be missed. Throws what the last read failed with.
   */
  function latest(c: RemoteConversation): RemoteRead | undefined {
    const kept = current(c);
    if (kept && (!kept.servedAt || Date.now() - kept.servedAt < READ_TTL_MS)) {
      kept.servedAt ||= Date.now();
      return kept.read;
    }
    if (!start(c)) {
      const error = reads.get(c.id)?.error;
      if (error) throw error;
    }
    return undefined;
  }

  /**
   * For the panel, which waits for its answer. When its read would have to wait it is made at once
   * and not kept: it is placed after the last kept one, on a copy, so its replies get the ids the reader knows.
   */
  async function read(c: RemoteConversation): Promise<RemoteRead> {
    const known = latest(c) ?? (await start(c));
    if (known) return known;
    const direct = await readRemote(c.environment, c.sessionId, exec);
    const last = followed.get(c.environment)?.get(c.id);
    follow(c, direct, last && { ...last, turnOf: new Map(last.turnOf) });
    return direct;
  }

  /**
   * When the person was last seen to write in the chat: 0 until they write after its first read,
   * undefined while the revision it is listed with has not been read yet.
   */
  function asked(c: RemoteConversation): number | undefined {
    const kept = current(c);
    if (!kept) start(c);
    return kept?.askedAt;
  }

  return { list, latest, read, asked };
}
