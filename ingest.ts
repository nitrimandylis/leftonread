// Reads Instagram export zips or folders into one local SQLite database.
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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
`;

export function openDb(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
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
  photos?: unknown[];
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

function extractZip(zip: string, into: string): void {
  const pattern = "*/messages/inbox/*/message_*.json";
  const isWindows = process.platform === "win32";
  const result = isWindows
    ? spawnSync("tar", ["-xf", zip, "-C", into, pattern], { encoding: "utf8" })
    : spawnSync("unzip", ["-qo", zip, pattern, "-d", into], { encoding: "utf8" });
  if (result.error) {
    throw new Error(`${isWindows ? "tar" : "unzip"} is needed to read zip files. Install it, or extract the zip and pass the folder.`);
  }
  // unzip exits 11 when nothing matched the pattern: not a messages export.
  if (result.status === 11) throw new Error(`${zip} has no messages in it. Request the export with Messages ticked, in JSON format.`);
  if (result.status !== 0) throw new Error(`could not unzip ${zip}: ${result.stderr.trim()}`);
}

export type IngestSummary = {
  db: string;
  files: number;
  chats: number;
  messages: number;
  added: number;
  reels: number;
  owner: string | null;
};

export function ingest(inputs: string[], dbPath: string): IngestSummary {
  const temp = mkdtempSync(join(tmpdir(), "leftonread-"));
  const db = openDb(dbPath);
  try {
    const files: string[] = [];
    for (const input of inputs) {
      let stat;
      try {
        stat = statSync(input);
      } catch {
        throw new Error(`no such file or folder: ${input}`);
      }
      if (stat.isDirectory()) {
        files.push(...findMessageFiles(input));
      } else {
        const into = join(temp, String(files.length) + "-" + basename(input));
        mkdirSync(into);
        extractZip(input, into);
        files.push(...findMessageFiles(into));
      }
    }
    if (files.length === 0) throw new Error("found no messages/inbox/*/message_N.json files in the input.");

    const insertChat = db.prepare(
      "INSERT INTO chats (id, title, is_group, participants) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET title = excluded.title, is_group = excluded.is_group, participants = excluded.participants",
    );
    const insertMessage = db.prepare(
      "INSERT OR IGNORE INTO messages (chat_id, sender, ts, content, kind, link, caption, creator, reel) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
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
        const link = m.share?.link ?? null;
        const result = insertMessage.run(
          chatId,
          m.sender_name,
          m.timestamp_ms,
          m.content ?? "",
          kindOf(m),
          link,
          m.share?.share_text ?? null,
          m.share?.original_content_owner ?? null,
          link ? reelCode(link) : null,
        );
        // A message already stored (from an earlier ingest or another zip part) keeps its reactions.
        if (result.changes === 0) continue;
        added++;
        for (const r of m.reactions ?? []) {
          insertReaction.run(result.lastInsertRowid, r.actor, r.reaction);
        }
      }
    }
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
