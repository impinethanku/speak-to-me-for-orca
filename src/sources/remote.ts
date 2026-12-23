/**
 * Chats on a paired Orca server. The plugin API only reaches this computer's Orca, so remote chats
 * are read with the `orca` CLI, which can select a paired environment. The CLI is spawned by the
 * worker; the panel never runs it.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { oneLine, summarize, type Reply, type Step } from "../replies.ts";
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

export type RemoteEntry = { kind: string; role?: string; text?: string; name?: string; state?: string };
export type RemoteRead = {
  entries: RemoteEntry[];
  state?: string;
  /** Set by `follow`: how many messages the person wrote in the chat before `entries`. */
  before?: number;
  /** Set by `follow`, one for each reply in `entries`: the chat gave the same answer to the same question before. */
  again?: boolean[];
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

type Turn = { prompt: string; steps: Step[]; answer: string; full: string; hash: string; turn: number; finished: boolean };

/**
 * The CLI's entries as turns. They come in conversation order, oldest first, and are split at each
 * user message, the way `sources/chat.ts` splits a journal. `turn` counts the person's messages
 * in the chat, also those before the read.
 */
function turnsOf(conversation: RemoteConversation, read: RemoteRead): Turn[] {
  const ready = (read.state ?? conversation.state) === "done";
  type Draft = { prompt: string; steps: Step[]; turn: number };
  const drafts: Draft[] = [];
  let draft: Draft | undefined;
  let asked = read.before ?? 0;
  for (const entry of read.entries ?? []) {
    if (isPrompt(entry)) {
      draft = { prompt: entry.text ?? "", steps: [], turn: ++asked };
      drafts.push(draft);
    } else if (entry.kind === "message" && entry.role === "assistant") {
      if (!draft) drafts.push((draft = { prompt: "", steps: [], turn: asked }));
      if (entry.text?.trim()) draft.steps.push({ kind: "text", text: entry.text });
    } else if (entry.kind === "tool") {
      if (!draft) drafts.push((draft = { prompt: "", steps: [], turn: asked }));
      draft.steps.push({ kind: "tool" });
    }
  }
  return drafts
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
  return turns.map(
    (t, index) =>
      ({
        id: `${conversation.id}:${t.hash}${again[index] ? `:${t.turn}` : ""}`,
        conversationId: conversation.id,
        at: conversation.updatedAt,
        prompt: oneLine(t.prompt),
        fromAgent: false,
        answer: t.answer,
        full: t.full,
        done: t.finished,
        idle: ready,
        ready: t.finished,
      }) satisfies Reply,
  );
}

/** Auto-read only wants the newest turn; older ones are history for the panel. */
export function latestReplies(conversation: RemoteConversation, read: RemoteRead): Reply[] {
  const entries = [...(read.entries ?? [])];
  const lastUser = entries.findLastIndex(isPrompt);
  // The person asked again but the agent has not answered yet: the previous answer is old news.
  if (lastUser >= 0 && !entries.slice(lastUser + 1).some((entry) => entry.kind === "message" && entry.role === "assistant" && entry.text?.trim())) return [];
  return toReplies(conversation, read).slice(-1);
}

/** Tool states and pending marks change while a turn runs; the rest of an entry does not. */
const sameEntry = (a: RemoteEntry, b: RemoteEntry) => a.kind === b.kind && a.role === b.role && a.name === b.name && a.text === b.text;
/** The agent's message as it was a moment ago, still being written. */
const grown = (a: RemoteEntry, b: RemoteEntry) => a.kind === "message" && a.role === "assistant" && sameEntry({ ...a, text: "" }, { ...b, text: "" }) && !!b.text?.startsWith(a.text ?? "");

/**
 * How many of the last read's entries have left the start of this one. A read holds only the
 * newest entries, and they carry no id, number or time, so two reads are lined up by what they
 * say: the least that fits, so that when in doubt nothing counts as new. All of them when nothing
 * fits: the chat was cleared, or more was said than one read holds.
 */
function slidOut(old: RemoteEntry[], now: RemoteEntry[]): number {
  for (let k = Math.max(0, old.length - now.length); k < old.length; k++)
    if (old.slice(k).every((entry, i) => sameEntry(entry, now[i]) || (k + i === old.length - 1 && grown(entry, now[i])))) return k;
  return old.length;
}

/** What is remembered of a chat from one read to the next. */
export type Followed = {
  entries: RemoteEntry[];
  /** How many messages the person wrote before `entries`, and how many with them. */
  before: number;
  told: number;
  /** Question and answer -> the turn that first had them. Only grows: a reply's id is never given to another. */
  turnOf: Map<string, number>;
};

/**
 * Places a read after the one before it in the same chat (`last`), and writes on it what
 * `toReplies` needs to keep every reply's id from read to read: entries sliding out of the read,
 * the same words again and a cleared chat renumber nothing. `told` going up says the person wrote.
 */
export function follow(conversation: RemoteConversation, read: RemoteRead, last?: Followed): Followed {
  const entries = read.entries ?? [];
  const out = last ? slidOut(last.entries, entries) : 0;
  // Nothing lined up: one turn is left out, so that what the read starts with is not taken for the turn the last one ended on.
  const apart = last?.entries.length && out === last.entries.length ? 1 : 0;
  read.before = last ? last.before + last.entries.slice(0, out).filter(isPrompt).length + apart : 0;
  const turnOf = last?.turnOf ?? new Map<string, number>();
  const turns = turnsOf(conversation, read);
  // A turn still being written changes with every read: it is not remembered until it is over.
  for (const t of turns) if (t.finished && !turnOf.has(t.hash)) turnOf.set(t.hash, t.turn);
  read.again = turns.map((t) => (turnOf.get(t.hash) ?? t.turn) !== t.turn);
  return { entries, before: read.before, told: read.before + entries.filter(isPrompt).length, turnOf };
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
