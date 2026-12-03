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

export type Overview = {
  messages: number;
  chats: number;
  reelsSent: number;
  reelsReceived: number;
  list: { id: string; title: string; isGroup: boolean; total: number }[];
};

export function buildWrapped(db: DatabaseSync, anon: boolean): { overview: Overview; chats: ChatStats[] } {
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
    overview.list.push({ id: chat.id, title, isGroup, total: spoken.length });

    if (!isGroup) {
      const them = anon ? "them" : firstName(other);
      stats.push(chatStats(chat.id, them, owner, chatMessages, reactionsByChat.get(chat.id) ?? [], words.get(chat.id) ?? []));
    }
  }
  overview.list.sort((a, b) => b.total - a.total);
  stats.sort((a, b) => b.total - a.total);
  return { overview, chats: stats };
}

const CSS = `
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 24px 0 32px; }
.stat { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.stat b { display: block; font-size: 28px; letter-spacing: -0.02em; }
.chatlist { list-style: none; padding: 0; margin: 0; }
.chatlist li { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; padding: 10px 0; border-bottom: 1px solid var(--line); }
.chatlist .bar { grid-column: 1 / -1; height: 4px; background: var(--accent); border-radius: 2px; }
.chatlist a { font-weight: 600; text-decoration: none; }
.chatlist a:hover { text-decoration: underline; }
.slides { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 20px; margin-top: 24px; }
.slides figure { margin: 0; }
.slides canvas { width: 100%; height: auto; border-radius: 14px; display: block; box-shadow: 0 1px 3px rgba(0,0,0,.15); }
.slides button { margin-top: 8px; width: 100%; padding: 8px; font: inherit; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); cursor: pointer; }
.back { display: inline-block; margin-top: 8px; }
`;

const SCRIPT = String.raw`
// Every slide is a piece of the DM thread: their side on the left, yours on the right,
// and a bubble's width carries the number. The ground is the light of the hour this chat peaks.
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", Arial, sans-serif';
const W = 1080, H = 1920, X = 72, MAX = W - 2 * X;
const THEMES = [
  { until: 5, ground: "#0b0c16", them: "#23263a", you: "#ff5a36", ink: "#f3f0ea", youInk: "#1a0a05" }, // small hours
  { until: 10, ground: "#d9e4ea", them: "#ffffff", you: "#2340ff", ink: "#0f1420", youInk: "#ffffff" }, // morning window
  { until: 17, ground: "#ffd23f", them: "#fff1b8", you: "#16130c", ink: "#16130c", youInk: "#ffd23f" }, // afternoon
  { until: 21, ground: "#ff7440", them: "#ffb08a", you: "#2b0f3a", ink: "#1e0b0a", youInk: "#ffd9c7" }, // evening
  { until: 24, ground: "#1c1442", them: "#322a6b", you: "#ff5a36", ink: "#f4f0ff", youInk: "#1a0a05" }, // late night
];
const themeFor = (hour) => THEMES.find((t) => hour < t.until);
const root = document.getElementById("root");

const fmt = (n) => n.toLocaleString("en-US");
const monthName = (key) => key ? new Date(key + "T12:00").toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "";
const shortMonth = (key) => new Date(key + "-15T12:00").toLocaleDateString("en-US", { month: "short" });
const dayName = (key) => key ? new Date(key + "T12:00").toLocaleDateString("en-US", { day: "numeric", month: "short" }) : "";
function lag(minutes) {
  if (minutes === null) return "n/a";
  if (minutes < 1) return Math.round(minutes * 60) + " sec";
  if (minutes < 90) return Math.round(minutes) + " min";
  return (Math.round(minutes / 6) / 10) + " h";
}

function font(ctx, weight, size) {
  ctx.font = weight + " " + size + "px " + FONT;
}

// Shrinks the font until text fits maxWidth. Returns the size used.
function fit(ctx, text, weight, start, maxWidth) {
  let size = start;
  font(ctx, weight, size);
  while (size > 28 && ctx.measureText(text).width > maxWidth) {
    size -= 4;
    font(ctx, weight, size);
  }
  return size;
}

function wrap(ctx, text, x, y, maxWidth, lineHeight) {
  let line = "";
  for (const word of text.split(" ")) {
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

// The question each slide answers, set like the grey time divider in a thread.
function divider(ctx, t, text) {
  font(ctx, "600", 34);
  ctx.letterSpacing = "4px";
  ctx.textAlign = "center";
  ctx.fillStyle = t.ink;
  ctx.globalAlpha = 0.55;
  ctx.fillText(text.toUpperCase(), W / 2, 170);
  ctx.globalAlpha = 1;
  ctx.letterSpacing = "0px";
  ctx.textAlign = "left";
}

// A message bubble. side "you" sits on the right, "them" on the left.
function bubble(ctx, t, side, y, width, height, text, size) {
  const x = side === "you" ? W - X - width : X;
  ctx.fillStyle = side === "you" ? t.you : t.them;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, Math.min(52, height / 2));
  ctx.fill();
  if (!text) return x;
  ctx.fillStyle = side === "you" ? t.youInk : t.ink;
  fit(ctx, text, "600", size, width - 64);
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 32, y + height / 2 + 2);
  ctx.textBaseline = "alphabetic";
  return x;
}

// A reaction sits on the bubble's lower corner, like it does in the app.
function badge(ctx, t, x, y, emoji) {
  ctx.fillStyle = t.ground;
  ctx.beginPath();
  ctx.roundRect(x - 8, y - 8, 132, 104, 52);
  ctx.fill();
  ctx.fillStyle = t.them;
  ctx.beginPath();
  ctx.roundRect(x, y, 116, 88, 44);
  ctx.fill();
  font(ctx, "400", 56);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(emoji, x + 58, y + 48);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
}

function statement(ctx, t, big, sub, y) {
  ctx.fillStyle = t.ink;
  const size = fit(ctx, big, "800", 280, MAX);
  ctx.fillText(big, X - size * 0.04, y);
  font(ctx, "500", 54);
  return wrap(ctx, sub, X, y + 100, MAX, 70);
}

// Two bubbles, their number left and yours right, widths in proportion.
function twoSided(ctx, t, them, you, y, emojis) {
  const max = Math.max(1, them.value, you.value);
  const widthOf = (v) => 380 + (MAX - 380) * v / max;
  const h = 170;
  const left = bubble(ctx, t, "them", y, widthOf(them.value), h, them.text, 56);
  const right = bubble(ctx, t, "you", y + h + 90, widthOf(you.value), h, you.text, 56);
  if (emojis && emojis[0]) badge(ctx, t, left + 40, y + h - 30, emojis[0]);
  if (emojis && emojis[1]) badge(ctx, t, W - X - 40 - 116, y + 2 * h + 60, emojis[1]);
}

function slidesFor(c) {
  const slides = [];
  const months = c.months.slice(-12);

  slides.push((ctx, t) => {
    ctx.fillStyle = t.them;
    ctx.beginPath();
    ctx.arc(X + 64, 236, 64, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = t.ink;
    font(ctx, "700", 64);
    ctx.textAlign = "center";
    ctx.fillText(c.them.charAt(0).toUpperCase(), X + 64, 258);
    ctx.textAlign = "left";
    fit(ctx, c.them, "800", 92, MAX - 170);
    ctx.fillText(c.them, X + 160, 240);
    font(ctx, "500", 38);
    ctx.globalAlpha = 0.65;
    ctx.fillText(fmt(c.total) + " messages since " + monthName(c.since), X + 160, 296);
    ctx.globalAlpha = 1;
    // One bubble per month: on the side of whoever texted more, as wide as the month was busy.
    const most = Math.max(1, ...months.map((m) => m.me + m.them));
    const top = 420, room = 1640 - top;
    const row = Math.min(124, room / Math.max(1, months.length));
    months.forEach((m, i) => {
      const side = m.me >= m.them ? "you" : "them";
      const width = 300 + (MAX - 300) * (m.me + m.them) / most;
      bubble(ctx, t, side, top + i * row, width, row - 22, shortMonth(m.month) + "   " + fmt(m.me + m.them), Math.min(46, row * 0.42));
    });
  });

  const startTotal = c.starts.me + c.starts.them;
  if (startTotal > 0) {
    slides.push((ctx, t) => {
      divider(ctx, t, "who texts first");
      const youMore = c.starts.me >= c.starts.them;
      const pct = Math.round(100 * Math.max(c.starts.me, c.starts.them) / startTotal);
      statement(ctx, t, pct + "%", "of your conversations start with " + (youMore ? "you" : c.them) + ".", 700);
      twoSided(ctx, t, { value: c.starts.them, text: c.them + " started " + fmt(c.starts.them) }, { value: c.starts.me, text: "You started " + fmt(c.starts.me) }, 1040);
    });
  }

  if (c.replyMinutes.me !== null || c.replyMinutes.them !== null) {
    slides.push((ctx, t) => {
      divider(ctx, t, "reply time");
      statement(ctx, t, lag(c.replyMinutes.me), "is how long you usually take to answer " + c.them + ".", 700);
      twoSided(ctx, t, { value: c.replyMinutes.them ?? 0, text: c.them + " replies in " + lag(c.replyMinutes.them) }, { value: c.replyMinutes.me ?? 0, text: "You reply in " + lag(c.replyMinutes.me) }, 1040);
    });
  }

  slides.push((ctx, t) => {
    divider(ctx, t, "peak hour");
    ctx.fillStyle = t.ink;
    const label = String(c.peakHour).padStart(2, "0") + ":00";
    font(ctx, "800", 300);
    ctx.textAlign = "center";
    ctx.fillText(label, W / 2, 620);
    font(ctx, "500", 54);
    ctx.fillText("is when this chat comes alive", W / 2, 730);
    ctx.textAlign = "left";
    // Each hour is a column of stacked pills, one pill per slice of messages.
    const max = Math.max(1, ...c.hours);
    const col = MAX / 24, pill = 26, gap = 8, base = 1640, most = 22;
    c.hours.forEach((n, h) => {
      const count = n === 0 ? 0 : Math.max(1, Math.round(most * n / max));
      ctx.fillStyle = h === c.peakHour ? t.you : t.them;
      for (let k = 0; k < count; k++) {
        ctx.beginPath();
        ctx.roundRect(X + h * col + 4, base - (k + 1) * (pill + gap), col - 8, pill, pill / 2);
        ctx.fill();
      }
    });
    ctx.fillStyle = t.ink;
    ctx.globalAlpha = 0.6;
    font(ctx, "500", 34);
    for (const h of [0, 6, 12, 18]) ctx.fillText(String(h).padStart(2, "0"), X + h * col + 4, base + 56);
    ctx.globalAlpha = 1;
  });

  if (c.streak.days > 1) {
    slides.push((ctx, t) => {
      divider(ctx, t, "longest streak");
      const end = statement(ctx, t, c.streak.days + " days", "in a row, " + dayName(c.streak.from) + " to " + dayName(c.streak.to) + ". Not one day without a message.", 700);
      // One pill per day of the streak, a week to a row. Pills shrink so a year still fits.
      const days = c.streak.days;
      const cell = MAX / 7, rows = Math.ceil(days / 7);
      const step = Math.min(66, (1680 - end - 40) / rows);
      const pillH = Math.max(3, step * 0.8);
      for (let d = 0; d < days; d++) {
        ctx.fillStyle = d === days - 1 ? t.you : t.them;
        ctx.beginPath();
        ctx.roundRect(X + (d % 7) * cell + 5, end + 40 + Math.floor(d / 7) * step, cell - 10, pillH, pillH / 2);
        ctx.fill();
      }
    });
  }

  if (c.words.length > 0) {
    slides.push((ctx, t) => {
      divider(ctx, t, "words only you two use");
      let y = 280;
      for (const w of c.words.slice(0, 6)) {
        font(ctx, "700", 76);
        const width = Math.min(MAX, ctx.measureText(w.word).width + 64 + 200);
        bubble(ctx, t, "them", y, width, 150, w.word, 76);
        ctx.fillStyle = t.ink;
        ctx.globalAlpha = 0.6;
        font(ctx, "500", 40);
        ctx.textAlign = "right";
        ctx.fillText("×" + fmt(w.count), X + width - 32, y + 92);
        ctx.textAlign = "left";
        ctx.globalAlpha = 1;
        y += 182;
      }
      // The message box, with the top word half typed.
      const boxY = 1560;
      ctx.strokeStyle = t.ink;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.roundRect(X, boxY, MAX, 128, 64);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = t.ink;
      font(ctx, "500", 52);
      const typed = c.words[0].word;
      ctx.fillText(typed, X + 48, boxY + 82);
      ctx.fillStyle = t.you;
      ctx.fillRect(X + 56 + ctx.measureText(typed).width, boxY + 32, 6, 66);
    });
  }

  if (c.reels.me + c.reels.them > 0) {
    slides.push((ctx, t) => {
      divider(ctx, t, "reel balance");
      const youMore = c.reels.me >= c.reels.them;
      statement(ctx, t, c.reels.me + " : " + c.reels.them, (youMore ? "You are the one feeding this chat reels." : c.them + " keeps this chat in reels."), 640);
      twoSided(ctx, t, { value: c.reels.them, text: c.them + " sent " + fmt(c.reels.them) }, { value: c.reels.me, text: "You sent " + fmt(c.reels.me) }, 1040);
    });
  }

  if (c.reactions.me.count + c.reactions.them.count > 0) {
    slides.push((ctx, t) => {
      divider(ctx, t, "reactions");
      const top = c.reactions.them.top || c.reactions.me.top || "";
      statement(ctx, t, fmt(c.reactions.me.count + c.reactions.them.count), "reactions between you, mostly " + top + ".", 700);
      twoSided(ctx, t, { value: c.reactions.them.count, text: c.them + " reacted " + fmt(c.reactions.them.count) }, { value: c.reactions.me.count, text: "You reacted " + fmt(c.reactions.me.count) }, 1040, [c.reactions.them.top, c.reactions.me.top]);
    });
  }
  return slides;
}

function drawSlide(canvas, draw, theme) {
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = theme.ground;
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = "alphabetic";
  draw(ctx, theme);
  ctx.fillStyle = theme.ink;
  ctx.globalAlpha = 0.5;
  font(ctx, "600", 34);
  ctx.textAlign = "center";
  ctx.fillText("leftonread", W / 2, H - 90);
  ctx.textAlign = "left";
  ctx.globalAlpha = 1;
}

function showOverview() {
  root.replaceChildren();
  const o = DATA.overview;
  root.append(el("h1", "", "Your Instagram, wrapped"));
  root.append(el("p", "muted", "Pick a chat to see its story slides."));
  const stats = el("div", "stats");
  for (const [label, value] of [["messages", o.messages], ["chats", o.chats], ["reels sent", o.reelsSent], ["reels received", o.reelsReceived]]) {
    const card = el("div", "stat");
    card.append(el("b", "", fmt(value)), el("span", "muted", label));
    stats.append(card);
  }
  root.append(stats);
  const list = el("ul", "chatlist");
  const max = o.list.length ? o.list[0].total : 1;
  const hasWrapped = new Set(DATA.chats.map((c) => c.id));
  for (const chat of o.list) {
    const li = el("li");
    if (hasWrapped.has(chat.id)) {
      const a = el("a", "", chat.title);
      a.href = "#chat=" + encodeURIComponent(chat.id);
      li.append(a);
    } else {
      li.append(el("span", "", chat.title + (chat.isGroup ? "  (group)" : "")));
    }
    li.append(el("span", "muted", fmt(chat.total)));
    const bar = el("div", "bar");
    bar.style.width = Math.max(0.5, 100 * chat.total / max) + "%";
    li.append(bar);
    list.append(li);
  }
  root.append(list);
}

function showChat(c) {
  root.replaceChildren();
  const back = el("a", "back muted", "← all chats");
  back.href = "#";
  root.append(back, el("h1", "", "You & " + c.them));
  root.append(el("p", "muted", fmt(c.total) + " messages, " + monthName(c.since) + " to " + monthName(c.until)));
  const grid = el("div", "slides");
  const theme = themeFor(c.peakHour);
  slidesFor(c).forEach((draw, i) => {
    const figure = el("figure");
    const canvas = el("canvas");
    canvas.width = 1080;
    canvas.height = 1920;
    drawSlide(canvas, draw, theme);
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
