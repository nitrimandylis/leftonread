// Reels best-of: every shared reel, ranked by how it landed, with search.
import type { DatabaseSync } from "node:sqlite";
import { getOwner } from "./ingest.ts";
import { firstName, page } from "./page.ts";

const LAUGH_WINDOW = 30 * 60 * 1000;
const LAUGH_RE = /(ha){2,}|(ah){2,}|(χα){2,}|(xa){2,}|(χε){2,}|(xe){2,}|(ja){2,}|\blo+l\b|\blmf?ao|\bxd+\b|😂|🤣|💀|😭/i;

// A crying-laughing reaction says more than a polite heart.
const REACTION_WEIGHT: Record<string, number> = { "😂": 3, "🤣": 3, "💀": 3, "😭": 3, "❤️": 2, "❤": 2, "😍": 2, "🔥": 2 };

export function isLaugh(text: string): boolean {
  return LAUGH_RE.test(text);
}

export function reactionWeight(emoji: string): number {
  return REACTION_WEIGHT[emoji] ?? 1;
}

export type Reel = {
  code: string;
  caption: string;
  creator: string;
  ts: number; // first time it was shared
  month: string;
  from: string; // who shared it first
  chats: string[]; // every chat it was sent to
  senders: string[];
  reactions: Record<string, number>;
  laughs: number;
  score: number;
};

type Row = { id: number; chat_id: string; sender: string; ts: number; content: string; kind: string; caption: string | null; creator: string | null; reel: string | null };

export function scoreReel(reactions: Record<string, number>, laughs: number, chatCount: number): number {
  let score = 0;
  for (const emoji in reactions) score += reactionWeight(emoji) * reactions[emoji];
  return score + 2 * laughs + 1.5 * (chatCount - 1);
}

export function buildReels(db: DatabaseSync, anon: boolean): Reel[] {
  const owner = getOwner(db);
  const titles = new Map<string, string>();
  let anonNumber = 0;
  for (const chat of db.prepare("SELECT id, title, is_group, participants FROM chats").all() as { id: string; title: string; is_group: number; participants: string }[]) {
    anonNumber++;
    const other = (JSON.parse(chat.participants) as string[]).find((name) => name !== owner) ?? chat.title;
    let title = chat.is_group === 1 ? chat.title : firstName(other);
    if (anon) title = `chat ${anonNumber}`;
    titles.set(chat.id, title);
  }
  const person = (name: string) => (name === owner ? "You" : anon ? "them" : firstName(name));

  const reactionsByMessage = new Map<number, string[]>();
  const reactionRows = db
    .prepare("SELECT r.message_id AS id, r.emoji AS emoji FROM reactions r JOIN messages m ON m.id = r.message_id WHERE m.kind = 'reel'")
    .all() as { id: number; emoji: string }[];
  for (const r of reactionRows) {
    if (!reactionsByMessage.has(r.id)) reactionsByMessage.set(r.id, []);
    reactionsByMessage.get(r.id)!.push(r.emoji);
  }

  const reels = new Map<string, Reel>();
  // Walk every chat in time order. A laugh is credited to the latest reel someone
  // else sent in that chat, if it came within 30 minutes. Each person laughs once per reel.
  const rows = db
    .prepare("SELECT id, chat_id, sender, ts, content, kind, caption, creator, reel FROM messages WHERE kind IN ('reel', 'text') ORDER BY chat_id, ts")
    .all() as Row[];
  let currentChat = "";
  let lastReel: { reel: Reel; sender: string; ts: number; laughed: Set<string> } | null = null;

  for (const row of rows) {
    if (row.chat_id !== currentChat) {
      currentChat = row.chat_id;
      lastReel = null;
    }
    if (row.kind === "text") {
      if (lastReel && row.sender !== lastReel.sender && row.ts - lastReel.ts <= LAUGH_WINDOW && !lastReel.laughed.has(row.sender) && isLaugh(row.content)) {
        lastReel.laughed.add(row.sender);
        lastReel.reel.laughs++;
      }
      continue;
    }

    const code = row.reel!;
    let reel = reels.get(code);
    if (!reel) {
      reel = { code, caption: row.caption ?? "", creator: row.creator ?? "", ts: row.ts, month: "", from: person(row.sender), chats: [], senders: [], reactions: {}, laughs: 0, score: 0 };
      reels.set(code, reel);
    }
    if (row.ts < reel.ts) {
      reel.ts = row.ts;
      reel.from = person(row.sender);
    }
    const title = titles.get(row.chat_id) ?? row.chat_id;
    if (!reel.chats.includes(title)) reel.chats.push(title);
    const sender = person(row.sender);
    if (!reel.senders.includes(sender)) reel.senders.push(sender);
    for (const emoji of reactionsByMessage.get(row.id) ?? []) {
      reel.reactions[emoji] = (reel.reactions[emoji] ?? 0) + 1;
    }
    lastReel = { reel, sender: row.sender, ts: row.ts, laughed: new Set() };
  }

  const list = [...reels.values()];
  for (const reel of list) {
    const d = new Date(reel.ts);
    reel.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    reel.score = scoreReel(reel.reactions, reel.laughs, reel.chats.length);
  }
  list.sort((a, b) => b.score - a.score || b.ts - a.ts);
  return list;
}

const CSS = `
.search { position: sticky; top: 0; background: var(--bg); padding: 12px 0; z-index: 2; }
.search input { width: 100%; font: inherit; font-size: 18px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--card); color: var(--ink); }
.count { margin: 8px 0 0; font-size: 14px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; margin-top: 16px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.card header { display: flex; justify-content: space-between; gap: 8px; font-size: 14px; }
.card .rank { font-weight: 800; color: var(--accent); }
.card .caption { margin: 0; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.card .meta { font-size: 13px; }
.embed { min-height: 120px; }
.embed blockquote { margin: 0 !important; min-width: 0 !important; width: 100% !important; }
#more { height: 1px; }
`;

const SCRIPT = String.raw`
const PAGE = 30;
const input = document.getElementById("q");
const counter = document.getElementById("count");
const grid = document.getElementById("grid");
const more = document.getElementById("more");
const fmt = (n) => n.toLocaleString("en-US");

DATA.reels.forEach((r, i) => {
  r.rank = i + 1;
  r.haystack = [r.caption, r.creator, r.chats.join(" "), r.senders.join(" "), r.month].join(" ").toLowerCase();
});

let embedScript = null;
function processEmbeds() {
  if (window.instgrm) window.instgrm.Embeds.process();
  else if (!embedScript) {
    embedScript = document.createElement("script");
    embedScript.src = "https://www.instagram.com/embed.js";
    embedScript.async = true;
    document.body.append(embedScript);
  }
}

// Instagram's iframes are heavy, so each embed loads only when its card scrolls into view.
const embedObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    embedObserver.unobserve(entry.target);
    const quote = document.createElement("blockquote");
    quote.className = "instagram-media";
    quote.setAttribute("data-instgrm-permalink", "https://www.instagram.com/reel/" + entry.target.dataset.code + "/");
    quote.setAttribute("data-instgrm-version", "14");
    const link = el("a", "", "View on Instagram");
    link.href = quote.getAttribute("data-instgrm-permalink");
    link.target = "_blank";
    quote.append(link);
    entry.target.append(quote);
    processEmbeds();
  }
}, { rootMargin: "400px" });

function card(r) {
  const node = el("article", "card");
  const header = el("header");
  header.append(el("span", "rank", "#" + r.rank), el("span", "muted", "@" + (r.creator || "unknown")));
  node.append(header);
  if (r.caption) node.append(el("p", "caption", r.caption));
  const bits = [r.from + " sent it in " + r.chats[0], r.month];
  if (r.chats.length > 1) bits.push("in " + r.chats.length + " chats");
  const reactions = Object.entries(r.reactions).map(([e, n]) => e + (n > 1 ? "×" + n : "")).join(" ");
  if (reactions) bits.push(reactions);
  if (r.laughs) bits.push(r.laughs + (r.laughs === 1 ? " laugh" : " laughs"));
  node.append(el("div", "meta muted", bits.join(" · ")));
  const embed = el("div", "embed");
  embed.dataset.code = r.code;
  node.append(embed);
  embedObserver.observe(embed);
  return node;
}

let matches = DATA.reels;
let shown = 0;
function showMore() {
  const next = matches.slice(shown, shown + PAGE);
  for (const r of next) grid.append(card(r));
  shown += next.length;
}
new IntersectionObserver((entries) => {
  if (entries[0].isIntersecting && shown < matches.length) showMore();
}, { rootMargin: "800px" }).observe(more);

function search() {
  const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
  matches = DATA.reels.filter((r) => terms.every((t) => r.haystack.includes(t)));
  counter.textContent = fmt(matches.length) + " of " + fmt(DATA.reels.length) + " reels";
  grid.replaceChildren();
  shown = 0;
  showMore();
}
let timer = 0;
input.addEventListener("input", () => {
  clearTimeout(timer);
  timer = setTimeout(search, 150);
});
search();
`;

const BODY = `<main id="root">
<h1>Best reels</h1>
<p class="muted">Every reel traded in your DMs, ranked by reactions, laugh replies within 30 minutes, and how many chats it was forwarded to.</p>
<div class="search"><input id="q" type="search" placeholder="Search caption, creator, chat, person, month (2026-03)" autofocus><p id="count" class="count muted"></p></div>
<section id="grid" class="grid"></section>
<div id="more"></div>
</main>`;

export function reelsHtml(reels: Reel[]): string {
  return page("Best reels", CSS, { reels }, SCRIPT, BODY);
}
