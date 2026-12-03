```
 ██╗     ███████╗███████╗████████╗ ██████╗ ███╗   ██╗██████╗ ███████╗ █████╗ ██████╗
 ██║     ██╔════╝██╔════╝╚══██╔══╝██╔═══██╗████╗  ██║██╔══██╗██╔════╝██╔══██╗██╔══██╗
 ██║     █████╗  █████╗     ██║   ██║   ██║██╔██╗ ██║██████╔╝█████╗  ███████║██║  ██║
 ██║     ██╔══╝  ██╔══╝     ██║   ██║   ██║██║╚██╗██║██╔══██╗██╔══╝  ██╔══██║██║  ██║
 ███████╗███████╗██║        ██║   ╚██████╔╝██║ ╚████║██║  ██║███████╗██║  ██║██████╔╝
 ╚══════╝╚══════╝╚═╝        ╚═╝    ╚═════╝ ╚═╝  ╚═══╝╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚═════╝
```

<div align="center">

### `YOUR INSTAGRAM EXPORT // TURNED INTO PAGES YOU ACTUALLY OPEN`

*a per-chat Wrapped, a ranked archive of every reel you traded, a printable keepsake of one chat, built from the JSON Meta hands you*

![node](https://img.shields.io/badge/node-24%2B-d6452b?style=flat-square&labelColor=111111) ![npm](https://img.shields.io/badge/npm-%40nitrimandylis%2Fleftonread-d6452b?style=flat-square&labelColor=111111) ![license](https://img.shields.io/badge/license-MIT-e8b93a?style=flat-square&labelColor=111111) ![runtime_deps](https://img.shields.io/badge/runtime_deps-0-e8b93a?style=flat-square&labelColor=111111) ![uploads](https://img.shields.io/badge/uploads-0_%28your_DMs_stay_home%29-111111?style=flat-square&labelColor=111111)

![leftonread](.github/assets/leftonread.png)

[![22-second demo](.github/assets/demo.gif)](.github/assets/demo.mp4)

*click the demo for the version with sound*

</div>

---

## 💬 What is this

Instagram lets you download everything you ever sent, as a zip of JSON files nobody opens. `lor` reads that zip into a local SQLite database and writes HTML pages: a Wrapped for each chat, with story slides you can save as PNGs; a best-of archive of every reel that went back and forth in your DMs, ranked by how it landed; a keepsake booklet of one chat; a taste map of the creators you and each friend send; and a backlog of the reels and saved posts worth acting on.

Nothing leaves your machine. The export is parsed locally, the pages are single files with the data inlined, and the only network request is Instagram's own embed script when you scroll the reels or backlog page. Two opt-ins reach further: `backlog` reads saved-post captions with `yt-dlp`, and `backlog --llm` sends public reel captions (never your messages) to Claude through your own `claude -p` login. It also fixes Meta's encoding on the way in, so "γεια" stops arriving as "Î³ÎµÎ¹Î±".

Most of what you sent turns out to be memes, which the ranking treats as the primary source it is.

```console
nick@leftonread:~$ lor ingest instagram-*.zip
Read 3 files: 15,715 new messages.
3 chats, 15,715 messages, 1,355 reels, 0 saved posts. Owner: Alex Rivera.
[i] numbers from the synthetic fixture in tapes/. yours will be worse.
```

## 📊 The pages

| | page | what it actually shows |
|---|---|---|
| 01 | **who texts first** | share of conversations each of you opens. a conversation starts after 6 hours of silence |
| 02 | **reply time** | median wait between the first message of a conversation and the other person's first answer. quick back-and-forth inside a conversation does not count |
| 03 | **peak hour** | the hour of the day the chat is busiest, with a 24-bar histogram in your local time |
| 04 | **longest streak** | most consecutive days with at least one message, with the dates |
| 05 | **words only you two use** | words said 5+ times in this chat and at most twice anywhere else in your export |
| 06 | **reel balance** | reels you sent vs reels they sent (the ratio is rarely flattering) |
| 07 | **reactions** | how many each of you gave and the emoji you lean on |
| 08 | **best reels** | every shared reel scored: 😂🤣💀😭 reactions count 3, ❤️😍🔥 count 2, a laugh reply within 30 min counts 2, each extra chat it was forwarded to counts 1.5 |
| 09 | **search** | one box over caption, creator, chat, person and month (`2026-03`), embeds load as you scroll |
| 10 | **keepsake** | one chat's firsts (first message, reel, photo, voice note, call, "miss you"), the 12 moments that got the most reactions and laughs, where each inside joke started, and a photo a month. Keep or drop each, reorder chapters, caption them, then print to an A5 PDF |
| 11 | **taste map** | each person's top creators, how many of a friend's creators you send too, and who got whom into a creator (they sent it to you before you ever sent it, and you went on to send it) |
| 12 | **backlog** | reels and saved posts sorted into to cook, to go, to do, to buy, to train, to learn. Keyword rules in English and Greek first, memes skipped; `--llm` lets Claude sort the rest through `claude -p`, 100 captions a call, cached so it runs once |

Each Wrapped slide is a 1080×1920 canvas with a Save PNG button, drawn as a poster: one number as big as the slide allows, one sentence, one plain shape, in flat colour fields. Where two of you are compared, the slide is cut in two and the bigger number gets more of it. Beyond the basics (who texts first, reply time, peak hour, streak) a chat gets: who has the last word, who gets left on read, double texts, the share sent after midnight, the busiest day, the longest silence and who broke it, time on calls, message length, and photos, voice notes and videos each way. Call time needs a database ingested with 0.4.0 or later: run `lor ingest` on the export again. A group chat gets its own set: who talks most, who starts, who has the last word, peak hour, streak, busiest day, the group's own words, its most reacted message, and who sends the most reels and reactions, six people to a slide. `--anon` swaps every other name for "them" ("person 1", "person 2" in a group) before you post one, and drops the most reacted message, since that one quotes someone.

## 🚀 Run it

Needs Node 24+ and `unzip`. Get the export from Instagram: Accounts Center > Your information and permissions > Download your information, tick Messages (and Saved, for the backlog), format **JSON**. Big exports arrive as several zips; pass them all at once.

```bash
npx @nitrimandylis/leftonread ingest ~/Downloads/instagram-*.zip   # run once, nothing installed
npm i -g @nitrimandylis/leftonread                                 # or: bun add -g @nitrimandylis/leftonread
lor chats
lor wrapped --chat maria
lor reels
lor keepsake --chat maria
lor taste
lor backlog            # add --llm to let Claude Code (claude -p) sort what the rules miss
man lor
```

Pages land in `~/.config/leftonread/` and open in your browser. Every command takes `--json` and prints one JSON value instead, for scripts and agents. Rerunning `ingest` on a newer export only adds what is new.

### Agent skill

`leftonread-cli/SKILL.md` tells a coding agent how to drive `lor`. Every command runs unattended with `--json`; the skill covers the order (ingest first), how `--chat` matches (a first name, or a group's title), how the owner is detected, and what is not built yet. Copy the folder into your agent's skills directory.

## 🔩 Under the hood

```mermaid
flowchart LR
    zip[export zips] -- unzip, only message_N.json --> ingest
    ingest -- fix mojibake, dedupe --> db[(node:sqlite)]
    db --> wrapped[wrapped.html]
    db --> reels[reels.html]
    db --> keepsake[keepsake.html]
    db --> taste[taste.html]
    db --> backlog[backlog.html]
```

| file | job |
|---|---|
| `leftonread.ts` | the CLI: strict flag parsing, dispatch, opens the browser |
| `ingest.ts` | unzips only the message files, fixes Meta's latin-1 mojibake, classifies messages, dedupes into SQLite, works out whose export it is |
| `wrapped.ts` | per-chat stats and the slide page, drawn on `<canvas>` so Save PNG is one `toBlob` |
| `reels.ts` | groups shares by reel, credits laugh replies, scores, writes the searchable page |
| `keepsake.ts` | finds firsts, landed moments, inside jokes and monthly photos; pulls only the photos it needs out of the export; the edit-then-print page |
| `taste.ts` | creators per person, overlap per friend, introductions |
| `backlog.ts` | keyword rules, `yt-dlp` for saved-post captions, the optional Claude pass, the tabbed page |
| `page.ts` | the HTML shell and the inlined JSON (with `<` escaped, because captions contain everything) |
| `tapes/` | the synthetic export and the script that renders the hero image above |

**Stack:** TypeScript · Node 24 (`node:sqlite`) · Bun for build and tests · zero runtime dependencies

---

<div align="center">

**[Nick Trimandylis](https://github.com/nitrimandylis)**

`SEEN 9,946 REELS. REPLIED TO FEWER`

MIT licensed.

</div>
