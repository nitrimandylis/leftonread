// Runs the whole pipeline on a small synthetic export. Never real data.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixMojibake, ingest, openDb, parseSaved } from "./ingest.ts";
import { backlogHtml, buildBacklog, ruleCategory } from "./backlog.ts";
import { buildTaste, introductions, tasteHtml } from "./taste.ts";
import { buildKeepsake, keepsakeHtml } from "./keepsake.ts";
import { buildWrapped, longestStreak, wrappedHtml } from "./wrapped.ts";
import { buildReels, isLaugh, reelsHtml } from "./reels.ts";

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
    { sender_name: "Nikos K", timestamp_ms: T0 + 3 * DAY + 1500, content: "Nikos K started a video chat", call_duration: 125 },
    { sender_name: "Alex Me", timestamp_ms: T0 + 3 * DAY + 2000, content: "Reacted 😂 to your message" },
  ]);
  // Three participants make it a group.
  writeChat(root, "crew_3", ["Alex Me", "Dora V", "Petros L"], [
    { sender_name: "Dora V", timestamp_ms: T0 + 7 * DAY, content: "who is coming", reactions: [{ reaction: "👍", actor: "Petros L" }, { reaction: "👍", actor: "Alex Me" }] },
    { sender_name: "Petros L", timestamp_ms: T0 + 7 * DAY + 60000, content: "me" },
    { sender_name: "Dora V", timestamp_ms: T0 + 7 * DAY + 120000, content: "ok" },
    { sender_name: "Alex Me", timestamp_ms: T0 + 7 * DAY + 180000, content: "also me" },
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
  expect(summary.chats).toBe(3);
  expect(summary.reels).toBe(3);
  // A second ingest of the same export adds nothing.
  expect(ingest([root], dbPath).added).toBe(0);

  const db = openDb(dbPath);
  const { overview, chats } = buildWrapped(db, false);
  const maria = chats.find((c) => c.id === "maria_1")!;
  expect(maria.them).toBe("Maria");
  expect(maria.sent).toEqual({ me: 5, them: 8 });
  expect(maria.starts).toEqual({ me: 3, them: 1 }); // day 1 you, day 2 Maria, day 3 you, day 6 you
  // Maria answered two of your openers, after 2 minutes and after 1 second. You answered hers after 4 minutes.
  expect(maria.replyMinutes.them).toBe(1);
  expect(maria.replyMinutes.me).toBe(4);
  expect(maria.streak.days).toBe(3);
  expect(maria.words.map((w) => w.word)).toContain("blorp");
  expect(maria.reels).toEqual({ me: 1, them: 0 });
  expect(maria.reactions.them).toEqual({ count: 1, top: "😂" });
  // Maria had the last word on day 1, you on days 2 and 3. Day 3 got no reply at all.
  expect(maria.ends).toEqual({ me: 2, them: 1 });
  expect(maria.leftOnRead).toEqual({ me: 1, them: 0 });
  expect(maria.doubleTexts).toEqual({ me: 2, them: 1 });
  expect(maria.busiest).toEqual({ day: "2026-03-06", count: 6, usual: 3 });
  expect(maria.silence).toEqual({ days: 3, from: "2026-03-03", to: "2026-03-06", brokenBy: "you" });
  expect(maria.wordsPerText).toEqual({ me: 1, them: 1 });
  expect(overview.reelsSent).toBe(1);
  expect(overview.reelsReceived).toBe(2);
  // The "Reacted ... to your message" notice is not a message.
  const nikos = chats.find((c) => c.id === "nikos_2")!;
  expect(nikos.total).toBe(3);
  expect(nikos.calls).toEqual({ count: 1, seconds: 125, longest: 125 });

  // A group gets stats too, with one row per person.
  const crew = chats.find((c) => c.id === "crew_3")!;
  expect(crew.isGroup).toBe(true);
  expect(crew.members.map((m) => [m.name, m.sent])).toEqual([["Dora", 2], ["Petros", 1], ["you", 1]]);
  expect(crew.members[0].starts).toBe(1);
  expect(crew.topMessage).toEqual({ text: "who is coming", from: "Dora", reactions: 2 });

  // A database from before call lengths were kept gets them on the next ingest.
  db.exec("UPDATE messages SET call_seconds = NULL");
  ingest([root], dbPath);
  expect(buildWrapped(db, false).chats.find((c) => c.id === "nikos_2")!.calls.seconds).toBe(125);

  const anon = buildWrapped(db, true).chats;
  expect(anon.filter((c) => !c.isGroup).every((c) => c.them === "them")).toBe(true);
  expect(anon.find((c) => c.isGroup)!.members.map((m) => m.name)).toEqual(["person 1", "person 2", "you"]);
  expect(anon.find((c) => c.isGroup)!.topMessage).toBe(null);

  const reels = buildReels(db, false);
  expect(reels[0].code).toBe("AAA");
  expect(reels[0].caption).toBe("cat falls off table 😂");
  expect(reels[0].laughs).toBe(1);
  expect(reels[0].chats).toEqual(["Maria", "Nikos"]);
  expect(reels[0].from).toBe("You");
  expect(reels[0].score).toBe(3 + 2 + 1.5);
  db.close();
});

test("backlog rules place real posts and leave jokes alone", () => {
  expect(ruleCategory("Chocolate chip cookies 🍪 Ingredients: 2 cups flour")).toBe("recipe");
  expect(ruleCategory("Η καλύτερη ταβέρνα στην Πλάκα 📍 Αθήνα")).toBe("place");
  expect(ruleCategory("Κλειστός ο σταθμός Σύνταγμα")).toBe(null); // not a recipe
  expect(ruleCategory("me at the gym 😂 #gym #recipe")).toBe(null);
  expect(ruleCategory("a cat")).toBe(null);
});

test("saved posts parse from Meta's nested format", () => {
  const json = { saved_saved_media: [{ title: "chef.anna", string_map_data: { "Saved on": { href: "https://www.instagram.com/p/XYZ123/", timestamp: 1700000000 } } }] };
  expect(parseSaved(json)).toEqual([{ code: "XYZ123", link: "https://www.instagram.com/p/XYZ123/", creator: "chef.anna", ts: 1700000000000 }]);
});

test("introductions credit whoever sent a creator first, if it took", () => {
  const members = new Map([["dm", ["Me", "Maria"]]]);
  const shares = [
    { chat: "dm", sender: "Maria", ts: 1, creator: "cats" },
    { chat: "dm", sender: "Me", ts: 2, creator: "cats" }, // Maria got me into cats
    { chat: "dm", sender: "Me", ts: 3, creator: "dogs" }, // Maria never sends dogs back
  ];
  const intro = introductions(shares, members);
  expect(intro.get("Me")!.get("cats")).toBe("Maria");
  expect(intro.get("Maria")?.has("dogs")).toBe(false);
});

test("keepsake finds firsts, landed moments and inside jokes", () => {
  const root = fixture();
  const dbPath = join(root, "data.db");
  ingest([root], dbPath);
  const db = openDb(dbPath);
  const keepsake = buildKeepsake(db, "maria_1", false, join(root, "media"));
  const chapter = (id: string) => keepsake.chapters.find((c) => c.id === id)!;
  expect(keepsake.title).toBe("You & Maria");
  expect(chapter("firsts").moments.map((m) => m.title)).toEqual(["The very first message", "The first reel"]);
  expect(chapter("moments").moments[0].lines[0].text).toBe("sent a reel: cat falls off table 😂"); // 😂 reaction + HAHAHAHA
  expect(chapter("jokes").moments[0].title).toBe("“blorp” is born");
  db.close();
});

// A stand-in for anything the browser gives a page: every property exists, every call works,
// looping over it does nothing, and in arithmetic it counts as 0.
function anything(): any {
  return new Proxy(function () {}, {
    get(_target, key) {
      if (key === Symbol.toPrimitive) return () => 0;
      if (key === Symbol.iterator) return () => [][Symbol.iterator]();
      return anything();
    },
    apply: () => anything(),
    construct: () => anything(),
    set: () => true,
  });
}

// Runs a generated page's script from top to bottom against the stand-in browser.
// It cannot tell whether the page looks right. It does throw on a typo, a renamed function
// or a field the page expects and the data does not have.
function runPage(html: string, hash: string): void {
  const data = /<script id="data" type="application\/json">(.*?)<\/script>/s.exec(html)![1];
  const code = /<script>(.*)<\/script>/s.exec(html)![1];
  const document = {
    getElementById: (id: string) => (id === "data" ? { textContent: data } : anything()),
    createElement: () => anything(),
    body: anything(),
  };
  const localStorage = { getItem: () => null, setItem: () => {} };
  const run = new Function("document", "window", "location", "localStorage", "IntersectionObserver", "URL", code);
  run(document, anything(), { hash }, localStorage, anything(), anything());
}

test("every page's script runs without an error", () => {
  const root = fixture();
  const dbPath = join(root, "data.db");
  ingest([root], dbPath);
  const db = openDb(dbPath);

  const wrapped = buildWrapped(db, false);
  const html = wrappedHtml({ ...wrapped, initial: null });
  runPage(html, ""); // the overview
  for (const chat of wrapped.chats) runPage(html, "#chat=" + encodeURIComponent(chat.id)); // every slide of every chat

  runPage(reelsHtml(buildReels(db, false)), "");
  runPage(tasteHtml(buildTaste(db, false)), "");
  runPage(keepsakeHtml(buildKeepsake(db, "maria_1", false, join(root, "media"))), "");
  runPage(backlogHtml(buildBacklog(db, false, { llm: false, log: () => {} }).items), "");

  // The check itself works: a page that calls a function that does not exist fails.
  expect(() => runPage(html.replace("route();", "rout();"), "")).toThrow();
  db.close();
});
