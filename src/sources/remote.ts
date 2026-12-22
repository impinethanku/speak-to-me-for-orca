/**
 * Chats on a paired Orca server. The plugin API only reaches this computer's Orca, so remote chats
 * are read with the `orca` CLI, which can select a paired environment. The CLI is spawned by the
 * worker; the panel never runs it.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { oneLine, summarize, type Reply, type Step } from "../replies.ts";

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
};

/** Runs the Orca CLI. Tests pass a fake; the worker uses the real one. */
export type Exec = (args: string[]) => Promise<string>;

/**
 * The worker's PATH can hold Orca's internal Node shim instead of its CLI. The real CLI sits beside
 * the app; when this code runs outside Orca (tests), `orca` on PATH is used.
 */
function cliPath(): string {
  const beside = join(dirname(process.execPath), "resources", "bin", process.platform === "win32" ? "orca.exe" : "orca");
  return existsSync(beside) ? beside : "orca";
}

const execCli: Exec = async (args) => {
  const { stdout } = await run(cliPath(), args, { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true, encoding: "utf8" });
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
    }));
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
  return drafts
    .filter((d) => d.steps.some((s) => s.kind === "text"))
    .map((d, index, all) => {
      const { answer, full } = summarize(d.steps);
      const hash = createHash("sha256").update(d.prompt).update("\0").update(answer).digest("hex").slice(0, 16);
      const finished = index < all.length - 1 || (ready && d.steps.at(-1)?.kind === "text");
      return {
        id: `${conversation.id}:${hash}`,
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
  const lastUser = entries.findLastIndex((entry) => entry.kind === "message" && entry.role === "user");
  // The person asked again but the agent has not answered yet: the previous answer is old news.
  if (lastUser >= 0 && !entries.slice(lastUser + 1).some((entry) => entry.kind === "message" && entry.role === "assistant" && entry.text?.trim())) return [];
  return toReplies(conversation, read).slice(-1);
}
