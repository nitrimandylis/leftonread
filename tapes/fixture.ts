// Builds a fake Instagram export for the README still. Deterministic: same seed, same export.
// Usage: bun tapes/fixture.ts <out-dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.argv[2];
if (!out) {
  console.error("usage: bun tapes/fixture.ts <out-dir>");
  process.exit(2);
}

// Small seeded random generator so the fixture never changes between renders.
let seed = 42;
function random(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
function pick<T>(items: T[]): T {
  return items[Math.floor(random() * items.length)];
}

const ME = "Alex Rivera";
const LINES = [
  "ok but hear me out", "nooo", "omw", "did you see this", "lmaooo", "HAHAHAHA", "wait what",
  "sleep is for the weak", "tomorrow?", "yes", "I'm outside", "that's so real", "χαχαχαχα", "send it",
];
// Only the Maria chat uses these, so they show up as "words only you two use".
const INSIDE_JOKES = ["blorp", "blorp", "the blorp lives", "κουλουράκι", "κουλουράκι emergency", "gremlin hours again", "gremlin hours"];
const CAPTIONS = [
  "cat discovers the concept of stairs", "pov: the group project", "this dog has a better skincare routine than me",
  "when the wifi drops mid ranked", "nobody: me at 2am", "the pigeon is the main character now",
  "rating every bakery in the city", "how to fold a fitted sheet (lies)",
];
const LAUGHS = ["HAHAHAHA", "lmaooo", "💀", "χαχαχαχα", "I'm crying"];
const REACTIONS = ["😂", "😂", "💀", "❤️", "😭"];

// Meta's encoding: every UTF-8 byte written as its own character.
const mojibake = (s: string) => Buffer.from(s, "utf8").toString("latin1");

type Message = Record<string, unknown>;

function chat(friend: string, intensity: number, lines: string[]): Message[] {
  const messages: Message[] = [];
  const start = new Date(2026, 0, 5).getTime();
  for (let day = 0; day < 320; day++) {
    if (random() > intensity) continue;
    const conversations = 1 + Math.floor(random() * 3);
    for (let c = 0; c < conversations; c++) {
      // Most conversations land late in the evening.
      const hour = random() < 0.6 ? 21 + Math.floor(random() * 3) : 9 + Math.floor(random() * 12);
      let ts = start + day * 86400000 + hour * 3600000 + Math.floor(random() * 3600000);
      let sender = random() < 0.68 ? ME : friend;
      const length = 4 + Math.floor(random() * 26);
      for (let i = 0; i < length; i++) {
        if (random() < 0.08) {
          const code = "REEL" + Math.floor(random() * 120);
          const reel: Message = {
            sender_name: sender,
            timestamp_ms: ts,
            content: sender === ME ? "You sent an attachment." : `${friend} sent an attachment.`,
            share: { link: `https://www.instagram.com/reel/${code}/`, share_text: pick(CAPTIONS), original_content_owner: "fixture.creator" },
          };
          const other = sender === ME ? friend : ME;
          if (random() < 0.3) reel.reactions = [{ reaction: pick(REACTIONS), actor: other }];
          messages.push(reel);
          if (random() < 0.4) {
            ts += 20000 + Math.floor(random() * 60000);
            messages.push({ sender_name: other, timestamp_ms: ts, content: pick(LAUGHS) });
          }
        } else {
          messages.push({ sender_name: sender, timestamp_ms: ts, content: pick(lines) });
        }
        ts += 5000 + Math.floor(random() * 240000);
        if (random() < 0.7) sender = sender === ME ? friend : ME;
      }
    }
  }
  return messages;
}

function writeChat(id: string, friend: string, intensity: number, lines: string[]): void {
  const dir = join(out, "your_instagram_activity", "messages", "inbox", id);
  mkdirSync(dir, { recursive: true });
  const thread = {
    participants: [{ name: friend }, { name: ME }],
    title: friend,
    messages: chat(friend, intensity, lines).reverse(),
  };
  const json = JSON.stringify(thread, (_key, value) => (typeof value === "string" ? mojibake(value) : value));
  writeFileSync(join(dir, "message_1.json"), json);
}

writeChat("marialopez_1001", "Maria Lopez", 0.95, [...LINES, ...INSIDE_JOKES]);
writeChat("samokafor_1002", "Sam Okafor", 0.4, LINES);
writeChat("jordanlee_1003", "Jordan Lee", 0.15, LINES);
