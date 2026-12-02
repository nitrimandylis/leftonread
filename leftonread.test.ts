// Runs the whole pipeline on a small synthetic export. Never real data.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixMojibake, ingest, openDb } from "./ingest.ts";
import { buildWrapped, longestStreak } from "./wrapped.ts";
import { buildReels, isLaugh } from "./reels.ts";

// Meta's encoding: every UTF-8 byte written as its own character.
function mojibake(s: string): string {
  return Buffer.from(s, "utf8").toString("latin1");
}

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(2026, 2, 1, 20, 0).getTime(); // 1 March 2026, 20:00 local

function writeChat(root: string, id: string, participants: string[], messages: object[]): void {
  const dir = join(root, "your_instagram_activity", "messages", "inbox", id);
  mkdirSync(dir, { recursive: true });
  const thread = { participants: participants.map((name) => ({ name })), title: participants[1], messages: [...messages].reverse() };
  writeFileSync(join(dir, "message_1.json"), JSON.stringify(thread));
}

function reel(sender: string, ts: number, code: string, caption: string, reactions: object[] = []) {
  return {
    sender_name: sender,
    timestamp_ms: ts,
    content: sender === "Alex Me" ? "You sent an attachment." : `${sender} sent an attachment.`,
    share: { link: `https://www.instagram.com/reel/${code}/?id=1`, share_text: mojibake(caption), original_content_owner: "funnyguy" },
    reactions,
  };
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "lor-fixture-"));
  writeChat(root, "maria_1", ["Alex Me", "Maria Papadopoulou"], [
    { sender_name: "Alex Me", timestamp_ms: T0, content: "kalispera" },
    { sender_name: "Maria Papadopoulou", timestamp_ms: T0 + 2 * 60000, content: mojibake("γεια σου 😊") },
    reel("Alex Me", T0 + 5 * 60000, "AAA", "cat falls off table 😂", [{ reaction: mojibake("😂"), actor: "Maria Papadopoulou" }]),
    { sender_name: "Maria Papadopoulou", timestamp_ms: T0 + 10 * 60000, content: "HAHAHAHA" },
    { sender_name: "Maria Papadopoulou", timestamp_ms: T0 + DAY, content: "morning" },
    { sender_name: "Alex Me", timestamp_ms: T0 + DAY + 4 * 60000, content: "morning" },
    { sender_name: "Alex Me", timestamp_ms: T0 + 2 * DAY, content: "day three" },
    { sender_name: "Alex Me", timestamp_ms: T0 + 5 * DAY, content: "gap" },
    ...[1, 2, 3, 4, 5].map((i) => ({ sender_name: "Maria Papadopoulou", timestamp_ms: T0 + 5 * DAY + i * 1000, content: "blorp" })),
  ]);
  writeChat(root, "nikos_2", ["Alex Me", "Nikos K"], [
    reel("Nikos K", T0 + 3 * DAY, "AAA", "cat falls off table 😂"),
    reel("Nikos K", T0 + 3 * DAY + 1000, "BBB", "boring reel"),
    { sender_name: "Alex Me", timestamp_ms: T0 + 3 * DAY + 2000, content: "Reacted 😂 to your message" },
  ]);
  return root;
}

test("fixes Meta's mojibake and leaves real Unicode alone", () => {
  expect(fixMojibake(mojibake("καλημέρα 💀"))).toBe("καλημέρα 💀");
  expect(fixMojibake("already fine 💀")).toBe("already fine 💀");
});

test("longest streak counts consecutive local days", () => {
  expect(longestStreak([T0, T0 + DAY, T0 + 2 * DAY, T0 + 5 * DAY]).days).toBe(3);
  expect(longestStreak([]).days).toBe(0);
});

test("laugh detection covers English and Greek", () => {
  for (const s of ["HAHAHA", "χαχαχα", "xaxaxa", "lmaooo", "💀", "lol"]) expect(isLaugh(s)).toBe(true);
  for (const s of ["hello", "ha", "school"]) expect(isLaugh(s)).toBe(false);
});

test("ingest, wrapped and reels on a synthetic export", () => {
  const root = fixture();
  const dbPath = join(root, "data.db");

  const summary = ingest([root], dbPath);
  expect(summary.owner).toBe("Alex Me");
  expect(summary.chats).toBe(2);
  expect(summary.reels).toBe(3);
  // A second ingest of the same export adds nothing.
  expect(ingest([root], dbPath).added).toBe(0);

  const db = openDb(dbPath);
  const { overview, chats } = buildWrapped(db, false);
  const maria = chats.find((c) => c.id === "maria_1")!;
  expect(maria.them).toBe("Maria");
  expect(maria.sent).toEqual({ me: 5, them: 8 });
  expect(maria.starts).toEqual({ me: 3, them: 1 }); // day 1 you, day 2 Maria, day 3 you, day 6 you
  expect(maria.replyMinutes.them).toBe(2);
  expect(maria.streak.days).toBe(3);
  expect(maria.words.map((w) => w.word)).toContain("blorp");
  expect(maria.reels).toEqual({ me: 1, them: 0 });
  expect(maria.reactions.them).toEqual({ count: 1, top: "😂" });
  expect(overview.reelsSent).toBe(1);
  expect(overview.reelsReceived).toBe(2);
  // The "Reacted ... to your message" notice is not a message.
  expect(chats.find((c) => c.id === "nikos_2")!.total).toBe(2);

  expect(buildWrapped(db, true).chats.every((c) => c.them === "them")).toBe(true);

  const reels = buildReels(db, false);
  expect(reels[0].code).toBe("AAA");
  expect(reels[0].caption).toBe("cat falls off table 😂");
  expect(reels[0].laughs).toBe(1);
  expect(reels[0].chats).toEqual(["Maria", "Nikos"]);
  expect(reels[0].from).toBe("You");
  expect(reels[0].score).toBe(3 + 2 + 1.5);
  db.close();
});
