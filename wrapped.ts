// Per-chat Wrapped: stats for every one-to-one chat, plus an account overview.
import type { DatabaseSync } from "node:sqlite";
import { getOwner } from "./ingest.ts";
import { firstName, page } from "./page.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CONVERSATION_GAP = 6 * HOUR; // a message after this much silence starts a new conversation
const SPOKEN = new Set(["text", "reel", "share", "photo", "video", "audio", "call"]);

export type Msg = { id: number; chat_id: string; sender: string; ts: number; content: string; kind: string; call_seconds: number | null };
export type Reaction = { chat_id: string; message_id: number; actor: string; emoji: string };
type Side = { me: number; them: number };
// One person's tallies in a chat. Group slides rank people by these.
export type Member = { name: string; sent: number; starts: number; ends: number; reels: number; reactions: number; emoji: string | null };

export type ChatStats = {
  id: string;
  them: string; // the other person's first name, or the group's title
  isGroup: boolean;
  members: Member[]; // busiest first, you included as "you"
  since: string;
  until: string;
  total: number;
  sent: Side;
  starts: Side;
  replyMinutes: { me: number | null; them: number | null };
  peakHour: number;
  hours: number[];
  months: { month: string; me: number; them: number }[]; // "2026-03", oldest first
  streak: { days: number; from: string | null; to: string | null };
  words: { word: string; count: number }[];
  reels: Side;
  reactions: { me: { count: number; top: string | null }; them: { count: number; top: string | null } };
  ends: Side; // who sent the last message before each silence
  leftOnRead: Side; // me: conversations you started that got no reply and no reaction
  doubleTexts: Side; // texting again an hour or more after your own message, with no reply in between
  night: Side; // messages sent between 00:00 and 05:00
  wordsPerText: { me: number | null; them: number | null }; // median words in a text message
  media: { photos: Side; videos: Side; voice: Side };
  busiest: { day: string; count: number; usual: number } | null; // usual is the median for a day with any messages
  silence: { days: number; from: string; to: string; brokenBy: string } | null; // null when under a day
  calls: { count: number; seconds: number; longest: number }; // answered calls only
  topMessage: { text: string; from: string; reactions: number } | null; // a text with 2+ reactions, so groups only
};

function pad(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nextDayKey(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return dayKey(new Date(y, m - 1, d + 1).getTime());
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function longestStreak(timestamps: number[]): { days: number; from: string | null; to: string | null } {
  const days = [...new Set(timestamps.map(dayKey))].sort();
  if (days.length === 0) return { days: 0, from: null, to: null };
  let best = { days: 1, from: days[0], to: days[0] };
  let runStart = days[0];
  let runLength = 1;
  for (let i = 1; i < days.length; i++) {
    if (nextDayKey(days[i - 1]) === days[i]) {
      runLength++;
    } else {
      runStart = days[i];
      runLength = 1;
    }
    if (runLength > best.days) best = { days: runLength, from: runStart, to: days[i] };
  }
  return best;
}

function topEmoji(emojis: string[]): string | null {
  const counts = new Map<string, number>();
  for (const e of emojis) counts.set(e, (counts.get(e) ?? 0) + 1);
  let best: string | null = null;
  for (const [e, n] of counts) {
    if (best === null || n > counts.get(best)!) best = e;
  }
  return best;
}

export function tokenize(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  return words.filter((w) => w.length >= 3 && !/^\d+$/.test(w));
}

// messages must be one chat's, sorted by time. label turns a sender's full name into the name shown.
// In a group, "them" means everyone who is not you.
export function chatStats(
  id: string,
  them: string,
  isGroup: boolean,
  owner: string,
  label: (sender: string) => string,
  messages: Msg[],
  reactions: Reaction[],
  words: { word: string; count: number }[],
): ChatStats {
  const side = (sender: string): "me" | "them" => (sender === owner ? "me" : "them");
  const spoken = messages.filter((m) => SPOKEN.has(m.kind));

  const members = new Map<string, Member>();
  const member = (sender: string): Member => {
    if (!members.has(sender)) members.set(sender, { name: label(sender), sent: 0, starts: 0, ends: 0, reels: 0, reactions: 0, emoji: null });
    return members.get(sender)!;
  };
  // The message that opened the current conversation, until the other side answers it.
  let opener: Msg | null = null;
  // Who opened the current conversation, and whether anyone else has replied or reacted in it yet.
  let starter: string | null = null;
  let answered = false;

  // Reactions per message, and the messages someone other than their sender reacted to.
  const senderOf = new Map<number, string>();
  for (const m of spoken) senderOf.set(m.id, m.sender);
  const reactionCount = new Map<number, number>();
  const acknowledged = new Set<number>();
  for (const r of reactions) {
    reactionCount.set(r.message_id, (reactionCount.get(r.message_id) ?? 0) + 1);
    if (senderOf.get(r.message_id) !== r.actor) acknowledged.add(r.message_id);
  }

  const ends = { me: 0, them: 0 };
  const leftOnRead = { me: 0, them: 0 };
  const doubleTexts = { me: 0, them: 0 };
  const night = { me: 0, them: 0 };
  const lengths: { me: number[]; them: number[] } = { me: [], them: [] };
  const media = { photos: { me: 0, them: 0 }, videos: { me: 0, them: 0 }, voice: { me: 0, them: 0 } };
  const perDay = new Map<string, number>();
  const calls = { count: 0, seconds: 0, longest: 0 };
  let longestGap = 0;
  let silence: ChatStats["silence"] = null;
  let topMessage: ChatStats["topMessage"] = null;

  const sent = { me: 0, them: 0 };
  const starts = { me: 0, them: 0 };
  const reels = { me: 0, them: 0 };
  const lags: { me: number[]; them: number[] } = { me: [], them: [] };
  const hours = new Array(24).fill(0);
  const months = new Map<string, { month: string; me: number; them: number }>();

  for (let i = 0; i < spoken.length; i++) {
    const m = spoken[i];
    const who = side(m.sender);
    sent[who]++;
    member(m.sender).sent++;
    if (m.kind === "reel") {
      reels[who]++;
      member(m.sender).reels++;
    }
    if (m.kind === "photo") media.photos[who]++;
    if (m.kind === "video") media.videos[who]++;
    if (m.kind === "audio") media.voice[who]++;
    if (m.kind === "text") lengths[who].push(m.content.split(/\s+/).filter(Boolean).length);
    if (m.kind === "call" && m.call_seconds) {
      calls.count++;
      calls.seconds += m.call_seconds;
      calls.longest = Math.max(calls.longest, m.call_seconds);
    }
    const stars = reactionCount.get(m.id) ?? 0;
    if (m.kind === "text" && stars >= 2 && stars > (topMessage ? topMessage.reactions : 0)) {
      const text = m.content.length > 140 ? m.content.slice(0, 139) + "…" : m.content;
      topMessage = { text, from: label(m.sender), reactions: stars };
    }
    const hour = new Date(m.ts).getHours();
    hours[hour]++;
    if (hour < 5) night[who]++;
    perDay.set(dayKey(m.ts), (perDay.get(dayKey(m.ts)) ?? 0) + 1);
    const month = dayKey(m.ts).slice(0, 7);
    if (!months.has(month)) months.set(month, { month, me: 0, them: 0 });
    months.get(month)![who]++;

    const previous = spoken[i - 1];
    if (previous && m.ts - previous.ts > longestGap) {
      longestGap = m.ts - previous.ts;
      silence = { days: Math.floor(longestGap / DAY), from: dayKey(previous.ts), to: dayKey(m.ts), brokenBy: label(m.sender) };
    }
    if (previous && previous.sender === m.sender && m.ts - previous.ts >= HOUR) doubleTexts[who]++;
    if (!previous || m.ts - previous.ts >= CONVERSATION_GAP) {
      if (previous) {
        // The conversation before this one is over: someone had the last word, and maybe nobody answered.
        ends[side(previous.sender)]++;
        member(previous.sender).ends++;
        if (starter !== null && !answered) leftOnRead[side(starter)]++;
      }
      starts[who]++;
      member(m.sender).starts++;
      opener = m;
      starter = m.sender;
      answered = false;
    } else if (opener && side(opener.sender) !== who) {
      // Reply time is how long an opening message waited for its first answer.
      // Quick back-and-forth inside a conversation does not count.
      lags[who].push((m.ts - opener.ts) / 60000);
      opener = null;
    }
    if (m.sender !== starter || acknowledged.has(m.id)) answered = true;
  }
  if (longestGap < DAY) silence = null;
  let busiest: ChatStats["busiest"] = null;
  for (const [day, count] of perDay) {
    if (busiest === null || count > busiest.count) busiest = { day, count, usual: Math.round(median([...perDay.values()])!) };
  }

  const emojisBy = new Map<string, string[]>();
  for (const r of reactions) {
    member(r.actor).reactions++;
    if (!emojisBy.has(r.actor)) emojisBy.set(r.actor, []);
    emojisBy.get(r.actor)!.push(r.emoji);
  }
  for (const [actor, emojis] of emojisBy) member(actor).emoji = topEmoji(emojis);

  const peakHour = hours.indexOf(Math.max(...hours));
  const round = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
  const mine = reactions.filter((r) => r.actor === owner).map((r) => r.emoji);
  const theirs = reactions.filter((r) => r.actor !== owner).map((r) => r.emoji);

  return {
    id,
    them,
    isGroup,
    members: [...members.values()].sort((a, b) => b.sent - a.sent),
    since: spoken.length ? dayKey(spoken[0].ts) : "",
    until: spoken.length ? dayKey(spoken[spoken.length - 1].ts) : "",
    total: spoken.length,
    sent,
    starts,
    replyMinutes: { me: round(median(lags.me)), them: round(median(lags.them)) },
    peakHour,
    hours,
    months: [...months.values()],
    streak: longestStreak(spoken.map((m) => m.ts)),
    words,
    reels,
    reactions: {
      me: { count: mine.length, top: topEmoji(mine) },
      them: { count: theirs.length, top: topEmoji(theirs) },
    },
    ends,
    leftOnRead,
    doubleTexts,
    night,
    wordsPerText: { me: round(median(lengths.me)), them: round(median(lengths.them)) },
    media,
    busiest,
    silence,
    calls,
    topMessage,
  };
}

// Words this chat uses at least 5 times that the rest of the export uses at most twice.
// A share of uses is not enough: a chat that holds half the export would "own" ordinary words.
export function wordsOnlyHere(textByChat: Map<string, string[]>): Map<string, { word: string; count: number }[]> {
  const perChat = new Map<string, Map<string, number>>();
  const global = new Map<string, number>();
  for (const [chat, texts] of textByChat) {
    const counts = new Map<string, number>();
    for (const text of texts) {
      for (const word of tokenize(text)) {
        counts.set(word, (counts.get(word) ?? 0) + 1);
        global.set(word, (global.get(word) ?? 0) + 1);
      }
    }
    perChat.set(chat, counts);
  }
  const result = new Map<string, { word: string; count: number }[]>();
  for (const [chat, counts] of perChat) {
    const words: { word: string; count: number }[] = [];
    for (const [word, count] of counts) {
      const elsewhere = global.get(word)! - count;
      if (count >= 5 && elsewhere <= 2) words.push({ word, count });
    }
    words.sort((a, b) => b.count - a.count);
    result.set(chat, words.slice(0, 8));
  }
  return result;
}

export type Overview = {
  messages: number;
  chats: number;
  reelsSent: number;
  reelsReceived: number;
  list: { id: string; title: string; isGroup: boolean; total: number; mine: number }[];
};

export function buildWrapped(db: DatabaseSync, anon: boolean): { overview: Overview; chats: ChatStats[] } {
  const owner = getOwner(db);
  const chats = db.prepare("SELECT id, title, is_group, participants FROM chats").all() as {
    id: string;
    title: string;
    is_group: number;
    participants: string;
  }[];
  const messages = db.prepare("SELECT id, chat_id, sender, ts, content, kind, call_seconds FROM messages ORDER BY chat_id, ts").all() as Msg[];
  const reactions = db
    .prepare("SELECT m.chat_id AS chat_id, r.message_id AS message_id, r.actor AS actor, r.emoji AS emoji FROM reactions r JOIN messages m ON m.id = r.message_id")
    .all() as Reaction[];

  const byChat = new Map<string, Msg[]>();
  const textByChat = new Map<string, string[]>();
  for (const m of messages) {
    if (!byChat.has(m.chat_id)) {
      byChat.set(m.chat_id, []);
      textByChat.set(m.chat_id, []);
    }
    byChat.get(m.chat_id)!.push(m);
    if (m.kind === "text") textByChat.get(m.chat_id)!.push(m.content);
  }
  const reactionsByChat = new Map<string, Reaction[]>();
  for (const r of reactions) {
    if (!reactionsByChat.has(r.chat_id)) reactionsByChat.set(r.chat_id, []);
    reactionsByChat.get(r.chat_id)!.push(r);
  }
  const words = wordsOnlyHere(textByChat);

  const overview: Overview = { messages: 0, chats: chats.length, reelsSent: 0, reelsReceived: 0, list: [] };
  const stats: ChatStats[] = [];
  let anonNumber = 0;
  for (const chat of chats) {
    const chatMessages = byChat.get(chat.id) ?? [];
    const spoken = chatMessages.filter((m) => SPOKEN.has(m.kind));
    overview.messages += spoken.length;
    for (const m of spoken) {
      if (m.kind !== "reel") continue;
      if (m.sender === owner) overview.reelsSent++;
      else overview.reelsReceived++;
    }
    if (spoken.length === 0) continue;

    anonNumber++;
    const isGroup = chat.is_group === 1;
    const other = (JSON.parse(chat.participants) as string[]).find((name) => name !== owner) ?? chat.title;
    let title = isGroup ? chat.title : firstName(other);
    if (anon) title = isGroup ? `group ${anonNumber}` : `chat ${anonNumber}`;
    const mine = spoken.filter((m) => m.sender === owner).length;
    overview.list.push({ id: chat.id, title, isGroup, total: spoken.length, mine });

    // The name each sender is shown under: "you", a first name, or a stand-in with --anon.
    const labels = new Map<string, string>();
    const label = (sender: string): string => {
      if (sender === owner) return "you";
      if (!labels.has(sender)) {
        const stand = isGroup ? `person ${labels.size + 1}` : "them";
        labels.set(sender, anon ? stand : firstName(sender));
      }
      return labels.get(sender)!;
    };
    const them = isGroup ? title : label(other);
    const one = chatStats(chat.id, them, isGroup, owner, label, chatMessages, reactionsByChat.get(chat.id) ?? [], words.get(chat.id) ?? []);
    if (anon) one.topMessage = null; // an anonymous card should not quote anyone
    stats.push(one);
  }
  overview.list.sort((a, b) => b.total - a.total);
  stats.sort((a, b) => b.total - a.total);
  return { overview, chats: stats };
}

const CSS = `
.lede { font-size: 22px; max-width: 34em; margin: 12px 0 40px; }
.chatlist { list-style: none; padding: 0; margin: 0; }
.chatlist li { display: grid; grid-template-columns: 1fr auto; align-items: baseline; gap: 8px 16px; padding: 18px 0; border-top: 2px solid var(--ink); }
.chatlist .name { font: 700 30px/1.1 var(--display); text-decoration: none; }
.chatlist a.name:hover { text-decoration: underline; text-decoration-thickness: 3px; }
.chatlist .n { font: 700 20px var(--display); }
.chatlist .bar { grid-column: 1 / -1; height: 22px; display: flex; background: var(--them); }
.chatlist .bar span { background: var(--ink); }
.key { display: flex; gap: 24px; margin: 0 0 14px; font-size: 16px; }
.key i { display: inline-block; width: 16px; height: 16px; margin-right: 8px; vertical-align: -2px; background: var(--ink); }
.key i.them { background: var(--them); }
.slides { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 36px 28px; margin-top: 36px; }
.slides figure { margin: 0; }
.slides canvas { width: 100%; height: auto; display: block; }
.slides button { margin-top: 10px; width: 100%; }
.back { font: 700 16px var(--display); }
`;

const SCRIPT = String.raw`
// Each slide is a poster: one number as big as the slide allows, one sentence, one plain shape.
// Nothing on a slide is set smaller than 52px, so it still reads at phone size.
const DISPLAY = 'Futura, "Century Gothic", "Trebuchet MS", "Helvetica Neue", Arial, sans-serif';
const TEXT = 'Georgia, "Times New Roman", serif';
const W = 1080, H = 1920, X = 80, MAX = W - 2 * X;
const INK = "#141414", PAPER = "#f4efe6", PINK = "#ff3d7f", LIME = "#c8f03c", BLUE = "#2a3bff", ORANGE = "#ff7a1a";
const root = document.getElementById("root");

const fmt = (n) => n.toLocaleString("en-US");
const monthName = (key) => key ? new Date(key + "T12:00").toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "";
const monthLetter = (key) => new Date(key + "-15T12:00").toLocaleDateString("en-US", { month: "short" }).charAt(0);
const dayName = (key) => key ? new Date(key + "T12:00").toLocaleDateString("en-US", { day: "numeric", month: "short" }) : "";
const fullDay = (key) => new Date(key + "T12:00").toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
function lag(minutes) {
  if (minutes === null) return "n/a";
  if (minutes < 1) return Math.round(minutes * 60) + " sec";
  if (minutes < 90) return Math.round(minutes) + " min";
  return (Math.round(minutes / 6) / 10) + " h";
}

function display(ctx, size) {
  ctx.font = "700 " + size + "px " + DISPLAY;
}
function text(ctx, size) {
  ctx.font = "400 " + size + "px " + TEXT;
}

// Sets the display font at the largest size, up to start, where words fit maxWidth. Returns the size.
function fit(ctx, words, start, maxWidth) {
  let size = start;
  display(ctx, size);
  while (size > 52 && ctx.measureText(words).width > maxWidth) {
    size -= 4;
    display(ctx, size);
  }
  return size;
}

// Draws a sentence over as many lines as it needs. Returns the y of the next free line.
function wrap(ctx, sentence, x, y, maxWidth, lineHeight) {
  let line = "";
  for (const word of sentence.split(" ")) {
    const test = line ? line + " " + word : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y);
      y += lineHeight;
      line = word;
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, x, y);
  return y + lineHeight;
}

// The small capital line that names a slide.
function kicker(ctx, words) {
  display(ctx, 52);
  ctx.letterSpacing = "5px";
  ctx.fillText(words.toUpperCase(), X, 170);
  ctx.letterSpacing = "0px";
}

function footer(ctx) {
  display(ctx, 52);
  ctx.fillText("leftonread", X, H - 84);
}

// A plain symbol like "❤" draws as a text glyph; adding U+FE0F asks for the colour emoji.
function colour(emoji) {
  if (emoji.length === 1 && emoji.charCodeAt(0) >= 0x2600 && emoji.charCodeAt(0) <= 0x27bf) return emoji + String.fromCharCode(0xfe0f);
  return emoji;
}

function emojiAt(ctx, emoji, y) {
  if (!emoji) return;
  emoji = colour(emoji);
  ctx.font = "200px " + TEXT;
  ctx.textAlign = "right";
  ctx.fillText(emoji, W - X, y);
  ctx.textAlign = "left";
}

// A slide cut into two fields, theirs on top and yours below. The cut sits where the two
// numbers meet, so the bigger number owns more of the slide.
// top and bottom are { ground, ink, label, number, value, emoji }.
function split(ctx, title, top, bottom, sentence) {
  const total = top.value + bottom.value;
  let share = total > 0 ? top.value / total : 0.5;
  share = Math.max(0.36, Math.min(0.56, share)); // both fields keep room for their number
  const cut = Math.round(H * share);
  const room = MAX - (top.emoji || bottom.emoji ? 260 : 0);

  ctx.fillStyle = top.ground;
  ctx.fillRect(0, 0, W, cut);
  ctx.fillStyle = top.ink;
  kicker(ctx, title);
  text(ctx, 64);
  ctx.fillText(top.label, X, cut - 350);
  fit(ctx, top.number, 290, room);
  ctx.fillText(top.number, X - 8, cut - 80);
  emojiAt(ctx, top.emoji, cut - 100);

  ctx.fillStyle = bottom.ground;
  ctx.fillRect(0, cut, W, H - cut);
  ctx.fillStyle = bottom.ink;
  text(ctx, 64);
  ctx.fillText(bottom.label, X, cut + 130);
  fit(ctx, bottom.number, 290, room);
  ctx.fillText(bottom.number, X - 8, cut + 400);
  emojiAt(ctx, bottom.emoji, cut + 380);
  text(ctx, 56);
  wrap(ctx, sentence, X, H - 290, MAX, 70);
  footer(ctx);
}

// A slide with one flat ground and one ink.
function plain(ctx, ground, ink, title) {
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = ink;
  kicker(ctx, title);
  footer(ctx);
}

// A group slide: up to six people ranked by one number, each with a bar. Your row gets the loud colour.
// rows are { name, value, emoji }, biggest first.
function board(ctx, ground, ink, loud, title, rows, sentence) {
  plain(ctx, ground, ink, title);
  const most = Math.max(1, rows[0].value);
  rows.forEach((row, i) => {
    const y = 260 + i * 205;
    ctx.fillStyle = ink;
    fit(ctx, row.name, 76, MAX - 400);
    ctx.fillText(row.name, X, y + 70);
    display(ctx, 76);
    ctx.textAlign = "right";
    ctx.fillText(fmt(row.value) + (row.emoji ? " " + colour(row.emoji) : ""), W - X, y + 70);
    ctx.textAlign = "left";
    ctx.fillStyle = row.name === "you" ? loud : ink;
    ctx.fillRect(X, y + 100, Math.max(12, MAX * row.value / most), 56);
  });
  ctx.fillStyle = ink;
  text(ctx, 56);
  wrap(ctx, sentence, X, H - 290, MAX, 70);
}

// The six people with the most of one tally (sent, starts, reels or reactions).
function ranked(c, tally) {
  const rows = c.members.filter((m) => m[tally] > 0).map((m) => ({ name: m.name, value: m[tally], emoji: null }));
  rows.sort((a, b) => b.value - a.value);
  return rows.slice(0, 6);
}
const capital = (name) => (name === "you" ? "You" : name);

function slidesFor(c) {
  const slides = [];
  const months = c.months.slice(-12);

  // Adds a split slide for a number each of you has: theirs on top, yours below.
  // Skipped in a group and when both numbers are zero.
  // colours are [top ground, top ink, bottom ground, bottom ink]. unit goes after each number.
  function versus(title, colours, themLabel, meLabel, pair, sentence, unit) {
    const them = pair.them || 0, me = pair.me || 0;
    if (c.isGroup || them + me === 0) return;
    slides.push((ctx) => {
      split(
        ctx,
        title,
        { ground: colours[0], ink: colours[1], label: themLabel, number: fmt(them) + unit, value: them },
        { ground: colours[2], ink: colours[3], label: meLabel, number: fmt(me) + unit, value: me },
        sentence,
      );
    });
  }

  slides.push((ctx) => {
    plain(ctx, LIME, INK, monthName(c.since) + " to " + monthName(c.until));
    text(ctx, 110);
    if (!c.isGroup) ctx.fillText("you &", X, 400);
    const size = fit(ctx, c.them, 300, MAX);
    ctx.fillText(c.them, X - 8, 420 + size * 0.85);
    const y = 420 + size + 130;
    fit(ctx, fmt(c.total), 200, MAX);
    ctx.fillText(fmt(c.total), X - 6, y + 110);
    text(ctx, 60);
    ctx.fillText("messages since " + monthName(c.since), X, y + 200);
    // One bar per month, as tall as the month was busy.
    const most = Math.max(1, ...months.map((m) => m.me + m.them));
    const column = MAX / months.length, base = 1640, tallest = base - (y + 290);
    months.forEach((m, i) => {
      const height = Math.max(8, tallest * (m.me + m.them) / most);
      ctx.fillRect(X + i * column, base - height, column - 14, height);
    });
    display(ctx, 52);
    ctx.textAlign = "center";
    months.forEach((m, i) => ctx.fillText(monthLetter(m.month), X + i * column + (column - 14) / 2, base + 70));
    ctx.textAlign = "left";
  });

  if (c.isGroup) {
    const talkers = ranked(c, "sent");
    slides.push((ctx) => {
      const pct = Math.round(100 * talkers[0].value / c.total);
      board(ctx, PINK, INK, PAPER, "who talks most", talkers, capital(talkers[0].name) + " sent " + pct + "% of the messages.");
    });
    const starters = ranked(c, "starts");
    slides.push((ctx) => {
      board(ctx, INK, PAPER, LIME, "who starts", starters, capital(starters[0].name) + " broke the silence " + fmt(starters[0].value) + " times.");
    });
    const enders = ranked(c, "ends");
    if (enders.length > 0) {
      slides.push((ctx) => {
        board(ctx, LIME, INK, BLUE, "last word", enders, capital(enders[0].name) + " had the last word " + fmt(enders[0].value) + " times.");
      });
    }
  }

  const startTotal = c.starts.me + c.starts.them;
  if (!c.isGroup && startTotal > 0) {
    slides.push((ctx) => {
      const youMore = c.starts.me >= c.starts.them;
      const pct = Math.round(100 * Math.max(c.starts.me, c.starts.them) / startTotal);
      split(
        ctx,
        "who texts first",
        { ground: PINK, ink: INK, label: c.them + " starts", number: fmt(c.starts.them), value: c.starts.them },
        { ground: INK, ink: PAPER, label: "you start", number: fmt(c.starts.me), value: c.starts.me },
        pct + "% of your conversations start with " + (youMore ? "you" : c.them) + ".",
      );
    });
  }

  const endTotal = c.ends.me + c.ends.them;
  versus(
    "last word",
    [LIME, INK, INK, PAPER],
    c.them + " ends it",
    "you end it",
    c.ends,
    Math.round(100 * Math.max(c.ends.me, c.ends.them) / endTotal) + "% of your conversations end with " + (c.ends.me >= c.ends.them ? "you" : c.them) + ".",
    "",
  );

  if (!c.isGroup && (c.replyMinutes.me !== null || c.replyMinutes.them !== null)) {
    slides.push((ctx) => {
      plain(ctx, BLUE, PAPER, "reply time");
      const slowest = Math.max(c.replyMinutes.me ?? 0, c.replyMinutes.them ?? 0, 0.01);
      const rows = [
        { label: c.them + " replies in", minutes: c.replyMinutes.them, color: LIME, y: 300 },
        { label: "you reply in", minutes: c.replyMinutes.me, color: PINK, y: 920 },
      ];
      for (const row of rows) {
        ctx.fillStyle = PAPER;
        text(ctx, 64);
        ctx.fillText(row.label, X, row.y + 60);
        fit(ctx, lag(row.minutes), 280, MAX);
        ctx.fillText(lag(row.minutes), X - 8, row.y + 330);
        // The bar is as long as the wait.
        ctx.fillStyle = row.color;
        ctx.fillRect(X, row.y + 400, Math.max(40, MAX * (row.minutes ?? 0) / slowest), 90);
      }
      ctx.fillStyle = PAPER;
      text(ctx, 56);
      wrap(ctx, "How long a first message usually waits for an answer.", X, H - 290, MAX, 70);
    });
  }

  versus(
    "left on read",
    [ORANGE, INK, PAPER, INK],
    c.them + " got no answer",
    "you got no answer",
    c.leftOnRead,
    "Conversations one of you started that got no reply and no reaction.",
    "",
  );
  versus(
    "double texts",
    [BLUE, PAPER, PINK, INK],
    c.them + " texted again",
    "you texted again",
    c.doubleTexts,
    "A second text, an hour or more after the first got no reply.",
    "",
  );

  slides.push((ctx) => {
    plain(ctx, INK, PAPER, "peak hour");
    ctx.fillStyle = LIME;
    fit(ctx, String(c.peakHour).padStart(2, "0") + ":00", 330, MAX);
    ctx.fillText(String(c.peakHour).padStart(2, "0") + ":00", X - 10, 520);
    ctx.fillStyle = PAPER;
    text(ctx, 64);
    ctx.fillText(c.isGroup ? "is when this chat is busiest." : "is when you two text most.", X, 640);
    // 24 bars, midnight on the left. The peak hour is the bright one.
    const most = Math.max(1, ...c.hours);
    const column = MAX / 24, base = 1560;
    c.hours.forEach((n, hour) => {
      const height = Math.max(6, 760 * n / most);
      ctx.fillStyle = hour === c.peakHour ? LIME : "#5a574f";
      ctx.fillRect(X + hour * column, base - height, column - 8, height);
    });
    ctx.fillStyle = PAPER;
    display(ctx, 52);
    for (const hour of [0, 6, 12, 18]) ctx.fillText(String(hour).padStart(2, "0"), X + hour * column, base + 76);
  });

  versus(
    "after midnight",
    [INK, PAPER, BLUE, PAPER],
    c.them + "'s messages",
    "your messages",
    {
      them: c.sent.them ? Math.round(100 * c.night.them / c.sent.them) : 0,
      me: c.sent.me ? Math.round(100 * c.night.me / c.sent.me) : 0,
    },
    "The share each of you sends between midnight and 5am.",
    "%",
  );

  if (c.streak.days > 1) {
    slides.push((ctx) => {
      plain(ctx, ORANGE, INK, "longest streak");
      fit(ctx, String(c.streak.days), 440, MAX);
      ctx.fillText(String(c.streak.days), X - 14, 610);
      display(ctx, 96);
      ctx.fillText("days in a row", X, 740);
      text(ctx, 60);
      ctx.fillText(dayName(c.streak.from) + " to " + dayName(c.streak.to), X, 830);
      // One block per day, a week to a row. Rows get thinner so a long streak still fits.
      const top = 920, cell = MAX / 7;
      const rows = Math.ceil(c.streak.days / 7);
      const step = Math.min(cell, (1700 - top) / rows);
      for (let day = 0; day < c.streak.days; day++) {
        ctx.fillRect(X + (day % 7) * cell, top + Math.floor(day / 7) * step, cell - 12, Math.max(3, step - 12));
      }
    });
  }

  if (c.busiest && c.busiest.count > c.busiest.usual) {
    slides.push((ctx) => {
      plain(ctx, PINK, INK, "busiest day");
      fit(ctx, fmt(c.busiest.count), 400, MAX);
      ctx.fillText(fmt(c.busiest.count), X - 12, 590);
      display(ctx, 96);
      ctx.fillText("messages", X, 730);
      text(ctx, 60);
      ctx.fillText("on " + fullDay(c.busiest.day), X, 820);
      // Two bars on one scale: that day, and a usual one.
      const rows = [
        { label: "that day", value: c.busiest.count, color: INK, y: 1020 },
        { label: "a usual day: " + fmt(c.busiest.usual), value: c.busiest.usual, color: PAPER, y: 1300 },
      ];
      for (const row of rows) {
        ctx.fillStyle = INK;
        text(ctx, 60);
        ctx.fillText(row.label, X, row.y);
        ctx.fillStyle = row.color;
        ctx.fillRect(X, row.y + 40, Math.max(12, MAX * row.value / c.busiest.count), 110);
      }
    });
  }

  if (c.silence && c.silence.days >= 2) {
    slides.push((ctx) => {
      plain(ctx, INK, PAPER, "longest silence");
      ctx.fillStyle = LIME;
      fit(ctx, fmt(c.silence.days), 440, MAX);
      ctx.fillText(fmt(c.silence.days), X - 14, 610);
      ctx.fillStyle = PAPER;
      display(ctx, 96);
      ctx.fillText("days of nothing", X, 740);
      text(ctx, 60);
      ctx.fillText(fullDay(c.silence.from) + " to " + fullDay(c.silence.to), X, 830);
      // The last message and the next one, with the quiet between them.
      ctx.fillRect(X, 980, 150, 380);
      ctx.fillRect(W - X - 150, 980, 150, 380);
      ctx.fillStyle = "#5a574f";
      ctx.fillRect(X + 174, 1150, MAX - 348, 40);
      ctx.fillStyle = LIME;
      const who = capital(c.silence.brokenBy) + " broke it.";
      fit(ctx, who, 96, MAX);
      ctx.fillText(who, X, 1560);
    });
  }

  if (c.calls.count > 0) {
    slides.push((ctx) => {
      plain(ctx, BLUE, PAPER, "on call");
      const total = lag(c.calls.seconds / 60);
      ctx.fillStyle = LIME;
      fit(ctx, total, 330, MAX);
      ctx.fillText(total, X - 10, 560);
      ctx.fillStyle = PAPER;
      display(ctx, 96);
      ctx.fillText("across " + fmt(c.calls.count) + (c.calls.count === 1 ? " call" : " calls"), X, 700);
      // One bar for all the call time. The bright part is the longest call.
      ctx.fillRect(X, 860, MAX, 200);
      ctx.fillStyle = LIME;
      ctx.fillRect(X, 860, Math.max(12, MAX * c.calls.longest / c.calls.seconds), 200);
      ctx.fillStyle = PAPER;
      text(ctx, 56);
      wrap(ctx, "The bright part is the longest call: " + lag(c.calls.longest / 60) + ".", X, H - 290, MAX, 70);
    });
  }

  if (c.topMessage) {
    slides.push((ctx) => {
      plain(ctx, LIME, INK, "most reacted");
      text(ctx, 84);
      const y = wrap(ctx, "“" + c.topMessage.text + "”", X, 380, MAX, 104);
      display(ctx, 64);
      ctx.fillText(capital(c.topMessage.from) + ", " + fmt(c.topMessage.reactions) + " reactions", X, y + 40);
    });
  }

  versus(
    "message length",
    [PAPER, INK, PINK, INK],
    c.them + " writes",
    "you write",
    c.wordsPerText,
    "Words in a typical text from each of you.",
    "",
  );

  if (c.words.length > 0) {
    slides.push((ctx) => {
      plain(ctx, PAPER, INK, c.isGroup ? "only this chat says" : "only you two say");
      // The more a word is said, the bigger it is set.
      const words = c.words.slice(0, 6);
      const most = words[0].count;
      let y = 250;
      for (const w of words) {
        const size = fit(ctx, w.word, Math.max(96, Math.round(190 * Math.sqrt(w.count / most))), MAX - 250);
        y += size * 0.9;
        ctx.fillStyle = INK;
        ctx.fillText(w.word, X - 4, y);
        ctx.fillStyle = PINK;
        display(ctx, 56);
        ctx.textAlign = "right";
        ctx.fillText("×" + fmt(w.count), W - X, y);
        ctx.textAlign = "left";
        y += 50;
      }
      ctx.fillStyle = INK;
      text(ctx, 56);
      wrap(ctx, "Hardly anyone else in your DMs uses these words.", X, H - 290, MAX, 70);
    });
  }

  if (c.isGroup) {
    const senders = ranked(c, "reels");
    if (senders.length > 0) {
      slides.push((ctx) => {
        const total = c.reels.me + c.reels.them;
        board(ctx, BLUE, PAPER, LIME, "reels", senders, capital(senders[0].name) + " sent " + fmt(senders[0].value) + " of the " + fmt(total) + " reels.");
      });
    }
    const reactors = ranked(c, "reactions");
    for (const row of reactors) row.emoji = c.members.find((m) => m.name === row.name).emoji;
    if (reactors.length > 0) {
      slides.push((ctx) => {
        board(ctx, ORANGE, INK, PAPER, "reactions", reactors, "Reactions given, next to each person's favourite emoji.");
      });
    }
    return slides;
  }

  if (c.reels.me + c.reels.them > 0) {
    slides.push((ctx) => {
      const diff = Math.abs(c.reels.me - c.reels.them);
      const line = diff === 0 ? "Exactly even." : (c.reels.me > c.reels.them ? "You" : c.them) + " sent " + fmt(diff) + " more.";
      split(
        ctx,
        "reels",
        { ground: LIME, ink: INK, label: c.them + " sent", number: fmt(c.reels.them), value: c.reels.them },
        { ground: BLUE, ink: PAPER, label: "you sent", number: fmt(c.reels.me), value: c.reels.me },
        line,
      );
    });
  }

  const mix = [
    { label: "photos", pair: c.media.photos },
    { label: "voice notes", pair: c.media.voice },
    { label: "videos", pair: c.media.videos },
  ].filter((row) => row.pair.me + row.pair.them > 0);
  if (mix.length > 0) {
    slides.push((ctx) => {
      plain(ctx, PAPER, INK, "also sent");
      // Each kind gets two bars on one scale: theirs in pink, yours in black.
      const most = Math.max(...mix.map((row) => Math.max(row.pair.me, row.pair.them)));
      mix.forEach((row, i) => {
        const y = 280 + i * 430;
        ctx.fillStyle = INK;
        display(ctx, 96);
        ctx.fillText(row.label, X, y + 80);
        const bars = [
          { value: row.pair.them, color: PINK, top: y + 130 },
          { value: row.pair.me, color: INK, top: y + 240 },
        ];
        for (const bar of bars) {
          const width = Math.max(12, (MAX - 260) * bar.value / most);
          ctx.fillStyle = bar.color;
          ctx.fillRect(X, bar.top, width, 90);
          ctx.fillStyle = INK;
          display(ctx, 64);
          ctx.fillText(fmt(bar.value), X + width + 20, bar.top + 68);
        }
      });
      ctx.fillStyle = INK;
      text(ctx, 56);
      wrap(ctx, "Pink is " + c.them + ", black is you.", X, H - 290, MAX, 70);
    });
  }

  if (c.reactions.me.count + c.reactions.them.count > 0) {
    slides.push((ctx) => {
      split(
        ctx,
        "reactions",
        { ground: ORANGE, ink: INK, label: c.them + " reacted", number: fmt(c.reactions.them.count), value: c.reactions.them.count, emoji: c.reactions.them.top },
        { ground: PAPER, ink: INK, label: "you reacted", number: fmt(c.reactions.me.count), value: c.reactions.me.count, emoji: c.reactions.me.top },
        "Next to each number, the emoji that person uses most.",
      );
    });
  }
  return slides;
}

function showOverview() {
  root.replaceChildren();
  const o = DATA.overview;
  root.append(el("h1", "", fmt(o.messages) + " messages in " + fmt(o.chats) + " chats"));
  root.append(el("p", "lede", "You sent " + fmt(o.reelsSent) + " reels and got " + fmt(o.reelsReceived) + " back. A longer bar is a busier chat. Open a chat for its slides."));
  const key = el("p", "key");
  const yours = el("span", "", "your messages"), theirs = el("span", "", "theirs");
  yours.prepend(el("i"));
  theirs.prepend(el("i", "them"));
  key.append(yours, theirs);
  root.append(key);

  const list = el("ul", "chatlist");
  const max = o.list.length ? o.list[0].total : 1;
  for (const chat of o.list) {
    const li = el("li");
    const a = el("a", "name", chat.title + (chat.isGroup ? " (group)" : ""));
    a.href = "#chat=" + encodeURIComponent(chat.id);
    li.append(a);
    li.append(el("span", "n", fmt(chat.total)));
    const bar = el("div", "bar");
    bar.style.width = Math.max(1, 100 * chat.total / max) + "%";
    const share = el("span");
    share.style.width = (100 * chat.mine / chat.total) + "%";
    bar.append(share);
    li.append(bar);
    list.append(li);
  }
  root.append(list);
}

function showChat(c) {
  root.replaceChildren();
  const back = el("a", "back", "← all chats");
  back.href = "#";
  root.append(back, el("h1", "", c.isGroup ? c.them : "You & " + c.them));
  root.append(el("p", "lede", fmt(c.total) + " messages, " + monthName(c.since) + " to " + monthName(c.until) + "."));
  const grid = el("div", "slides");
  slidesFor(c).forEach((draw, i) => {
    const figure = el("figure");
    const canvas = el("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    ctx.textBaseline = "alphabetic";
    draw(ctx);
    const button = el("button", "", "Save PNG");
    button.onclick = () => canvas.toBlob((blob) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "wrapped-" + c.them.toLowerCase() + "-" + (i + 1) + ".png";
      a.click();
      URL.revokeObjectURL(a.href);
    });
    figure.append(canvas, button);
    grid.append(figure);
  });
  root.append(grid);
}

function route() {
  const match = /^#chat=(.+)$/.exec(location.hash);
  const chat = match && DATA.chats.find((c) => c.id === decodeURIComponent(match[1]));
  if (chat) showChat(chat);
  else showOverview();
  window.scrollTo(0, 0);
}
if (!location.hash && DATA.initial) location.hash = "chat=" + encodeURIComponent(DATA.initial);
window.addEventListener("hashchange", route);
route();
`;

export function wrappedHtml(data: { overview: Overview; chats: ChatStats[]; initial: string | null }): string {
  return page("Wrapped", CSS, data, SCRIPT, `<main id="root"></main>`);
}
