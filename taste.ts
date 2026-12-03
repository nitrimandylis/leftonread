// Taste map: which creators each person sends, how much you and each friend overlap,
// and who got whom into a creator first.
import type { DatabaseSync } from "node:sqlite";
import { getOwner } from "./ingest.ts";
import { firstName, page } from "./page.ts";

export type Share = { chat: string; sender: string; ts: number; creator: string };
type Count = { creator: string; count: number };

export type Friend = {
  name: string;
  overlap: number; // share of the creators they send that you send too, 0 to 1
  shared: Count[]; // creators you both sent, by combined count
  gotYouInto: string[]; // creators they sent you before you ever sent them
  youGotThemInto: string[];
};

export type Taste = {
  people: { name: string; total: number; top: Count[] }[];
  friends: Friend[];
};

function topCounts(counts: Map<string, number>, limit: number): Count[] {
  return [...counts].map(([creator, count]) => ({ creator, count })).sort((a, b) => b.count - a.count).slice(0, limit);
}

// shares must be sorted by time. members maps each chat to everyone in it.
// Someone was "introduced" to a creator when a reel of it reached them before they first sent one,
// and the credit goes to whoever sent that first reel.
export function introductions(shares: Share[], members: Map<string, string[]>): Map<string, Map<string, string>> {
  const firstSent = new Map<string, Set<string>>(); // person -> creators they have sent so far
  const introducedBy = new Map<string, Map<string, string>>(); // person -> creator -> introducer
  for (const s of shares) {
    for (const person of members.get(s.chat) ?? []) {
      if (person === s.sender) continue;
      if (firstSent.get(person)?.has(s.creator)) continue;
      if (!introducedBy.has(person)) introducedBy.set(person, new Map());
      const seen = introducedBy.get(person)!;
      if (!seen.has(s.creator)) seen.set(s.creator, s.sender);
    }
    if (!firstSent.has(s.sender)) firstSent.set(s.sender, new Set());
    firstSent.get(s.sender)!.add(s.creator);
  }
  // Keep only introductions that took: the person went on to send the creator themselves.
  for (const [person, creators] of introducedBy) {
    for (const creator of creators.keys()) {
      if (!firstSent.get(person)?.has(creator)) creators.delete(creator);
    }
  }
  return introducedBy;
}

export function buildTaste(db: DatabaseSync, anon: boolean): Taste {
  const owner = getOwner(db);
  const members = new Map<string, string[]>();
  const dmWith = new Map<string, string>(); // friend's full name -> their one-to-one chat
  for (const chat of db.prepare("SELECT id, is_group, participants FROM chats").all() as { id: string; is_group: number; participants: string }[]) {
    const people = JSON.parse(chat.participants) as string[];
    members.set(chat.id, people);
    const other = people.find((name) => name !== owner);
    if (chat.is_group === 0 && other) dmWith.set(other, chat.id);
  }
  const shares = db
    .prepare("SELECT chat_id AS chat, sender, ts, creator FROM messages WHERE kind = 'reel' AND creator IS NOT NULL AND creator != '' ORDER BY ts")
    .all() as Share[];

  const sentBy = new Map<string, Map<string, number>>();
  for (const s of shares) {
    if (!sentBy.has(s.sender)) sentBy.set(s.sender, new Map());
    const counts = sentBy.get(s.sender)!;
    counts.set(s.creator, (counts.get(s.creator) ?? 0) + 1);
  }

  let anonNumber = 0;
  const names = new Map<string, string>();
  const label = (person: string) => {
    if (person === owner) return "You";
    if (!names.has(person)) names.set(person, anon ? `friend ${++anonNumber}` : firstName(person));
    return names.get(person)!;
  };

  const people = [...sentBy]
    .map(([person, counts]) => ({ name: label(person), total: [...counts.values()].reduce((a, b) => a + b, 0), top: topCounts(counts, 10) }))
    .sort((a, b) => b.total - a.total);

  const intro = introductions(shares, members);
  const mine = sentBy.get(owner) ?? new Map<string, number>();
  const friends: Friend[] = [];
  for (const [friend, chat] of dmWith) {
    // Only what this friend sent in your DM counts as their taste here, so groups do not blur it.
    const theirs = new Map<string, number>();
    for (const s of shares) {
      if (s.chat === chat && s.sender === friend) theirs.set(s.creator, (theirs.get(s.creator) ?? 0) + 1);
    }
    if (theirs.size === 0) continue;
    const both = new Map<string, number>();
    for (const [creator, n] of theirs) {
      if (mine.has(creator)) both.set(creator, n + mine.get(creator)!);
    }
    const from = (person: string, by: string) =>
      [...(intro.get(person) ?? new Map<string, string>())].filter(([, introducer]) => introducer === by).map(([creator]) => creator);
    friends.push({
      name: label(friend),
      overlap: both.size / theirs.size,
      shared: topCounts(both, 12),
      gotYouInto: from(owner, friend),
      youGotThemInto: from(friend, owner),
    });
  }
  friends.sort((a, b) => b.shared.length - a.shared.length || b.overlap - a.overlap);
  return { people, friends };
}

const CSS = `
.friends { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; margin-top: 16px; }
.friend, .person { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px; min-width: 0; }
.friend h3, .person h3 { margin: 0 0 4px; font-size: 20px; }
.meter { height: 6px; background: var(--line); border-radius: 3px; margin: 8px 0 12px; }
.meter div { height: 100%; background: var(--accent); border-radius: 3px; }
.tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0 12px; }
.tags span { font-size: 13px; padding: 2px 8px; border: 1px solid var(--line); border-radius: 999px; overflow-wrap: anywhere; }
h2 { margin: 40px 0 0; letter-spacing: -0.01em; }
.people { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; margin-top: 16px; }
.person ol { margin: 8px 0 0; padding-left: 20px; font-size: 14px; }
`;

const SCRIPT = String.raw`
const root = document.getElementById("root");
const tags = (list) => {
  const box = el("div", "tags");
  for (const t of list) box.append(el("span", "", "@" + t));
  return box;
};

root.append(el("h2", "", "You and each friend"));
root.append(el("p", "muted", "Overlap: how many of the creators they send you, you send too. Got you into: they sent it to you before you ever sent it to anyone."));
const friends = el("section", "friends");
for (const f of DATA.friends) {
  const card = el("article", "friend");
  card.append(el("h3", "", f.name), el("span", "muted", Math.round(100 * f.overlap) + "% overlap, " + f.shared.length + " creators in common"));
  const meter = el("div", "meter");
  const fill = el("div");
  fill.style.width = Math.max(1, 100 * f.overlap) + "%";
  meter.append(fill);
  card.append(meter);
  if (f.shared.length) card.append(el("b", "", "Both of you send"), tags(f.shared.map((c) => c.creator)));
  if (f.gotYouInto.length) card.append(el("b", "", f.name + " got you into " + f.gotYouInto.length), tags(f.gotYouInto.slice(0, 12)));
  if (f.youGotThemInto.length) card.append(el("b", "", "You got " + f.name + " into " + f.youGotThemInto.length), tags(f.youGotThemInto.slice(0, 12)));
  friends.append(card);
}
root.append(friends);

root.append(el("h2", "", "Who sends whom"));
const people = el("section", "people");
for (const p of DATA.people) {
  const card = el("article", "person");
  card.append(el("h3", "", p.name), el("span", "muted", p.total.toLocaleString("en-US") + " reels sent"));
  const list = el("ol");
  for (const c of p.top) list.append(el("li", "", "@" + c.creator + "  ×" + c.count));
  card.append(list);
  people.append(card);
}
root.append(people);
`;

export function tasteHtml(taste: Taste): string {
  return page("Taste map", CSS, taste, SCRIPT, `<main id="root"><h1>Taste map</h1><p class="muted">The creators behind the reels you trade.</p></main>`);
}
