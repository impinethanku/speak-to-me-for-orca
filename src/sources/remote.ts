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
export type RemoteRead = { entries: RemoteEntry[]; state?: string };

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
 * How many times the same thing has come up in a chat, never fewer than before: a read holds only
 * the newest entries, and what slides out of it must not renumber what is left. Only repeats are kept.
 */
const most = new Map<string, number>();
function ever(key: string, now: number): number {
  const count = Math.max(most.get(key) ?? 0, now);
  if (count > 1) most.set(key, count);
  return count;
}

/**
 * Turns the CLI's entries into replies. They come in conversation order, oldest first, and are
 * split at each user message, the way `sources/chat.ts` splits a journal.
 * Only the answer after the last tool call is read; the full text is kept for the panel.
 */
export function toReplies(conversation: RemoteConversation, read: RemoteRead): Reply[] {
  const state = read.state ?? conversation.state;
  const ready = state === "done";
  const entries = [...(read.entries ?? [])];
  type Draft = { prompt: string; steps: Step[] };
  const drafts: Draft[] = [];
  let draft: Draft | undefined;
  for (const entry of entries) {
    if (entry.kind === "message" && entry.role === "user") {
      draft = { prompt: entry.text ?? "", steps: [] };
      drafts.push(draft);
    } else if (entry.kind === "message" && entry.role === "assistant") {
      if (!draft) drafts.push((draft = { prompt: "", steps: [] }));
      if (entry.text?.trim()) draft.steps.push({ kind: "text", text: entry.text });
    } else if (entry.kind === "tool") {
      if (!draft) drafts.push((draft = { prompt: "", steps: [] }));
      draft.steps.push({ kind: "tool" });
    }
  }
  const turns = drafts.filter((d) => d.steps.some((s) => s.kind === "text")).map((d) => ({ ...d, ...summarize(d.steps) }));
  const hashes = turns.map((d) => hashOf(d.prompt, d.answer));
  return turns
    .map((d, index, all) => {
      const { answer, full } = d;
      const hash = hashes[index];
      // The same question answered the same way again is another reply: the ones after the first are numbered.
      const same = hashes.filter((h) => h === hash).length;
      const nth = ever(`${conversation.id}:${hash}`, same) - same + hashes.slice(0, index).filter((h) => h === hash).length;
      const finished = index < all.length - 1 || (ready && d.steps.at(-1)?.kind === "text");
      return {
        id: `${conversation.id}:${hash}${nth ? `:${nth}` : ""}`,
        conversationId: conversation.id,
        at: conversation.updatedAt,
        prompt: oneLine(d.prompt),
        fromAgent: false,
        answer,
        full,
        done: finished,
        idle: ready,
        ready: finished,
      } satisfies Reply;
    });
}

/** Auto-read only wants the newest turn; older ones are history for the panel. */
export function latestReplies(conversation: RemoteConversation, read: RemoteRead): Reply[] {
  const entries = [...(read.entries ?? [])];
  const lastUser = entries.findLastIndex(isPrompt);
  // The person asked again but the agent has not answered yet: the previous answer is old news.
  if (lastUser >= 0 && !entries.slice(lastUser + 1).some((entry) => entry.kind === "message" && entry.role === "assistant" && entry.text?.trim())) return [];
  return toReplies(conversation, read).slice(-1);
}

/**
 * Names the last message the person wrote, so a later read can tell that they wrote again, also
 * when they wrote the same words. Empty when the read shows no message of theirs.
 */
export function lastPrompt(conversation: RemoteConversation, read: RemoteRead): string {
  const prompts = (read.entries ?? []).filter(isPrompt).map((entry) => entry.text ?? "");
  const last = prompts.at(-1);
  if (last === undefined) return "";
  const hash = hashOf(last);
  return `${hash}:${ever(`${conversation.id}:asked:${hash}`, prompts.filter((p) => p === last).length)}`;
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
  prompt: string;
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
  /** Server -> the sessions of its first listing. Those were there before; a chat that appears later is new. */
  const first = new Map<string, Set<string>>();
  const lastGood = new Map<string, { at: number; chats: RemoteConversation[] }>();
  const reads = new Map<string, Kept>();
  let reading = 0;

  function list() {
    const wanted = environments();
    if (JSON.stringify(wanted) !== listedFor) {
      listedFor = JSON.stringify(wanted);
      generation++;
      listedAt = 0;
      refreshing = undefined;
      // A removed server's chats go at once, and it starts over if it is added again.
      for (const known of [first, lastGood]) for (const environment of [...known.keys()]) if (!wanted.includes(environment)) known.delete(environment);
      listed = { conversations: listed.conversations.filter((c) => wanted.includes(c.environment)), problems: [] };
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
          if (!before) first.set(environment, new Set(result.value.map((a) => a.orcaSessionId)));
          const chats = conversations(environment, result.value).map((c) => (before && !before.has(c.sessionId) ? { ...c, fresh: true } : c));
          lastGood.set(environment, { at: Date.now(), chats });
          return chats;
        });
        listed = { conversations: chats, problems };
        listedAt = Date.now();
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
    const kept = reads.get(c.id) ?? { servedAt: 0, failedAt: 0, prompt: "", askedAt: 0 };
    reads.set(c.id, kept);
    if (kept.running) return kept.running;
    if (reading >= READS_AT_ONCE || (kept.error && Date.now() - kept.failedAt < RETRY_MS)) return undefined;
    reading++;
    const run = readRemote(c.environment, c.sessionId, exec)
      .then(
        (read) => {
          const prompt = lastPrompt(c, read);
          // The person wrote again. What the first read shows was written before anyone listened.
          if (prompt && prompt !== kept.prompt) Object.assign(kept, { prompt, askedAt: kept.read ? Date.now() : 0 });
          return Object.assign(kept, { rev: c.updatedAt, read, servedAt: 0, error: undefined }).read!;
        },
        (error: Error) => {
          throw Object.assign(kept, { error, failedAt: Date.now() }).error;
        },
      )
      .finally(() => {
        reading--;
        kept.running = undefined;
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

  /** For the panel, which waits for its answer. */
  const read = async (c: RemoteConversation): Promise<RemoteRead> => latest(c) ?? (await (start(c) ?? readRemote(c.environment, c.sessionId, exec)));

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
