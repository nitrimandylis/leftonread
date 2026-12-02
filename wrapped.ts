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

  for (let i = 0; i < spoken.length; i++) {
    const m = spoken[i];
    const who = side(m.sender);
    sent[who]++;
    if (m.kind === "reel") reels[who]++;
    hours[new Date(m.ts).getHours()]++;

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
const PALETTE = [["#d6452b", "#fff6ec"], ["#1b1a17", "#f4f1ea"], ["#2f5d50", "#eef5ea"], ["#e8b93a", "#1b1a17"], ["#3a4fa0", "#f2f0ff"], ["#f4f1ea", "#1b1a17"], ["#7b2d42", "#ffe9ee"], ["#0f6e8c", "#e9f8ff"]];
const FONT = '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif';
const root = document.getElementById("root");

const fmt = (n) => n.toLocaleString("en-US");
const monthName = (key) => key ? new Date(key + "T12:00").toLocaleDateString("en-US", { month: "short", year: "numeric" }) : "";
const dayName = (key) => key ? new Date(key + "T12:00").toLocaleDateString("en-US", { day: "numeric", month: "short" }) : "";
function lag(minutes) {
  if (minutes === null) return "n/a";
  if (minutes < 1) return Math.round(minutes * 60) + " sec";
  if (minutes < 90) return Math.round(minutes) + " min";
  return (Math.round(minutes / 6) / 10) + " h";
}

function slidesFor(c) {
  const slides = [];
  slides.push({ kicker: "leftonread wrapped", big: "You & " + c.them, sub: fmt(c.total) + " messages since " + monthName(c.since) });
  const startTotal = c.starts.me + c.starts.them;
  if (startTotal > 0) {
    const youMore = c.starts.me >= c.starts.them;
    const pct = Math.round(100 * Math.max(c.starts.me, c.starts.them) / startTotal);
    slides.push({ kicker: "who texts first", big: pct + "%", sub: (youMore ? "of conversations start with you" : "of conversations start with " + c.them), bars: [["You", c.starts.me], [c.them, c.starts.them]] });
  }
  if (c.replyMinutes.me !== null || c.replyMinutes.them !== null) {
    slides.push({ kicker: "reply time", big: lag(c.replyMinutes.me), sub: "is how long you take to reply. " + c.them + " takes " + lag(c.replyMinutes.them) + "." });
  }
  slides.push({ kicker: "peak hour", big: String(c.peakHour).padStart(2, "0") + ":00", sub: "is when this chat comes alive", hours: c.hours });
  if (c.streak.days > 1) {
    slides.push({ kicker: "longest streak", big: c.streak.days + " days", sub: "in a row, " + dayName(c.streak.from) + " to " + dayName(c.streak.to) });
  }
  if (c.words.length > 0) {
    slides.push({ kicker: "words only you two use", list: c.words.map((w) => w.word + "  ×" + w.count) });
  }
  if (c.reels.me + c.reels.them > 0) {
    slides.push({ kicker: "reel balance", big: c.reels.me + " : " + c.reels.them, sub: "reels you sent vs reels " + c.them + " sent", bars: [["You", c.reels.me], [c.them, c.reels.them]] });
  }
  if (c.reactions.me.count + c.reactions.them.count > 0) {
    const line = (name, r) => name + ": " + fmt(r.count) + (r.top ? ", mostly " + r.top : "");
    slides.push({ kicker: "reactions", list: [line("You", c.reactions.me), line(c.them, c.reactions.them)] });
  }
  return slides;
}

function fitFont(ctx, text, weight, start, maxWidth) {
  let size = start;
  ctx.font = weight + " " + size + "px " + FONT;
  while (size > 40 && ctx.measureText(text).width > maxWidth) {
    size -= 8;
    ctx.font = weight + " " + size + "px " + FONT;
  }
  return size;
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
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

function drawSlide(canvas, s, index) {
  const ctx = canvas.getContext("2d");
  const [bg, ink] = PALETTE[index % PALETTE.length];
  const W = 1080, H = 1920, X = 90, MAX = W - 2 * X;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = ink;
  ctx.textBaseline = "alphabetic";

  ctx.font = "600 44px " + FONT;
  ctx.globalAlpha = 0.7;
  ctx.fillText(s.kicker.toUpperCase(), X, 220);
  ctx.globalAlpha = 1;

  let y = 760;
  if (s.big) {
    const size = fitFont(ctx, s.big, "800", 220, MAX);
    ctx.fillText(s.big, X, y);
    y += size * 0.6;
  }
  if (s.sub) {
    ctx.font = "500 56px " + FONT;
    y = wrapText(ctx, s.sub, X, y + 40, MAX, 72);
  }
  if (s.list) {
    y = 520;
    for (const item of s.list) {
      fitFont(ctx, item, "700", 84, MAX);
      ctx.fillText(item, X, y);
      y += 130;
    }
  }
  if (s.bars) {
    const max = Math.max(1, ...s.bars.map((b) => b[1]));
    y = Math.max(y + 80, 1250);
    for (const [label, value] of s.bars) {
      ctx.font = "600 48px " + FONT;
      ctx.fillText(label + "  " + fmt(value), X, y);
      ctx.globalAlpha = 0.25;
      ctx.fillRect(X, y + 30, MAX, 36);
      ctx.globalAlpha = 1;
      ctx.fillRect(X, y + 30, MAX * value / max, 36);
      y += 180;
    }
  }
  if (s.hours) {
    const max = Math.max(1, ...s.hours);
    const barWidth = MAX / 24;
    const base = 1650;
    s.hours.forEach((n, h) => {
      const height = 420 * n / max;
      ctx.globalAlpha = h === Number(s.big.slice(0, 2)) ? 1 : 0.35;
      ctx.fillRect(X + h * barWidth + 4, base - height, barWidth - 8, height);
    });
    ctx.globalAlpha = 0.7;
    ctx.font = "500 36px " + FONT;
    ctx.fillText("00", X, base + 60);
    ctx.fillText("12", X + 12 * barWidth, base + 60);
    ctx.fillText("23", X + 23 * barWidth, base + 60);
    ctx.globalAlpha = 1;
  }
  ctx.font = "600 36px " + FONT;
  ctx.globalAlpha = 0.6;
  ctx.fillText("leftonread", X, H - 110);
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
  slidesFor(c).forEach((s, i) => {
    const figure = el("figure");
    const canvas = el("canvas");
    canvas.width = 1080;
    canvas.height = 1920;
    drawSlide(canvas, s, i);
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
