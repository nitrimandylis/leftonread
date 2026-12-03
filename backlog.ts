// Backlog: shared reels and saved posts sorted into things to cook, visit, do, buy, train and learn.
// Rules first. With --llm, Claude labels what the rules could not place. Results are cached.
import type { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { buildReels } from "./reels.ts";
import { EMBED_SCRIPT, page } from "./page.ts";

export const CATEGORIES = ["recipe", "place", "experience", "product", "workout", "tip"] as const;
export type Category = (typeof CATEGORIES)[number];

// A keyword ending in "*" also matches longer words ("ταβερν*" matches ταβέρνα, ταβέρνες).
// A keyword starting with "!" is strong and places a post on its own; weak ones need two hits.
// Text and keywords are lowercased with Greek accents stripped before matching.
const RULES: Record<Category, string[]> = {
  recipe: ["!recipe*", "!ingredients", "!tbsp", "!tsp", "!συνταγη", "!συνταγες", "!συνταγης", "!υλικα", "bake", "baking", "oven", "air fryer", "how to make", "meal prep", "φουρνο", "μαγειρ*", "🍝", "🍰", "🥘", "🍳", "🧁", "🍪", "🥗", "👩‍🍳", "👨‍🍳"],
  place: ["!📍", "restaurant*", "cafe", "coffee shop", "bar", "rooftop", "brunch", "bakery", "hidden gem", "must visit", "located in", "εστιατορι*", "καφε", "μπαρ", "ταβερν*", "μεζεδοπωλ*", "σουβλατζιδικ*", "φουρναρ*"],
  experience: ["!itinerary", "!things to do", "!tickets", "concert", "festival", "hike", "hiking", "trip", "weekend in", "road trip", "beach", "island", "εκδρομ*", "συναυλι*", "φεστιβαλ", "παραλι*", "νησι*", "✈️", "🎟️", "🎫", "🏝️", "⛰️"],
  product: ["!promo code", "!amazon finds", "!discount code", "link in bio", "amazon", "discount", "shop now", "haul", "skincare", "προσφορ*", "εκπτωσ*", "🛍️"],
  workout: ["!reps", "!sets of", "!προπονησ*", "workout", "exercise", "gym", "abs", "glutes", "stretch*", "mobility", "γυμναστηρι*", "ασκησ*", "💪", "🏋️", "🏃"],
  tip: ["!step by step", "!συμβουλ*", "tips", "hack", "hacks", "how to", "tutorial", "guide", "did you know", "productivity", "μαθε", "κολπ*"],
};

// Most shared reels are jokes. These mark one, and leave it for --llm to judge.
const MEME_RE = /(?<!\p{L})(memes?|funny|relatable|humou?r|comedy|fyp|lol|lmf?ao|skit|parody)(?!\p{L})|😂|🤣|💀|😭|🎬/u;

export function normalize(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f\ufe0f]/g, "").normalize("NFC");
}

function escape(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordPattern(keyword: string): string {
  const stem = keyword.endsWith("*");
  const word = escape(normalize(stem ? keyword.slice(0, -1) : keyword));
  // Emoji have no word edges; words must not sit inside a longer word ("bar" in "barely").
  if (!/\p{L}/u.test(word)) return word;
  return `(?<!\\p{L})${word}${stem ? "\\p{L}*" : "(?!\\p{L})"}`;
}

const PATTERNS = CATEGORIES.map((category) => {
  const strong = RULES[category].filter((k) => k.startsWith("!")).map((k) => keywordPattern(k.slice(1)));
  const weak = RULES[category].filter((k) => !k.startsWith("!")).map(keywordPattern);
  return { category, strong: new RegExp(strong.join("|"), "gu"), weak: new RegExp(weak.join("|"), "gu") };
});

// Strong hits count 2, weak hits 1; a post needs 2 to be placed, and the highest score wins
// (ties go to the earlier category). Hashtags are ignored: reels stuff them with #gym and #recipe.
export function ruleCategory(caption: string): Category | null {
  const text = normalize(caption).replace(/#[\p{L}\p{N}_]+/gu, " ");
  if (MEME_RE.test(normalize(caption))) return null;
  let best: Category | null = null;
  let bestScore = 1;
  for (const { category, strong, weak } of PATTERNS) {
    const score = 2 * (text.match(strong)?.length ?? 0) + (text.match(weak)?.length ?? 0);
    if (score > bestScore) {
      best = category;
      bestScore = score;
    }
  }
  return best;
}

export type Item = {
  code: string;
  link: string;
  caption: string;
  creator: string;
  ts: number;
  source: string; // "saved" or who shared it first
  chats: string[];
  category: Category;
  by: "rules" | "llm";
};

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Saved posts have no caption in the export, so read each one with yt-dlp. One request
// every 2 seconds, every answer cached (failures too, so reruns do not hammer Instagram).
function fetchSavedCaptions(db: DatabaseSync, log: (line: string) => void): void {
  const missing = db
    .prepare("SELECT s.code AS code, s.link AS link FROM saved s LEFT JOIN captions c ON c.code = s.code WHERE c.code IS NULL")
    .all() as { code: string; link: string }[];
  if (missing.length === 0) return;
  if (spawnSync("yt-dlp", ["--version"]).error) {
    throw new Error("yt-dlp is needed to read the captions of your saved posts: https://github.com/yt-dlp/yt-dlp#installation");
  }
  const save = db.prepare("INSERT OR REPLACE INTO captions (code, caption, ok) VALUES (?, ?, ?)");
  missing.forEach((post, i) => {
    if (i > 0) sleep(2000);
    log(`reading saved post ${i + 1}/${missing.length}`);
    const result = spawnSync("yt-dlp", ["-J", "--skip-download", "--ignore-no-formats-error", "--no-warnings", post.link], { encoding: "utf8", timeout: 60000 });
    let caption = "";
    try {
      const info = JSON.parse(result.stdout);
      caption = info.description ?? info.entries?.[0]?.description ?? info.title ?? "";
    } catch {
      // Private, deleted or login-walled posts: cached as empty.
    }
    save.run(post.code, caption, caption ? 1 : 0);
  });
}

type Unplaced = { code: string; caption: string; creator: string };

// One Claude call labels up to 100 captions. Only public captions and creator handles
// are sent, never anything from your DMs.
async function labelWithClaude(items: Unplaced[], apiKey: string): Promise<Map<string, Category | "none">> {
  const lines = items.map((item, i) => `${i}\t@${item.creator}\t${item.caption.replace(/\s+/g, " ").slice(0, 400)}`).join("\n");
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "server-side-fallback-2026-07-01",
    },
    body: JSON.stringify({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      fallbacks: "default",
      output_config: {
        effort: "low",
        format: {
          type: "json_schema",
          schema: {
            type: "object",
            properties: {
              labels: {
                type: "array",
                items: {
                  type: "object",
                  properties: { i: { type: "integer" }, category: { type: "string", enum: [...CATEGORIES, "none"] } },
                  required: ["i", "category"],
                  additionalProperties: false,
                },
              },
            },
            required: ["labels"],
            additionalProperties: false,
          },
        },
      },
      messages: [
        {
          role: "user",
          content:
            "Each line is an Instagram post: index, creator, caption. Label each one with what someone saving it would want to do later:\n" +
            "recipe (cook it), place (go to a specific venue or city spot), experience (an event, trip or activity), product (buy it), workout (train with it), tip (learn a skill or trick).\n" +
            "Use none for memes, jokes, news, music and anything else. Most posts are none.\n\n" +
            lines,
        },
      ],
    }),
  });
  if (!response.ok) throw new Error(`Claude API ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const message = (await response.json()) as { stop_reason: string; content: { type: string; text?: string }[] };
  const labels = new Map<string, Category | "none">();
  if (message.stop_reason !== "end_turn") return labels; // refusal or cut off: these stay unplaced
  const text = message.content.find((block) => block.type === "text")?.text ?? "{}";
  for (const { i, category } of JSON.parse(text).labels as { i: number; category: Category | "none" }[]) {
    if (items[i]) labels.set(items[i].code, category);
  }
  return labels;
}

export async function buildBacklog(
  db: DatabaseSync,
  anon: boolean,
  options: { llm: boolean; apiKey?: string; log: (line: string) => void },
): Promise<{ items: Item[]; unplaced: number; llmLabelled: number }> {
  fetchSavedCaptions(db, options.log);

  const candidates: Omit<Item, "category" | "by">[] = [];
  for (const r of buildReels(db, anon)) {
    candidates.push({ code: r.code, link: `https://www.instagram.com/reel/${r.code}/`, caption: r.caption, creator: r.creator, ts: r.ts, source: r.from, chats: r.chats });
  }
  const saved = db
    .prepare("SELECT s.code AS code, s.link AS link, s.creator AS creator, s.ts AS ts, c.caption AS caption FROM saved s LEFT JOIN captions c ON c.code = s.code")
    .all() as { code: string; link: string; creator: string | null; ts: number; caption: string | null }[];
  const shared = new Set(candidates.map((c) => c.code));
  for (const s of saved) {
    if (shared.has(s.code)) continue;
    candidates.push({ code: s.code, link: s.link, caption: s.caption ?? "", creator: s.creator ?? "", ts: s.ts, source: "saved", chats: [] });
  }

  const cached = new Map<string, string>();
  for (const row of db.prepare("SELECT code, category FROM categories").all() as { code: string; category: string }[]) cached.set(row.code, row.category);

  const items: Item[] = [];
  const unplaced: Unplaced[] = [];
  for (const c of candidates) {
    const byRule = ruleCategory(c.caption);
    if (byRule) items.push({ ...c, category: byRule, by: "rules" });
    else if (cached.has(c.code)) {
      const category = cached.get(c.code)!;
      if (category !== "none") items.push({ ...c, category: category as Category, by: "llm" });
    } else if (c.caption.trim() !== "") unplaced.push(c);
  }

  let llmLabelled = 0;
  if (options.llm && unplaced.length > 0) {
    if (!options.apiKey) throw new Error("--llm needs ANTHROPIC_API_KEY set in your environment.");
    const save = db.prepare("INSERT OR REPLACE INTO categories (code, category) VALUES (?, ?)");
    const byCode = new Map(candidates.map((c) => [c.code, c]));
    for (let start = 0; start < unplaced.length; start += 100) {
      options.log(`asking Claude about ${Math.min(start + 100, unplaced.length)}/${unplaced.length}`);
      const labels = await labelWithClaude(unplaced.slice(start, start + 100), options.apiKey);
      for (const [code, category] of labels) {
        save.run(code, category);
        llmLabelled++;
        if (category !== "none") items.push({ ...byCode.get(code)!, category, by: "llm" });
      }
    }
  }
  items.sort((a, b) => b.ts - a.ts);
  const stillUnplaced = options.llm ? unplaced.length - llmLabelled : unplaced.length;
  return { items, unplaced: stillUnplaced, llmLabelled };
}

const LABELS: Record<Category, string> = {
  recipe: "To cook",
  place: "To go",
  experience: "To do",
  product: "To buy",
  workout: "To train",
  tip: "To learn",
};

const CSS = `
.tabs { display: flex; flex-wrap: wrap; gap: 8px; margin: 20px 0 8px; }
.tabs button { font: inherit; padding: 8px 14px; border: 1px solid var(--line); border-radius: 999px; background: var(--card); color: var(--ink); cursor: pointer; }
.tabs button[aria-pressed="true"] { background: var(--ink); color: var(--bg); border-color: var(--ink); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; margin-top: 16px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.card .caption { margin: 0; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.card .meta { font-size: 13px; }
.embed { min-height: 120px; }
.embed blockquote { margin: 0 !important; min-width: 0 !important; width: 100% !important; }
`;

const SCRIPT =
  EMBED_SCRIPT +
  String.raw`
const tabs = document.getElementById("tabs");
const grid = document.getElementById("grid");
let current = null;

function show(category) {
  current = category;
  for (const b of tabs.children) b.setAttribute("aria-pressed", String(b.dataset.category === category));
  grid.replaceChildren();
  for (const item of DATA.items.filter((i) => i.category === category)) {
    const card = el("article", "card");
    card.append(el("b", "", "@" + (item.creator || "unknown")));
    if (item.caption) card.append(el("p", "caption", item.caption));
    const when = new Date(item.ts).toLocaleDateString("en-US", { month: "short", year: "numeric" });
    const where = item.source === "saved" ? "you saved it" : item.source + " sent it in " + item.chats[0];
    card.append(el("div", "meta muted", where + " · " + when + (item.by === "llm" ? " · sorted by Claude" : "")));
    const embed = el("div", "embed");
    embed.dataset.link = item.link;
    card.append(embed);
    embedObserver.observe(embed);
    grid.append(card);
  }
}

for (const [category, label] of Object.entries(DATA.labels)) {
  const count = DATA.items.filter((i) => i.category === category).length;
  if (count === 0) continue;
  const b = el("button", "", label + "  " + count);
  b.dataset.category = category;
  b.onclick = () => show(category);
  tabs.append(b);
}
if (tabs.firstChild) show(tabs.firstChild.dataset.category);
else grid.append(el("p", "muted", "Nothing to sort yet."));
`;

export function backlogHtml(items: Item[]): string {
  const body = `<main id="root"><h1>Backlog</h1><p class="muted">Reels and saved posts worth doing something about.</p><nav id="tabs" class="tabs"></nav><section id="grid" class="grid"></section></main>`;
  return page("Backlog", CSS, { items, labels: LABELS }, SCRIPT, body);
}
