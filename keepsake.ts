// Keepsake: the moments worth keeping from one chat, laid out as an A5 booklet you edit, then print.
import type { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { extractZip, getOwner, getSources } from "./ingest.ts";
import { isLaugh } from "./reels.ts";
import { wordsOnlyHere } from "./wrapped.ts";
import { firstName, page } from "./page.ts";

const MINUTE = 60 * 1000;
const SPOKEN = new Set(["text", "reel", "share", "photo", "video", "audio", "call"]);

type Row = { id: number; chat_id: string; sender: string; ts: number; content: string; kind: string; link: string | null; caption: string | null; reactions: number };
export type Line = { who: string; text: string; ts: number };
export type Moment = { id: string; ts: number; title: string; note: string; lines: Line[]; photo: string | null };
export type Chapter = { id: string; title: string; moments: Moment[] };
export type Keepsake = { chatId: string; title: string; since: number; until: number; total: number; chapters: Chapter[] };

const FIRST_PHRASES: [string, RegExp][] = [
  ["The first “miss you”", /\bmiss (you|u|ya)\b|μου λε[ιί]π/i],
  ["The first “love you”", /\b(love|luv) (you|u|ya)\b|σ.?αγαπ[αά]/i],
];

function lineText(m: Row): string {
  if (m.kind === "reel") return "sent a reel" + (m.caption ? ": " + m.caption.split("\n")[0].slice(0, 120) : "");
  if (m.kind === "share") return "sent a link";
  if (m.kind === "photo") return "sent a photo";
  if (m.kind === "video") return "sent a video";
  if (m.kind === "audio") return "sent a voice note";
  if (m.kind === "call") return "called";
  return m.content;
}

// The moment itself plus up to three replies that came within ten minutes.
function withContext(messages: Row[], index: number, who: (sender: string) => string): Line[] {
  const lines: Line[] = [];
  const start = messages[index];
  for (let i = index; i < messages.length && lines.length < 4; i++) {
    if (messages[i].ts - start.ts > 10 * MINUTE) break;
    lines.push({ who: who(messages[i].sender), text: lineText(messages[i]), ts: messages[i].ts });
  }
  return lines;
}

// How hard a message landed: reactions, plus everyone else who laughed within five minutes.
export function landed(messages: Row[], index: number): number {
  const m = messages[index];
  const laughed = new Set<string>();
  for (let i = index + 1; i < messages.length && messages[i].ts - m.ts <= 5 * MINUTE; i++) {
    if (messages[i].sender !== m.sender && messages[i].kind === "text" && isLaugh(messages[i].content)) laughed.add(messages[i].sender);
  }
  return m.reactions + laughed.size;
}

export function findMoments(messages: Row[], who: (sender: string) => string, jokes: { word: string; count: number }[]): Chapter[] {
  const firsts: Moment[] = [];
  const addFirst = (title: string, index: number) => {
    if (index < 0) return;
    const m = messages[index];
    firsts.push({ id: "first-" + m.id, ts: m.ts, title, note: "", lines: withContext(messages, index, who), photo: m.kind === "photo" ? m.link : null });
  };
  addFirst("The very first message", 0);
  addFirst("The first reel", messages.findIndex((m) => m.kind === "reel"));
  addFirst("The first photo", messages.findIndex((m) => m.kind === "photo"));
  addFirst("The first voice note", messages.findIndex((m) => m.kind === "audio"));
  addFirst("The first call", messages.findIndex((m) => m.kind === "call"));
  for (const [title, re] of FIRST_PHRASES) addFirst(title, messages.findIndex((m) => m.kind === "text" && re.test(m.content)));
  firsts.sort((a, b) => a.ts - b.ts);

  const scored = messages.map((m, i) => ({ i, score: m.kind === "photo" ? 0 : landed(messages, i) })).filter((s) => s.score >= 2);
  scored.sort((a, b) => b.score - a.score || messages[a.i].ts - messages[b.i].ts);
  const moments: Moment[] = scored.slice(0, 12).map(({ i, score }) => ({
    id: "moment-" + messages[i].id,
    ts: messages[i].ts,
    title: new Date(messages[i].ts).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
    note: score + " reactions and laughs",
    lines: withContext(messages, i, who),
    photo: null,
  }));
  moments.sort((a, b) => a.ts - b.ts);

  const inside: Moment[] = [];
  for (const { word, count } of jokes.slice(0, 6)) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");
    const index = messages.findIndex((m) => m.kind === "text" && re.test(m.content));
    if (index < 0) continue;
    inside.push({ id: "joke-" + word, ts: messages[index].ts, title: `“${word}” is born`, note: `said ${count} times since`, lines: withContext(messages, index, who), photo: null });
  }

  // One photo per month: the one with the most reactions, the earliest on a tie.
  const bestPerMonth = new Map<string, number>();
  const firstPhoto = messages.findIndex((m) => m.kind === "photo");
  messages.forEach((m, i) => {
    // The first photo already has its own page in Firsts.
    if (m.kind !== "photo" || !m.link || i === firstPhoto) return;
    const d = new Date(m.ts);
    const month = `${d.getFullYear()}-${d.getMonth()}`;
    const best = bestPerMonth.get(month);
    if (best === undefined || m.reactions > messages[best].reactions) bestPerMonth.set(month, i);
  });
  const photos: Moment[] = [...bestPerMonth.values()].map((i) => ({
    id: "photo-" + messages[i].id,
    ts: messages[i].ts,
    title: new Date(messages[i].ts).toLocaleDateString("en-GB", { month: "long", year: "numeric" }),
    note: who(messages[i].sender) + " sent it",
    lines: [],
    photo: messages[i].link,
  }));
  photos.sort((a, b) => a.ts - b.ts);

  return [
    { id: "firsts", title: "Firsts", moments: firsts },
    { id: "moments", title: "Moments that landed", moments },
    { id: "jokes", title: "Inside jokes", moments: inside },
    { id: "photos", title: "A photo a month", moments: photos },
  ].filter((c) => c.moments.length > 0);
}

// Photos stay inside the export. Pull only the ones the booklet uses into mediaDir
// and hand back file:// URLs. Photos that cannot be found are dropped.
function resolvePhotos(db: DatabaseSync, uris: string[], mediaDir: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const source of getSources(db)) {
    const missing = uris.filter((uri) => !found.has(uri));
    if (missing.length === 0) break;
    if (!existsSync(source)) continue;
    let root = source;
    if (!statSync(source).isDirectory()) {
      root = mediaDir;
      mkdirSync(mediaDir, { recursive: true });
      extractZip(source, mediaDir, missing);
    }
    for (const uri of missing) {
      const path = join(root, uri);
      if (existsSync(path)) found.set(uri, pathToFileURL(path).href);
    }
  }
  return found;
}

export function buildKeepsake(db: DatabaseSync, chatId: string, anon: boolean, mediaDir: string): Keepsake {
  const owner = getOwner(db);
  const chat = db.prepare("SELECT title, is_group, participants FROM chats WHERE id = ?").get(chatId) as { title: string; is_group: number; participants: string };
  const other = (JSON.parse(chat.participants) as string[]).find((name) => name !== owner) ?? chat.title;
  const who = (sender: string) => (sender === owner ? "You" : anon ? "them" : firstName(sender));

  const messages = (
    db
      .prepare(
        "SELECT m.id, m.chat_id, m.sender, m.ts, m.content, m.kind, m.link, m.caption, (SELECT COUNT(*) FROM reactions r WHERE r.message_id = m.id) AS reactions FROM messages m WHERE m.chat_id = ? ORDER BY m.ts",
      )
      .all(chatId) as Row[]
  ).filter((m) => SPOKEN.has(m.kind));
  if (messages.length === 0) throw new Error("that chat has no messages.");

  const textByChat = new Map<string, string[]>();
  for (const row of db.prepare("SELECT chat_id, content FROM messages WHERE kind = 'text'").all() as { chat_id: string; content: string }[]) {
    if (!textByChat.has(row.chat_id)) textByChat.set(row.chat_id, []);
    textByChat.get(row.chat_id)!.push(row.content);
  }
  const jokes = wordsOnlyHere(textByChat).get(chatId) ?? [];

  const chapters = findMoments(messages, who, jokes);
  const uris = chapters.flatMap((c) => c.moments.map((m) => m.photo)).filter((uri): uri is string => uri !== null);
  const files = resolvePhotos(db, uris, mediaDir);
  for (const chapter of chapters) {
    for (const moment of chapter.moments) {
      if (moment.photo) moment.photo = files.get(moment.photo) ?? null;
    }
    // A photo moment with no photo has nothing left to show.
    if (chapter.id === "photos") chapter.moments = chapter.moments.filter((m) => m.photo);
  }

  const them = anon ? "them" : chat.is_group === 1 ? chat.title : firstName(other);
  return {
    chatId,
    title: chat.is_group === 1 ? them : "You & " + them,
    since: messages[0].ts,
    until: messages[messages.length - 1].ts,
    total: messages.length,
    chapters: chapters.filter((c) => c.moments.length > 0),
  };
}

const CSS = `
.toolbar { position: sticky; top: 0; z-index: 2; display: flex; gap: 8px; align-items: center; padding: 12px 0; background: var(--bg); border-bottom: 1px solid var(--line); }
.toolbar button { font: inherit; padding: 8px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); cursor: pointer; }
.toolbar .primary { background: var(--ink); color: var(--bg); border-color: var(--ink); }
.toolbar .muted { margin-left: auto; font-size: 14px; }
.cover { padding: 48px 0 24px; }
.cover input { font: inherit; font-size: 44px; font-weight: 800; letter-spacing: -0.02em; border: none; background: transparent; color: var(--ink); width: 100%; padding: 0; }
.chapter { margin-top: 40px; }
.chapter > header { display: flex; align-items: center; gap: 8px; border-bottom: 2px solid var(--ink); padding-bottom: 6px; }
.chapter > header h2 { margin: 0; flex: 1; font-size: 26px; }
.chapter > header button { font: inherit; border: 1px solid var(--line); border-radius: 6px; background: var(--card); color: var(--ink); cursor: pointer; padding: 2px 10px; }
.moment { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; margin-top: 14px; break-inside: avoid; }
.moment.dropped { opacity: 0.35; }
.moment h3 { margin: 0; font-size: 18px; }
.moment .note { font-size: 13px; }
.moment label { float: right; font-size: 14px; cursor: pointer; }
.moment img { display: block; max-width: 100%; max-height: 420px; margin: 12px auto 0; border-radius: 6px; }
.line { margin: 6px 0 0; overflow-wrap: anywhere; }
.line b { margin-right: 6px; }
.moment textarea { width: 100%; margin-top: 10px; font: inherit; font-style: italic; padding: 8px; border: 1px dashed var(--line); border-radius: 6px; background: transparent; color: var(--ink); resize: vertical; }
.caption-print { display: none; font-style: italic; margin: 10px 0 0; }
@page { size: A5; margin: 14mm 12mm; }
@media print {
  :root { --bg: #fff; --ink: #111; --card: #fff; --line: #ddd; --muted: #666; }
  main { padding: 0; max-width: none; }
  .toolbar, .chapter > header button, .moment label, .moment textarea, .moment.dropped, .chapter.empty { display: none !important; }
  .caption-print { display: block; }
  .cover { height: 170mm; display: flex; flex-direction: column; justify-content: flex-end; padding: 0; }
  .chapter { break-before: page; margin-top: 0; }
  .moment { border: none; border-radius: 0; padding: 0; margin-top: 10mm; }
  .moment img { max-height: 120mm; }
}
`;

const SCRIPT = String.raw`
const KEY = "lor-keepsake-" + DATA.chatId;
const fmt = (n) => n.toLocaleString("en-US");
const month = (ts) => new Date(ts).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const time = (ts) => new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved) {
      for (const c of DATA.chapters) if (!saved.order.includes(c.id)) saved.order.push(c.id);
      return saved;
    }
  } catch {}
  return { title: DATA.title, order: DATA.chapters.map((c) => c.id), dropped: {}, captions: {} };
}
let picks = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(picks)); } catch {}
}

const root = document.getElementById("root");

function render() {
  root.replaceChildren();
  const toolbar = el("div", "toolbar");
  const print = el("button", "primary", "Save PDF");
  print.onclick = () => window.print();
  const reset = el("button", "", "Reset picks");
  reset.onclick = () => {
    if (!confirm("Undo every keep, drop, caption and reorder?")) return;
    picks = { title: DATA.title, order: DATA.chapters.map((c) => c.id), dropped: {}, captions: {} };
    save();
    render();
  };
  const kept = DATA.chapters.flatMap((c) => c.moments).filter((m) => !picks.dropped[m.id]).length;
  toolbar.append(print, reset, el("span", "muted", kept + " moments kept. Print as A5."));
  root.append(toolbar);

  const cover = el("section", "cover");
  const title = el("input");
  title.value = picks.title;
  title.oninput = () => { picks.title = title.value; save(); };
  cover.append(title, el("p", "muted", fmt(DATA.total) + " messages, " + month(DATA.since) + " to " + month(DATA.until)));
  root.append(cover);

  const chapters = picks.order.map((id) => DATA.chapters.find((c) => c.id === id)).filter(Boolean);
  chapters.forEach((chapter, index) => {
    const section = el("section", "chapter");
    if (chapter.moments.every((m) => picks.dropped[m.id])) section.classList.add("empty");
    const header = el("header");
    header.append(el("h2", "", chapter.title));
    const move = (step) => {
      const order = chapters.map((c) => c.id);
      const target = index + step;
      if (target < 0 || target >= order.length) return;
      [order[index], order[target]] = [order[target], order[index]];
      picks.order = order;
      save();
      render();
    };
    const up = el("button", "", "↑");
    up.title = "Move chapter up";
    up.onclick = () => move(-1);
    const down = el("button", "", "↓");
    down.title = "Move chapter down";
    down.onclick = () => move(1);
    header.append(up, down);
    section.append(header);

    for (const m of chapter.moments) {
      const card = el("article", "moment" + (picks.dropped[m.id] ? " dropped" : ""));
      const label = el("label");
      const keep = el("input");
      keep.type = "checkbox";
      keep.checked = !picks.dropped[m.id];
      keep.onchange = () => {
        if (keep.checked) delete picks.dropped[m.id];
        else picks.dropped[m.id] = true;
        save();
        render();
      };
      label.append(keep, " keep");
      card.append(label, el("h3", "", m.title));
      if (m.note) card.append(el("div", "note muted", m.note));
      for (const line of m.lines) {
        const p = el("p", "line");
        p.append(el("b", "", line.who), line.text, el("span", "muted", "  " + time(line.ts)));
        card.append(p);
      }
      if (m.photo) {
        const img = el("img");
        img.src = m.photo;
        img.alt = "Photo from " + m.title;
        img.loading = "lazy";
        card.append(img);
      }
      const caption = el("textarea");
      caption.rows = 2;
      caption.placeholder = "Add a caption (optional)";
      caption.setAttribute("aria-label", "Caption for " + m.title);
      caption.value = picks.captions[m.id] ?? "";
      const printed = el("p", "caption-print", caption.value);
      caption.oninput = () => {
        picks.captions[m.id] = caption.value;
        printed.textContent = caption.value;
        save();
      };
      card.append(caption, printed);
      section.append(card);
    }
    root.append(section);
  });
}
render();
`;

export function keepsakeHtml(keepsake: Keepsake): string {
  return page("Keepsake", CSS, keepsake, SCRIPT, `<main id="root"></main>`);
}
