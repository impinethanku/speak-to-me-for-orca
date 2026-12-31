/**
 * Replies from agents run in a terminal, read from the transcript files the agents write themselves:
 * Claude Code (`<config>/projects/<folder>/<session>.jsonl`) and Codex
 * (`~/.codex/sessions/YYYY/MM/DD/rollout-…-<session>.jsonl`).
 *
 * A terminal only holds what is on screen, wrapped and decorated by the agent's TUI, so reading it
 * would mean guessing where a reply starts and ends. The transcripts hold the exact text.
 * Conversations Orca's chat view runs also leave a transcript; those are skipped so a chat is never
 * listed twice.
 */

import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { isSilent, oneLine, pathOf, placeOf, summarize, type Conversation, type Reply, type Step } from "../replies.ts";

/** Only the end of a long transcript is read: the newest replies are what anyone listens to. */
const TAIL_BYTES = 6 * 1024 * 1024;
/** Terminal sessions untouched for longer than this are not listed. */
const RECENT_MS = 3 * 24 * 60 * 60 * 1000;
/** With no end-of-turn marker, a reply that has not grown for this long is treated as finished. */
const QUIET_MS = 20_000;

export type TranscriptConversation = Conversation & { file: string; size: number; kind: "claude" | "codex" };

/**
 * The lines of a file's last `most` bytes, from `after` on. `places` holds where in the file each line starts:
 * unlike its number, that stays the same as the file grows. `end` is where the last whole line stops.
 */
async function tail(file: string, after = 0, most = TAIL_BYTES): Promise<{ lines: unknown[]; places: number[]; mtime: number; end: number }> {
  const handle = await open(file, "r");
  try {
    const { size, mtimeMs } = await handle.stat();
    const start = Math.max(after, size - most);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines: unknown[] = [];
    const places: number[] = [];
    let from = start > after ? buffer.indexOf(10) + 1 : 0; // drop the cut-off first line
    while (from < buffer.length) {
      const newline = buffer.indexOf(10, from);
      const to = newline < 0 ? buffer.length : newline;
      const line = buffer.toString("utf8", from, to);
      if (line.trim()) {
        try {
          lines.push(JSON.parse(line));
          places.push(start + from);
        } catch {
          // a line still being written
        }
      }
      from = to + 1;
    }
    return { lines, places, mtime: mtimeMs, end: start + buffer.lastIndexOf(10) + 1 };
  } finally {
    await handle.close();
  }
}

/** The bytes that end at `end`: still the same after a file grew, unless it was written anew. */
async function markAt(file: string, end: number): Promise<string> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(Math.min(end, 64));
    await handle.read(buffer, 0, buffer.length, end - buffer.length);
    return buffer.toString("base64");
  } finally {
    await handle.close();
  }
}

/** The first line of a file, without reading the rest; undefined when it is longer than a megabyte. */
async function firstLine(file: string): Promise<unknown> {
  const handle = await open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(1024 * 1024), 0, 1024 * 1024, 0);
    const end = buffer.subarray(0, bytesRead).indexOf(10);
    return end < 0 ? undefined : JSON.parse(buffer.toString("utf8", 0, end));
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

async function files(dir: string, depth: number, pattern: RegExp, since: number): Promise<{ path: string; mtime: number; size: number }[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: { path: string; mtime: number; size: number }[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && depth > 0) out.push(...(await files(path, depth - 1, pattern, since)));
    else if (entry.isFile() && pattern.test(entry.name)) {
      const { mtimeMs, size } = await stat(path).catch(() => ({ mtimeMs: 0, size: 0 }));
      if (mtimeMs >= since) out.push({ path, mtime: mtimeMs, size });
    }
  }
  return out;
}

// ---------- Claude Code ----------

type ClaudeLine = {
  type?: string;
  subtype?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  entrypoint?: string;
  cwd?: string;
  timestamp?: string;
  aiTitle?: string;
  summary?: string;
  message?: { content?: string | { type?: string; text?: string }[] };
};

/** What the person typed, or undefined for tool results, command wrappers and other plumbing. */
function claudePrompt(line: ClaudeLine): string | undefined {
  if (line.type !== "user" || line.isSidechain || line.isMeta) return undefined;
  const content = line.message?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content) && !content.some((b) => b.type === "tool_result")
        ? content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n")
        : undefined;
  if (text === undefined || /^\s*<(command-|local-command|system-reminder|bash-)/.test(text)) return undefined;
  return text;
}

type Draft = { id: string; at: number; prompt: string; steps: Step[]; ended: boolean };

function claudeReplies(lines: ClaudeLine[], mtime: number, conversationId: string, places?: number[]): Reply[] {
  const drafts: Draft[] = [];
  let draft: Draft | undefined;
  for (const [n, line] of lines.entries()) {
    const prompt = claudePrompt(line);
    if (prompt !== undefined) {
      draft = { id: `${places?.[n] ?? n}:${line.timestamp ?? ""}`, at: Date.parse(line.timestamp ?? "") || 0, prompt: oneLine(prompt), steps: [], ended: false };
      drafts.push(draft);
      continue;
    }
    if (!draft || line.isSidechain) continue;
    if (line.type === "assistant" && Array.isArray(line.message?.content)) {
      for (const block of line.message.content) {
        if (block.type === "text" && block.text) draft.steps.push({ kind: "text", text: block.text });
        else if (block.type === "tool_use") draft.steps.push({ kind: "tool" });
      }
    } else if (line.type === "system" && (line.subtype === "turn_duration" || line.subtype === "stop_hook_summary")) {
      draft.ended = true;
    }
  }
  return finish(drafts, mtime, conversationId);
}

function finish(drafts: Draft[], mtime: number, conversationId: string): Reply[] {
  const quiet = Date.now() - mtime > QUIET_MS;
  return drafts
    .filter((d) => d.steps.some((s) => s.kind === "text"))
    .map((d, i, all) => {
      const { answer, full } = summarize(d.steps);
      const last = i === all.length - 1;
      const done = d.ended || !last || (quiet && d.steps.at(-1)?.kind === "text");
      return { id: `${conversationId}:${d.id}`, conversationId, at: d.at, prompt: d.prompt, fromAgent: false, answer, full, done };
    })
    .filter((r) => !isSilent(r.answer));
}

function claudeHomes(extra: string[]): string[] {
  const homes = new Set([process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), ...extra]);
  return [...homes];
}

// ---------- Codex ----------

type CodexLine = {
  type?: string;
  timestamp?: string;
  payload?: { type?: string; message?: string; role?: string; cwd?: string; id?: string; content?: { type?: string; text?: string }[] };
};

function codexReplies(lines: CodexLine[], mtime: number, conversationId: string, places?: number[]): Reply[] {
  const drafts: Draft[] = [];
  let draft: Draft | undefined;
  for (const [n, line] of lines.entries()) {
    const p = line.payload ?? {};
    if (line.type === "event_msg" && p.type === "user_message") {
      draft = { id: `${places?.[n] ?? n}:${line.timestamp ?? ""}`, at: Date.parse(line.timestamp ?? "") || 0, prompt: oneLine(p.message ?? ""), steps: [], ended: false };
      drafts.push(draft);
    } else if (!draft) {
      continue;
    } else if (line.type === "event_msg" && p.type === "agent_message" && p.message) {
      draft.steps.push({ kind: "text", text: p.message });
    } else if (line.type === "response_item" && /call$/.test(p.type ?? "")) {
      draft.steps.push({ kind: "tool" });
    } else if (line.type === "event_msg" && p.type === "task_complete") {
      draft.ended = true;
    }
  }
  return finish(drafts, mtime, conversationId);
}

// ---------- listing ----------

/** Conversations listed, and transcripts opened at most to find them. */
const LISTED = 25;
const OPENED = 100;
/** Transcripts that belong to a chat, so they are opened only once. */
const ownedByChat = new Set<string>();
/** What the lines of a transcript read so far say about it; `end` is where to read on from. */
type Facts = { end: number; mark?: string; reply?: number; aiTitle?: string; summary?: string; first?: string; cwd?: string; asked?: string };
/** Kept until the file is written again, and then only what was added is read: opening them all reads hundreds of MB. */
const described = new Map<string, { mtime: number; size: number; about: TranscriptConversation | null; facts: Facts }>();
/** Enough of a file's end to see that Orca's chat runs it: every line says so. */
const OWNER_BYTES = 64 * 1024;

/** Terminal conversations from the last few days, skipping the ones Orca's chat owns. */
export async function conversations(chatNativeIds: Set<string>, claudeHomesFromChat: string[] = []): Promise<TranscriptConversation[]> {
  const since = Date.now() - RECENT_MS;
  const found: TranscriptConversation[] = [];

  for (const home of claudeHomes(claudeHomesFromChat)) {
    for (const { path, mtime, size } of await files(join(home, "projects"), 1, /^[0-9a-f-]{36}\.jsonl$/, since)) {
      const session = basename(path, ".jsonl");
      if (chatNativeIds.has(session) || ownedByChat.has(path)) continue;
      found.push({ id: `claude:${session}`, source: "terminal", agent: "claude", title: "", place: "", path: "", updatedAt: mtime, askedAt: 0, file: path, size, kind: "claude" });
    }
  }
  for (const { path, mtime, size } of await files(join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "sessions"), 3, /^rollout-.*\.jsonl$/, since)) {
    const session = basename(path, ".jsonl").slice(-36);
    if (chatNativeIds.has(session)) continue;
    found.push({ id: `codex:${session}`, source: "terminal", agent: "codex", title: "", place: "", path: "", updatedAt: mtime, askedAt: 0, file: path, size, kind: "codex" });
  }

  const present = new Set(found.map((c) => c.file));
  for (const file of described.keys()) if (!present.has(file)) described.delete(file);
  found.sort((a, b) => b.updatedAt - a.updatedAt);
  // Titles and folders come from inside the files, newest first, until enough have something to read.
  const listed: TranscriptConversation[] = [];
  for (let i = 0; i < Math.min(found.length, OPENED) && listed.length < LISTED; i += LISTED) {
    const named = await Promise.all(found.slice(i, i + LISTED).map((c) => describeOnce(c).catch(() => null)));
    listed.push(...named.filter((c): c is TranscriptConversation => c !== null));
  }
  return listed.slice(0, LISTED);
}

async function describeOnce(c: TranscriptConversation): Promise<TranscriptConversation | null> {
  const kept = described.get(c.file);
  if (kept?.mtime === c.updatedAt && kept.size === c.size) return kept.about;
  // Only what was added is read, unless the file was written anew: then what was read of it no longer holds.
  const added = kept && c.size > kept.size && (await markAt(c.file, kept.facts.end)) === kept.facts.mark;
  const { about, facts } = await describe(c, added ? kept.facts : undefined);
  described.set(c.file, { mtime: c.updatedAt, size: c.size, about, facts });
  return about;
}

/** Only the title is made of a first prompt, and a pasted one can be megabytes: a slice would keep all of it in memory. */
const titled = (prompt: string | undefined) => (prompt ? Buffer.from(oneLine(prompt, 80)).toString() : undefined);

/** Orca's chat and the SDK sign each line with their `entrypoint`. */
const fromChat = (lines: ClaudeLine[]) => lines.some((l) => l.entrypoint === "orca" || l.entrypoint?.startsWith("sdk"));

/** Fills in title and folder, or gives null for a transcript with nothing to read or owned by a chat. */
async function describe(c: TranscriptConversation, kept?: Facts): Promise<{ about: TranscriptConversation | null; facts: Facts }> {
  // Most of a bot's transcripts belong to chats: their end says so without reading the rest.
  if (c.kind === "claude" && fromChat((await tail(c.file, 0, OWNER_BYTES)).lines as ClaudeLine[])) {
    ownedByChat.add(c.file);
    return { about: null, facts: { end: 0 } };
  }
  const { lines, places, end } = await tail(c.file, kept?.end);
  const facts: Facts = { ...kept, end, mark: await markAt(c.file, end) };
  if (c.kind === "claude") {
    const typed = lines as ClaudeLine[];
    if (fromChat(typed)) {
      ownedByChat.add(c.file);
      return { about: null, facts };
    }
    facts.reply = places[typed.findLastIndex((l) => l.type === "assistant" && !l.isSidechain && Array.isArray(l.message?.content) && l.message.content.some((b) => b.type === "text" && b.text))] ?? facts.reply;
    facts.aiTitle = typed.findLast((l) => l.type === "ai-title")?.aiTitle ?? facts.aiTitle;
    facts.summary = typed.findLast((l) => l.type === "summary")?.summary ?? facts.summary;
    facts.first ||= titled(typed.map(claudePrompt).find((p) => p));
    facts.cwd ||= typed.find((l) => l.cwd)?.cwd;
    facts.asked = typed.findLast((l) => claudePrompt(l) !== undefined)?.timestamp ?? facts.asked;
  } else {
    const typed = lines as CodexLine[];
    facts.reply = places[typed.findLastIndex((l) => l.payload?.type === "agent_message")] ?? facts.reply;
    facts.first ||= titled(typed.find((l) => l.payload?.type === "user_message")?.payload?.message);
    facts.asked = typed.findLast((l) => l.payload?.type === "user_message")?.timestamp ?? facts.asked;
    // It is the first line, which a long transcript's tail no longer holds.
    if (facts.reply !== undefined) facts.cwd ||= (typed.find((l) => l.type === "session_meta") ?? ((await firstLine(c.file)) as CodexLine | undefined))?.payload?.cwd;
  }
  // Only a reply that reading the conversation still reaches: it reads the end of the file.
  if (!(facts.reply! >= c.size - TAIL_BYTES)) return { about: null, facts };
  const title = c.kind === "claude" ? facts.aiTitle ?? facts.summary : undefined;
  const about = {
    ...c,
    title: title || (facts.first ?? (c.kind === "claude" ? "Claude Code" : "Codex")),
    place: placeOf(facts.cwd),
    path: pathOf(facts.cwd),
    askedAt: Date.parse(facts.asked ?? "") || 0,
  };
  return { about, facts };
}

export async function replies(c: TranscriptConversation, limit = 30): Promise<Reply[]> {
  const { lines, places, mtime } = await tail(c.file);
  const all = c.kind === "claude" ? claudeReplies(lines as ClaudeLine[], mtime, c.id, places) : codexReplies(lines as CodexLine[], mtime, c.id, places);
  return all.slice(-limit);
}

export const testing = { claudeReplies, codexReplies, claudePrompt };
