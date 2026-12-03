// Reads Instagram export zips or folders into one local SQLite database.
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";

export const DATA_DIR = join(homedir(), ".config", "leftonread");
export const DEFAULT_DB = join(DATA_DIR, "data.db");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  is_group INTEGER NOT NULL,
  participants TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  ts INTEGER NOT NULL,
  content TEXT NOT NULL,
  kind TEXT NOT NULL,
  link TEXT,
  caption TEXT,
  creator TEXT,
  reel TEXT,
  call_seconds INTEGER,
  UNIQUE (chat_id, ts, sender, content)
);
CREATE INDEX IF NOT EXISTS messages_chat_ts ON messages (chat_id, ts);
CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL,
  actor TEXT NOT NULL,
  emoji TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reactions_message ON reactions (message_id);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS saved (code TEXT PRIMARY KEY, link TEXT NOT NULL, creator TEXT, ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS captions (code TEXT PRIMARY KEY, caption TEXT NOT NULL, ok INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS categories (code TEXT PRIMARY KEY, category TEXT NOT NULL);
`;

export function openDb(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  // Databases made before 0.4.0 have no call lengths. Running ingest again fills them in.
  const columns = db.prepare("PRAGMA table_info(messages)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "call_seconds")) db.exec("ALTER TABLE messages ADD COLUMN call_seconds INTEGER");
  return db;
}

// Meta writes each UTF-8 byte as its own \u00XX character ("Ã©" instead of "é").
// Any character above 0xFF means the string is already real Unicode.
export function fixMojibake(s: string): string {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0xff) return s;
  }
  return Buffer.from(s, "latin1").toString("utf8");
}

const REEL_RE = /instagram\.com\/reels?\/([A-Za-z0-9_-]+)/;
const POST_RE = /instagram\.com\/(?:p|reels?|tv)\/([A-Za-z0-9_-]+)/;
const SYSTEM_RE =
  /^(Reacted .+ to your message|Liked a message|.+ sent an attachment\.|.+ (changed|named) the group|.+ added .+ to the group|.+ left the group|.+ (started|ended) (a )?(video|audio) chat|.+ missed (a|an) (video|audio) (call|chat))/;

export function reelCode(link: string): string | null {
  const match = REEL_RE.exec(link);
  return match ? match[1] : null;
}

type RawMessage = {
  sender_name?: string;
  timestamp_ms?: number;
  content?: string;
  share?: { link?: string; share_text?: string; original_content_owner?: string };
  photos?: { uri?: string }[];
  videos?: unknown[];
  audio_files?: unknown[];
  call_duration?: number;
  reactions?: { reaction: string; actor: string }[];
};

export function kindOf(m: RawMessage): string {
  if (m.share) {
    if (m.share.link && reelCode(m.share.link)) return "reel";
    return "share";
  }
  if (m.photos) return "photo";
  if (m.videos) return "video";
  if (m.audio_files) return "audio";
  if (m.call_duration !== undefined) return "call";
  const content = m.content ?? "";
  if (content === "") return "other";
  if (SYSTEM_RE.test(content)) return "system";
  return "text";
}

// Finds every message_N.json under an inbox folder, without following symlinks.
function findMessageFiles(root: string): string[] {
  const found: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && /^message_\d+\.json$/.test(entry.name) && basename(dirname(dirname(full))) === "inbox") {
        found.push(full);
      }
    }
  }
  return found.sort();
}

const MESSAGES_GLOB = "*/messages/inbox/*/message_*.json";
const SAVED_GLOB = "*/saved/saved_posts.json";

// Extracts the given paths or globs from a zip. Returns false when none of them were in it.
export function extractZip(zip: string, into: string, patterns: string[]): boolean {
  const isWindows = process.platform === "win32";
  const result = isWindows
    ? spawnSync("tar", ["-xf", zip, "-C", into, ...patterns], { encoding: "utf8" })
    : spawnSync("unzip", ["-qo", zip, ...patterns, "-d", into], { encoding: "utf8" });
  if (result.error) {
    throw new Error(`${isWindows ? "tar" : "unzip"} is needed to read zip files. Install it, or extract the zip and pass the folder.`);
  }
  // unzip exits 11 when a pattern matched nothing; tar exits 1.
  if (result.status === 11 || (isWindows && result.status === 1)) return false;
  if (result.status !== 0) throw new Error(`could not unzip ${zip}: ${result.stderr.trim()}`);
  return true;
}

// Saved posts arrive as {title: creator, string_map_data: {"Saved on": {href, timestamp}}}.
// Meta reshuffles this file often, so walk it and take every post link with a timestamp.
export function parseSaved(json: unknown): { code: string; link: string; creator: string | null; ts: number }[] {
  const found: { code: string; link: string; creator: string | null; ts: number }[] = [];
  function walk(node: unknown, creator: string | null): void {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, creator);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const owner = typeof obj.title === "string" && obj.title !== "" ? obj.title : creator;
    if (typeof obj.href === "string" && typeof obj.timestamp === "number") {
      const match = POST_RE.exec(obj.href);
      // Saved timestamps are in seconds, message timestamps in milliseconds.
      if (match) found.push({ code: match[1], link: obj.href, creator: owner, ts: obj.timestamp * 1000 });
    }
    for (const key in obj) walk(obj[key], owner);
  }
  walk(json, null);
  return found;
}

function findSavedFiles(root: string): string[] {
  const found: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name === "saved_posts.json" && basename(dir) === "saved") found.push(full);
    }
  }
  return found;
}

export type IngestSummary = {
  db: string;
  files: number;
  chats: number;
  messages: number;
  added: number;
  reels: number;
  saved: number;
  owner: string | null;
};

export function ingest(inputs: string[], dbPath: string): IngestSummary {
  const temp = mkdtempSync(join(tmpdir(), "leftonread-"));
  const db = openDb(dbPath);
  try {
    const files: string[] = [];
    const savedFiles: string[] = [];
    for (const input of inputs) {
      let stat;
      try {
        stat = statSync(input);
      } catch {
        throw new Error(`no such file or folder: ${input}`);
      }
      let root = input;
      if (!stat.isDirectory()) {
        root = join(temp, String(files.length) + "-" + basename(input));
        mkdirSync(root);
        extractZip(input, root, [MESSAGES_GLOB]);
        extractZip(input, root, [SAVED_GLOB]);
      }
      files.push(...findMessageFiles(root));
      savedFiles.push(...findSavedFiles(root));
    }
    if (files.length === 0) {
      throw new Error("found no messages/inbox/*/message_N.json files. Request the export with Messages ticked, in JSON format.");
    }

    const insertChat = db.prepare(
      "INSERT INTO chats (id, title, is_group, participants) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET title = excluded.title, is_group = excluded.is_group, participants = excluded.participants",
    );
    const insertMessage = db.prepare(
      "INSERT OR IGNORE INTO messages (chat_id, sender, ts, content, kind, link, caption, creator, reel, call_seconds) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const setCall = db.prepare("UPDATE messages SET call_seconds = ? WHERE chat_id = ? AND ts = ? AND sender = ? AND content = ?");
    const insertReaction = db.prepare("INSERT INTO reactions (message_id, actor, emoji) VALUES (?, ?, ?)");

    let added = 0;
    db.exec("BEGIN");
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const thread = JSON.parse(text, (_key, value) => (typeof value === "string" ? fixMojibake(value) : value));
      const chatId = basename(dirname(file));
      const participants: string[] = (thread.participants ?? []).map((p: { name: string }) => p.name);
      insertChat.run(chatId, thread.title ?? chatId, participants.length > 2 ? 1 : 0, JSON.stringify(participants));

      for (const m of (thread.messages ?? []) as RawMessage[]) {
        if (!m.sender_name || !m.timestamp_ms) continue;
        // Photos keep the path of their first file inside the export, for keepsake.
        const link = m.share?.link ?? m.photos?.[0]?.uri ?? null;
        const result = insertMessage.run(
          chatId,
          m.sender_name,
          m.timestamp_ms,
          m.content ?? "",
          kindOf(m),
          link,
          m.share?.share_text ?? null,
          m.share?.original_content_owner ?? null,
          m.share?.link ? reelCode(m.share.link) : null,
          m.call_duration ?? null,
        );
        // A message already stored (from an earlier ingest or another zip part) keeps its reactions.
        // A call stored before call lengths were kept gets its length now.
        if (result.changes === 0) {
          if (m.call_duration !== undefined) setCall.run(m.call_duration, chatId, m.timestamp_ms, m.sender_name, m.content ?? "");
          continue;
        }
        added++;
        for (const r of m.reactions ?? []) {
          insertReaction.run(result.lastInsertRowid, r.actor, r.reaction);
        }
      }
    }
    const insertSaved = db.prepare("INSERT OR IGNORE INTO saved (code, link, creator, ts) VALUES (?, ?, ?, ?)");
    for (const file of savedFiles) {
      const json = JSON.parse(readFileSync(file, "utf8"), (_key, value) => (typeof value === "string" ? fixMojibake(value) : value));
      for (const post of parseSaved(json)) insertSaved.run(post.code, post.link, post.creator, post.ts);
    }
    // Keepsake pulls DM photos straight from the export later, so remember where it was.
    const sources = new Set(getSources(db));
    for (const input of inputs) sources.add(resolve(input));
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('sources', ?)").run(JSON.stringify([...sources]));
    db.exec("COMMIT");

    const owner = detectOwner(db);
    if (owner) db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('owner', ?)").run(owner);

    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    return {
      db: dbPath,
      files: files.length,
      chats: count("SELECT COUNT(*) AS n FROM chats"),
      messages: count("SELECT COUNT(*) AS n FROM messages"),
      added,
      reels: count("SELECT COUNT(*) AS n FROM messages WHERE kind = 'reel'"),
      saved: count("SELECT COUNT(*) AS n FROM saved"),
      owner,
    };
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
}

// The export never names its owner directly. Meta words the owner's own attachments
// as "You sent an attachment.", and the owner is also the one person in every chat.
function detectOwner(db: DatabaseSync): string | null {
  const fromAttachments = db
    .prepare("SELECT sender, COUNT(*) AS n FROM messages WHERE content = 'You sent an attachment.' GROUP BY sender ORDER BY n DESC LIMIT 1")
    .get() as { sender: string } | undefined;
  if (fromAttachments) return fromAttachments.sender;

  const seen = new Map<string, number>();
  for (const row of db.prepare("SELECT participants FROM chats").all() as { participants: string }[]) {
    for (const name of JSON.parse(row.participants) as string[]) {
      seen.set(name, (seen.get(name) ?? 0) + 1);
    }
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [name, n] of seen) {
    if (n > bestCount) {
      best = name;
      bestCount = n;
    }
  }
  return best;
}

export function getOwner(db: DatabaseSync): string {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'owner'").get() as { value: string } | undefined;
  if (!row) throw new Error("could not tell whose export this is. Run ingest again.");
  return row.value;
}

export function getSources(db: DatabaseSync): string[] {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'sources'").get() as { value: string } | undefined;
  return row ? JSON.parse(row.value) : [];
}
