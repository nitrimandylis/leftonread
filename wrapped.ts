// Per-chat Wrapped: stats for every one-to-one chat, plus an account overview.
import type { DatabaseSync } from "node:sqlite";
import { getOwner } from "./ingest.ts";
import { firstName, page } from "./page.ts";

const HOUR = 60 * 60 * 1000;
const CONVERSATION_GAP = 6 * HOUR; // a message after this much silence starts a new conversation
const REPLY_WINDOW = 12 * HOUR; // slower than this is not a reply
const SPOKEN = new Set(["text", "reel", "share", "photo", "video", "audio", "call"]);

export type Msg = { chat_id: string; sender: string; ts: number; content: string; kind: string };
export type Reaction = { chat_id: string; actor: string; emoji: string };
type Side = { me: number; them: number };

export type ChatStats = {
  id: string;
  them: string;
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

// messages must be one chat's, sorted by time.
export function chatStats(
  id: string,
  them: string,
  owner: string,
  messages: Msg[],
  reactions: Reaction[],
  words: { word: string; count: number }[],
): ChatStats {
  const side = (sender: string): "me" | "them" => (sender === owner ? "me" : "them");
  const spoken = messages.filter((m) => SPOKEN.has(m.kind));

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
    if (m.kind === "reel") reels[who]++;
    hours[new Date(m.ts).getHours()]++;
    const month = dayKey(m.ts).slice(0, 7);
    if (!months.has(month)) months.set(month, { month, me: 0, them: 0 });
    months.get(month)![who]++;

    const previous = spoken[i - 1];
    if (!previous || m.ts - previous.ts >= CONVERSATION_GAP) {
      starts[who]++;
    } else if (side(previous.sender) !== who && m.ts - previous.ts < REPLY_WINDOW) {
      lags[who].push((m.ts - previous.ts) / 60000);
    }
  }

  const peakHour = hours.indexOf(Math.max(...hours));
  const round = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
  const mine = reactions.filter((r) => r.actor === owner).map((r) => r.emoji);
  const theirs = reactions.filter((r) => r.actor !== owner).map((r) => r.emoji);

  return {
    id,
    them,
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
  };
}

// Words this chat uses at least 5 times that appear almost nowhere else in the export.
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
      if (count >= 5 && count / global.get(word)! >= 0.9) words.push({ word, count });
    }
    words.sort((a, b) => b.count - a.count);
    result.set(chat, words.slice(0, 8));
  }
  return result;
}

// What the slides draw from: one packed number per message, and for each of the chat's
// own words the days it was said on.
export type Plot = { marks: number[]; wordDays: number[][] };

function midnight(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

// Days since the export's first day. Rounded, because a day with a clock change is 23 or 25 hours.
function dayIndex(ts: number, epoch: number): number {
  return Math.round((midnight(ts) - epoch) / (24 * HOUR));
}

// Packs each message into one number: (day * 1440 + minute of the day) * 8 + flags.
// Flags add up: 1 = you sent it, 2 = it started a conversation, 4 = it is a reel.
// ponytail: every message is inlined in the page, fine to ~500k messages, bin by minute past that.
export function packMarks(spoken: Msg[], owner: string, epoch: number): number[] {
  const marks: number[] = [];
  for (let i = 0; i < spoken.length; i++) {
    const m = spoken[i];
    const previous = spoken[i - 1];
    const date = new Date(m.ts);
    const minute = date.getHours() * 60 + date.getMinutes();
    let flags = 0;
    if (m.sender === owner) flags += 1;
    if (!previous || m.ts - previous.ts >= CONVERSATION_GAP) flags += 2;
    if (m.kind === "reel") flags += 4;
    marks.push((dayIndex(m.ts, epoch) * 1440 + minute) * 8 + flags);
  }
  return marks;
}

// For each word, the day of every message that used it.
function wordDays(messages: Msg[], words: { word: string }[], epoch: number): number[][] {
  const days = new Map<string, number[]>();
  for (const w of words) days.set(w.word, []);
  for (const m of messages) {
    if (m.kind !== "text") continue;
    for (const token of tokenize(m.content)) {
      const list = days.get(token);
      if (list) list.push(dayIndex(m.ts, epoch));
    }
  }
  return words.map((w) => days.get(w.word)!);
}

export type Overview = {
  messages: number;
  chats: number;
  reelsSent: number;
  reelsReceived: number;
  list: { id: string; title: string; isGroup: boolean; total: number; mine: number }[];
};

export function buildWrapped(
  db: DatabaseSync,
  anon: boolean,
): { overview: Overview; chats: ChatStats[]; plots: Record<string, Plot>; epoch: number } {
  const owner = getOwner(db);
  const chats = db.prepare("SELECT id, title, is_group, participants FROM chats").all() as {
    id: string;
    title: string;
    is_group: number;
    participants: string;
  }[];
  const messages = db.prepare("SELECT chat_id, sender, ts, content, kind FROM messages ORDER BY chat_id, ts").all() as Msg[];
  const reactions = db
    .prepare("SELECT m.chat_id AS chat_id, r.actor AS actor, r.emoji AS emoji FROM reactions r JOIN messages m ON m.id = r.message_id")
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
  const plots: Record<string, Plot> = {};
  let earliest = Infinity;
  for (const m of messages) earliest = Math.min(earliest, m.ts);
  const epoch = messages.length ? midnight(earliest) : 0;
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
    const chatWords = isGroup ? [] : (words.get(chat.id) ?? []);
    plots[chat.id] = { marks: packMarks(spoken, owner, epoch), wordDays: wordDays(chatMessages, chatWords, epoch) };

    if (!isGroup) {
      const them = anon ? "them" : firstName(other);
      stats.push(chatStats(chat.id, them, owner, chatMessages, reactionsByChat.get(chat.id) ?? [], words.get(chat.id) ?? []));
    }
  }
  overview.list.sort((a, b) => b.total - a.total);
  stats.sort((a, b) => b.total - a.total);
  return { overview, chats: stats, plots, epoch };
}

const CSS = `
.lede { font-size: 20px; max-width: 44em; margin: 14px 0 40px; }
.axis { display: flex; justify-content: space-between; font: 12px var(--mono); color: var(--muted); border-bottom: 1px solid var(--ink); padding-bottom: 6px; }
.chatlist { list-style: none; padding: 0; margin: 0; }
.chatlist li { display: grid; grid-template-columns: 1fr auto; align-items: baseline; padding-top: 14px; border-bottom: 1px solid var(--line); }
.chatlist .name { font-size: 28px; font-weight: 800; letter-spacing: -0.03em; text-decoration: none; }
.chatlist a.name:hover { text-decoration: underline; }
.chatlist .n { font: 13px var(--mono); }
.chatlist canvas { grid-column: 1 / -1; width: 100%; height: 56px; display: block; }
.slides { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 28px 20px; margin-top: 32px; }
.slides figure { margin: 0; }
.slides canvas { width: 100%; height: auto; display: block; outline: 1px solid var(--line); }
.slides button { margin-top: 8px; }
.back { font: 13px var(--mono); }
`;

const SCRIPT = String.raw`
// Every slide reads the same picture, an actogram of the chat: days run down, the 24 hours
// run across, and each message is one mark at the day and minute it was sent.
// The ground is the sky at the hour this chat peaks.
const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, "Courier New", monospace';
const W = 1080, H = 1920, X = 72, MAX = W - 2 * X;
const LEFT = X + 120, PLOT_W = W - X - LEFT; // the plot starts after the month labels
const DAY = 24 * 60 * 60 * 1000;
const THEMES = [
  { until: 5, ground: "#0c0c0e", you: "#ffffff", them: "#ffb000", ink: "#ffffff" }, // small hours: dark room, street lamp
  { until: 10, ground: "#cfe3ee", you: "#0b0b0b", them: "#e63312", ink: "#0b0b0b" }, // morning sky
  { until: 17, ground: "#ffd400", you: "#0b0b0b", them: "#2b2bff", ink: "#0b0b0b" }, // afternoon sun
  { until: 21, ground: "#d8321e", you: "#0b0b0b", them: "#ffffff", ink: "#ffffff" }, // sunset
  { until: 24, ground: "#1626c9", you: "#ffffff", them: "#ffd400", ink: "#ffffff" }, // late night: blue hour, lit window
];
const themeFor = (hour) => THEMES.find((t) => hour < t.until);
const root = document.getElementById("root");

const fmt = (n) => n.toLocaleString("en-US");
const monthName = (key) => key ? new Date(key + "T12:00").toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "";
const dayName = (key) => key ? new Date(key + "T12:00").toLocaleDateString("en-US", { day: "numeric", month: "short" }) : "";
const range = (c) => monthName(c.since) + " to " + monthName(c.until);
function lag(minutes) {
  if (minutes === null) return "n/a";
  if (minutes < 1) return Math.round(minutes * 60) + " sec";
  if (minutes < 90) return Math.round(minutes) + " min";
  return (Math.round(minutes / 6) / 10) + " h";
}

// Undoes packMarks: one number back into a day, a minute and three yes/no flags.
function unpack(code) {
  const flags = code % 8;
  const time = (code - flags) / 8;
  const minute = time % 1440;
  return { day: (time - minute) / 1440, minute, me: flags % 2 === 1, start: Math.floor(flags / 2) % 2 === 1, reel: flags >= 4 };
}
// Day numbers count from the first day of the export. Noon keeps clock changes from shifting the date.
const dateOfDay = (day) => new Date(DATA.epoch + day * DAY + DAY / 2);
const dayOfKey = (key) => Math.round((new Date(key + "T00:00").getTime() - DATA.epoch) / DAY);

function sans(ctx, weight, size) {
  ctx.font = weight + " " + size + "px " + SANS;
}
function mono(ctx, size) {
  ctx.font = "500 " + size + "px " + MONO;
}

// Shrinks the font until text fits maxWidth. Returns the size used.
function fit(ctx, text, weight, start, maxWidth) {
  let size = start;
  sans(ctx, weight, size);
  while (size > 28 && ctx.measureText(text).width > maxWidth) {
    size -= 4;
    sans(ctx, weight, size);
  }
  return size;
}

// The top of a slide: the date range in small type, one statement at poster size, a line or two under it.
function heading(ctx, t, c, big, lines) {
  ctx.fillStyle = t.ink;
  mono(ctx, 30);
  ctx.globalAlpha = 0.7;
  ctx.fillText(range(c), X, 130);
  ctx.globalAlpha = 1;
  ctx.letterSpacing = "-8px";
  fit(ctx, big, "800", 300, MAX);
  ctx.fillText(big, X - 10, 400);
  ctx.letterSpacing = "0px";
  sans(ctx, "500", 46);
  lines.forEach((line, i) => {
    fit(ctx, line, "500", 46, MAX);
    ctx.fillText(line, X, 480 + i * 60);
  });
}

// Draws the actogram between top and bottom. level(mark) picks how each mark is drawn:
// 0 hidden, 1 faint, 2 full ink and litWidth wide. Returns where the rows ended up.
function plot(ctx, t, c, top, bottom, level, litWidth) {
  const marks = DATA.plots[c.id].marks.map(unpack);
  const first = marks[0].day;
  const days = marks[marks.length - 1].day - first + 1;
  const row = Math.min(14, (bottom - top) / days);
  const height = Math.max(2, row * 0.85);
  const end = top + row * days;

  // Hour lines, labelled on top.
  ctx.fillStyle = t.ink;
  mono(ctx, 28);
  ctx.textAlign = "center";
  for (const hour of [0, 6, 12, 18, 24]) {
    const x = LEFT + PLOT_W * hour / 24;
    ctx.globalAlpha = 0.25;
    ctx.fillRect(x - 1, top - 14, 2, end - top + 14);
    ctx.globalAlpha = 0.7;
    ctx.fillText(String(hour).padStart(2, "0"), x, top - 30);
  }

  // Month labels down the left, skipped where they would sit on top of each other.
  ctx.textAlign = "right";
  let lastY = -100;
  for (let day = first; day < first + days; day++) {
    const date = dateOfDay(day);
    if (day !== first && date.getDate() !== 1) continue;
    const y = top + (day - first) * row + 22;
    if (y - lastY < 44) continue;
    let label = date.toLocaleDateString("en-US", { month: "short" });
    if (lastY < 0 || date.getMonth() === 0) label += " " + String(date.getFullYear()).slice(2);
    ctx.fillText(label, LEFT - 22, y);
    lastY = y;
  }
  ctx.textAlign = "left";

  // Faint marks first, so the full ones sit on top.
  // A chat with 100k messages would bury the full marks, so the faint ones get fainter as they multiply.
  const faint = Math.max(0.07, Math.min(0.25, 0.25 * 15000 / marks.length));
  for (const pass of [1, 2]) {
    ctx.globalAlpha = pass === 1 ? faint : 1;
    const width = pass === 1 ? 3 : litWidth;
    for (const m of marks) {
      if (level(m) !== pass) continue;
      ctx.fillStyle = m.me ? t.you : t.them;
      ctx.fillRect(LEFT + PLOT_W * m.minute / 1440 - width / 2, top + (m.day - first) * row, width, height);
    }
  }
  ctx.globalAlpha = 1;
  return { first, row, end };
}

// One line of small type under a picture.
function note(ctx, t, text, y) {
  ctx.fillStyle = t.ink;
  ctx.globalAlpha = 0.8;
  fit(ctx, text, "500", 42, MAX);
  ctx.fillText(text, X, y);
  ctx.globalAlpha = 1;
}

// A label and a number at poster size, the top half of the reply and reaction rows.
function figure(ctx, t, y, label, number) {
  ctx.fillStyle = t.ink;
  sans(ctx, "500", 46);
  ctx.fillText(label, X, y + 50);
  ctx.letterSpacing = "-6px";
  fit(ctx, number, "800", 240, MAX - 220);
  ctx.fillText(number, X - 8, y + 280);
  ctx.letterSpacing = "0px";
}

// Two marks and the silence between them, as long as the reply took.
function gap(ctx, t, y, fromColor, toColor, length) {
  ctx.fillStyle = fromColor;
  ctx.fillRect(X, y, 14, 90);
  ctx.fillStyle = t.ink;
  ctx.globalAlpha = 0.5;
  ctx.fillRect(X + 14, y + 43, length, 4);
  ctx.globalAlpha = 1;
  ctx.fillStyle = toColor;
  ctx.fillRect(X + 14 + length, y, 14, 90);
}

// One mark per reaction (or per "unit" reactions when there are too many to fit).
function tally(ctx, color, y, count, unit) {
  const columns = Math.floor(MAX / 12);
  ctx.fillStyle = color;
  for (let i = 0; i < Math.ceil(count / unit); i++) {
    ctx.fillRect(X + (i % columns) * 12, y + Math.floor(i / columns) * 40, 6, 30);
  }
}

function emojiAt(ctx, emoji, y) {
  if (!emoji) return;
  // A plain symbol like "❤" draws as a text glyph; ask for the colour emoji.
  if (emoji.length === 1 && emoji.charCodeAt(0) >= 0x2600 && emoji.charCodeAt(0) <= 0x27bf) emoji += "️";
  sans(ctx, "400", 170);
  ctx.textAlign = "right";
  ctx.fillText(emoji, W - X, y);
  ctx.textAlign = "left";
}

function slidesFor(c) {
  const slides = [];
  const all = () => 2;

  slides.push((ctx, t) => {
    heading(ctx, t, c, c.them, [fmt(c.total) + " messages", "one mark each, at the day and minute it was sent"]);
    plot(ctx, t, c, 700, 1720, all, 3);
  });

  const startTotal = c.starts.me + c.starts.them;
  if (startTotal > 0) {
    slides.push((ctx, t) => {
      const youMore = c.starts.me >= c.starts.them;
      const pct = Math.round(100 * Math.max(c.starts.me, c.starts.them) / startTotal);
      heading(ctx, t, c, pct + "%", [
        "of your conversations start with " + (youMore ? "you" : c.them),
        "you " + fmt(c.starts.me) + ", " + c.them + " " + fmt(c.starts.them) + ". The wide marks are first messages.",
      ]);
      plot(ctx, t, c, 700, 1720, (m) => (m.start ? 2 : 1), 12);
    });
  }

  if (c.replyMinutes.me !== null || c.replyMinutes.them !== null) {
    slides.push((ctx, t) => {
      ctx.fillStyle = t.ink;
      mono(ctx, 30);
      ctx.globalAlpha = 0.7;
      ctx.fillText(range(c), X, 130);
      ctx.globalAlpha = 1;
      const slowest = Math.max(c.replyMinutes.me ?? 0, c.replyMinutes.them ?? 0, 0.01);
      const lengthOf = (minutes) => Math.max(20, (MAX - 28) * minutes / slowest);
      figure(ctx, t, 240, c.them + " replies in", lag(c.replyMinutes.them));
      if (c.replyMinutes.them !== null) gap(ctx, t, 610, t.you, t.them, lengthOf(c.replyMinutes.them));
      figure(ctx, t, 900, "you reply in", lag(c.replyMinutes.me));
      if (c.replyMinutes.me !== null) gap(ctx, t, 1270, t.them, t.you, lengthOf(c.replyMinutes.me));
      note(ctx, t, "the median wait between a message and its reply", 1620);
    });
  }

  slides.push((ctx, t) => {
    heading(ctx, t, c, String(c.peakHour).padStart(2, "0") + ":00", ["the hour you two text most"]);
    plot(ctx, t, c, 700, 1480, (m) => (Math.floor(m.minute / 60) === c.peakHour ? 2 : 1), 3);
    // Under the plot, the same 24 hours added up.
    const most = Math.max(1, ...c.hours);
    const column = PLOT_W / 24;
    c.hours.forEach((n, hour) => {
      const height = 200 * n / most;
      ctx.fillStyle = t.ink;
      ctx.globalAlpha = hour === c.peakHour ? 1 : 0.3;
      ctx.fillRect(LEFT + hour * column + 3, 1720 - height, column - 6, height);
    });
    ctx.globalAlpha = 1;
  });

  if (c.streak.days > 1) {
    slides.push((ctx, t) => {
      const from = dayOfKey(c.streak.from), to = dayOfKey(c.streak.to);
      heading(ctx, t, c, String(c.streak.days), ["days in a row, " + dayName(c.streak.from) + " to " + dayName(c.streak.to)]);
      const p = plot(ctx, t, c, 700, 1720, (m) => (m.day >= from && m.day <= to ? 2 : 1), 3);
      // A bar in the margin marks the rows of the streak.
      ctx.fillStyle = t.ink;
      ctx.fillRect(W - X + 14, 700 + (from - p.first) * p.row, 8, (to - from + 1) * p.row);
    });
  }

  if (c.words.length > 0) {
    slides.push((ctx, t) => {
      ctx.fillStyle = t.ink;
      mono(ctx, 30);
      ctx.globalAlpha = 0.7;
      ctx.fillText(range(c), X, 130);
      ctx.globalAlpha = 1;
      const marks = DATA.plots[c.id].marks;
      const first = unpack(marks[0]).day;
      const span = Math.max(1, unpack(marks[marks.length - 1]).day - first);
      const wordDays = DATA.plots[c.id].wordDays;
      // Each word gets a strip of the whole chat, left to right, with a mark on every day it was said.
      c.words.slice(0, 6).forEach((w, i) => {
        const y = 220 + i * 215;
        ctx.fillStyle = t.ink;
        fit(ctx, w.word, "800", 88, MAX - 240);
        ctx.fillText(w.word, X, y + 76);
        mono(ctx, 34);
        ctx.textAlign = "right";
        ctx.globalAlpha = 0.7;
        ctx.fillText("×" + fmt(w.count), W - X, y + 76);
        ctx.textAlign = "left";
        ctx.globalAlpha = 0.25;
        ctx.fillRect(X, y + 150, MAX, 2);
        ctx.globalAlpha = 0.4; // days with many uses stack up darker
        for (const day of wordDays[i]) ctx.fillRect(X + (MAX - 4) * (day - first) / span, y + 104, 4, 46);
        ctx.globalAlpha = 1;
      });
      mono(ctx, 28);
      ctx.globalAlpha = 0.7;
      ctx.fillText(monthName(c.since), X, 1560);
      ctx.textAlign = "right";
      ctx.fillText(monthName(c.until), W - X, 1560);
      ctx.textAlign = "left";
      ctx.globalAlpha = 1;
      note(ctx, t, "nobody else in your DMs says these", 1700);
    });
  }

  const reelTotal = c.reels.me + c.reels.them;
  if (reelTotal > 0) {
    slides.push((ctx, t) => {
      const diff = Math.abs(c.reels.me - c.reels.them);
      const who = diff === 0 ? "exactly even" : (c.reels.me > c.reels.them ? "you" : c.them) + " sent " + fmt(diff) + " more";
      heading(ctx, t, c, fmt(reelTotal), ["reels traded, " + who, "you " + fmt(c.reels.me) + ", " + c.them + " " + fmt(c.reels.them)]);
      plot(ctx, t, c, 700, 1720, (m) => (m.reel ? 2 : 1), 8);
    });
  }

  if (c.reactions.me.count + c.reactions.them.count > 0) {
    slides.push((ctx, t) => {
      ctx.fillStyle = t.ink;
      mono(ctx, 30);
      ctx.globalAlpha = 0.7;
      ctx.fillText(range(c), X, 130);
      ctx.globalAlpha = 1;
      // Seven rows of marks is all a block has room for.
      const room = 7 * Math.floor(MAX / 12);
      const unit = Math.ceil(Math.max(c.reactions.me.count, c.reactions.them.count) / room);
      figure(ctx, t, 240, c.them + " reacted", fmt(c.reactions.them.count));
      emojiAt(ctx, c.reactions.them.top, 510);
      tally(ctx, t.them, 590, c.reactions.them.count, unit);
      figure(ctx, t, 940, "you reacted", fmt(c.reactions.me.count));
      emojiAt(ctx, c.reactions.me.top, 1210);
      tally(ctx, t.you, 1290, c.reactions.me.count, unit);
      const each = unit === 1 ? "one mark per reaction" : "one mark per " + unit + " reactions";
      note(ctx, t, each + ", next to the emoji each of you uses most", 1700);
    });
  }
  return slides;
}

function drawSlide(canvas, draw, theme, c) {
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = theme.ground;
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = "alphabetic";
  draw(ctx, theme);
  // Bottom line: the tool's name on the left, whose ink is whose on the right.
  mono(ctx, 30);
  ctx.fillStyle = theme.ink;
  ctx.fillText("leftonread", X, H - 80);
  let x = W - X;
  for (const [name, color] of [[c.them, theme.them], ["you", theme.you]]) {
    x -= ctx.measureText(name).width;
    ctx.fillStyle = theme.ink;
    ctx.fillText(name, x, H - 80);
    ctx.fillStyle = color;
    ctx.fillRect(x - 22, H - 106, 8, 30);
    x -= 60;
  }
}

function showOverview() {
  root.replaceChildren();
  const o = DATA.overview;
  resetColors();
  root.append(el("h1", "", fmt(o.messages) + " messages in " + fmt(o.chats) + " chats"));
  root.append(el("p", "lede", "You sent " + fmt(o.reelsSent) + " reels and got " + fmt(o.reelsReceived) + " back. Every chat runs along the same months, one column a day: your messages rise above the line, theirs hang below it. Open a one-to-one chat for its slides."));

  // Count each chat's messages per day and side, and find the busiest day to scale by.
  const counts = {};
  let lastDay = 0, most = 1;
  for (const chat of o.list) {
    const mine = [], theirs = [];
    for (const code of DATA.plots[chat.id].marks) {
      const m = unpack(code);
      const side = m.me ? mine : theirs;
      side[m.day] = (side[m.day] ?? 0) + 1;
      most = Math.max(most, side[m.day]);
      lastDay = Math.max(lastDay, m.day);
    }
    counts[chat.id] = { mine, theirs };
  }

  const month = (day) => dateOfDay(day).toLocaleDateString("en-US", { month: "short", year: "numeric" });
  const axis = el("div", "axis");
  axis.append(el("span", "", month(0)), el("span", "", month(lastDay)));
  root.append(axis);

  const style = getComputedStyle(document.body);
  const ink = style.getPropertyValue("--ink"), them = style.getPropertyValue("--them");
  const list = el("ul", "chatlist");
  const hasWrapped = new Set(DATA.chats.map((c) => c.id));
  for (const chat of o.list) {
    const li = el("li");
    if (hasWrapped.has(chat.id)) {
      const a = el("a", "name", chat.title);
      a.href = "#chat=" + encodeURIComponent(chat.id);
      li.append(a);
    } else {
      li.append(el("span", "name", chat.title + (chat.isGroup ? " (group)" : "")));
    }
    li.append(el("span", "n", fmt(chat.total)));
    const canvas = el("canvas");
    canvas.width = 2200;
    canvas.height = 112;
    const ctx = canvas.getContext("2d");
    const column = canvas.width / (lastDay + 1);
    // Square root, so a quiet day still shows next to the busiest one.
    const heightOf = (n) => 54 * Math.sqrt((n ?? 0) / most);
    for (let day = 0; day <= lastDay; day++) {
      const up = heightOf(counts[chat.id].mine[day]), down = heightOf(counts[chat.id].theirs[day]);
      ctx.fillStyle = ink;
      ctx.fillRect(day * column, 55 - up, Math.max(1, column - 1), up);
      ctx.fillStyle = them;
      ctx.fillRect(day * column, 57, Math.max(1, column - 1), down);
    }
    li.append(canvas);
    list.append(li);
  }
  root.append(list);
}

// The chat page takes the colours of its slides.
function resetColors() {
  for (const name of ["--bg", "--ink", "--muted", "--line"]) document.body.style.removeProperty(name);
}

function showChat(c) {
  root.replaceChildren();
  const theme = themeFor(c.peakHour);
  document.body.style.setProperty("--bg", theme.ground);
  document.body.style.setProperty("--ink", theme.ink);
  document.body.style.setProperty("--muted", theme.ink + "b0");
  document.body.style.setProperty("--line", theme.ink + "50");
  const back = el("a", "back", "← all chats");
  back.href = "#";
  root.append(back, el("h1", "", "You & " + c.them));
  root.append(el("p", "muted", fmt(c.total) + " messages, " + range(c)));
  const grid = el("div", "slides");
  slidesFor(c).forEach((draw, i) => {
    const figure = el("figure");
    const canvas = el("canvas");
    canvas.width = W;
    canvas.height = H;
    drawSlide(canvas, draw, theme, c);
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

export function wrappedHtml(data: {
  overview: Overview;
  chats: ChatStats[];
  plots: Record<string, Plot>;
  epoch: number;
  initial: string | null;
}): string {
  return page("Wrapped", CSS, data, SCRIPT, `<main id="root"></main>`);
}
