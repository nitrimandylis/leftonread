# leftonread

A CLI that turns your Instagram data export into things you actually open: a
best-of archive of the reels you traded, a Wrapped for each chat, and a printed
keepsake of one conversation. Everything runs locally. Your DMs never leave your
machine and never enter this repo.

Published as `@nitrimandylis/leftonread` on npm, following the `shipping-clis`
conventions (TypeScript, Node APIs only, built with Bun, OIDC release, `--json`
on every command, man page, agent skill).

## Locked decisions (grilled 2026-12-02)

### Shape
- One tool, one ingest, several outputs.
- npm CLI, `engines: node >=24`, zero runtime deps.
- Storage: `node:sqlite` (no warning from Node 24). Check at scaffold time that
  `bun test` resolves `node:sqlite`; if not, tests run with `node --test`.
- Input: one or more export zips (Meta splits large exports) or an extracted
  folder. Zips are read by shelling out to `unzip` (`tar -xf` on Windows),
  extracting only `*/messages/inbox/*/message_*.json` (and saved posts).
- Ingest fixes Meta's mojibake (UTF-8 stored as latin-1 escapes) once, for all
  modes.
- Output: one static HTML file per mode, data inlined, opened in the browser.
  The terminal prints a summary and the path.
- Tests use a synthetic fixture export, never real data.

### `reels`
- **Best-of archive:** every shared reel ranked by how it landed: reactions
  (emoji type matters), laugh replies from the other person within 30 min, and
  how many chats it was forwarded to. Instagram embeds lazy-load on scroll.
- **Search:** one box filtering by caption, creator, chat, person, month.
- **Taste map:** creators per person, overlap between you and each friend, who
  introduced whom to a creator first.
- **Backlog:** shared reels and saved posts sorted into recipes, places,
  experiences, etc. Rules first (emoji and EN/GR keywords), then an LLM on what
  rules cannot place, only when asked (`--llm`, through the user's `claude -p`). Results cached.
  Saved posts have no caption in the export, so captions are fetched with
  `yt-dlp` (throttled, cached; missing `yt-dlp` fails with one sentence).
- Ceiling: one HTML file holds ~100k reels; past that, paginate or serve.

### `wrapped`
- Per-chat Wrapped first (who texts first, reply lag each way, peak hour,
  longest streak, words only the two of you use, reel balance, reactions),
  plus an account overview linking to each chat.
- Added 2026-12-03: last word, left on read (a conversation with no reply and
  no reaction), double texts (again after 1h+ with no reply), after-midnight
  share, busiest day, longest silence, call time, message length, media mix,
  and a group's most reacted message. Call time needs `call_seconds`, which
  older databases get by running `ingest` again.
- 9:16 story slides with a Save PNG button drawn with the browser's `<canvas>`.
- Cards show first names only; `--anon` replaces them with "them".

### `keepsake`
- Detects candidates in one chat: firsts, top-reacted moments, inside-joke
  bursts, a photo per month from the DM photos.
- Opens in edit mode: keep/drop each candidate, reorder chapters, add captions.
  Picks live in localStorage (export picks.json later if needed).
- Output is an A5 booklet via print CSS and the browser's Save PDF.

## Roadmap
- **0.1.0:** `ingest`, `wrapped`, `reels` best-of + search.
- **0.2.0:** `keepsake`.
- **0.3.0:** `reels` taste map + backlog (rules, LLM, `yt-dlp`).

## Rejected
- A "places" miner as the headline feature: in the author's export only 119 of
  9,946 shared reels look like venues, and 0 of them got a "let's go" reply.
  Shared reels are mostly memes. Places survive as a backlog category.
- Browser-only app: cannot fetch reels or saved-post captions.
- Running Whisper/`reel` on every reel: ~10k fetches, rate limits.
- "Left on read" queue of unreacted reels: no reaction on a meme usually means
  watched, not missed.

## Data notes (author's export, 2025-11-21 to 2026-11-21)
123 chats (32 groups), 266k messages, 9,946 shared reels (9,340 with caption
and creator in the export), 6,928 other links, 3.3k photos, 2k voice notes,
51,750 messages with reactions. Message keys: `sender_name`, `timestamp_ms`,
`content`, `reactions`, `share{link, share_text, original_content_owner}`,
`photos`, `videos`, `audio_files`, `call_duration`.

## Status (2026-12-02)
- 0.1.0 built, not yet published: `ingest`, `chats`, `wrapped` (DMs only; groups
  listed in the overview without slides), `reels` best-of + search. Command is `lor`.
- On the author's export: ingest 1.4 s, wrapped 0.4 s, reels 0.2 s (8,901 unique
  reels from 9,946 shares). Reels page is 3.6 MB.
- Saved posts are not in a Messages-only export; 0.3.0's backlog needs the user
  to tick Saved too.

## Status (2026-12-03)
- 0.2.0 and 0.3.0 features built:
  `keepsake`, `taste`, `backlog [--llm]`. Each is its own command and page.
- Keepsake pulls only the photos it uses out of the original export, so ingest
  now records its input paths (`meta.sources`) and photo messages keep their
  export path in `messages.link`. Databases from 0.1.0 need a fresh ingest.
- Backlog rules on the author's export place ~160 of 8.4k reels with decent
  precision (strong keywords count double, hashtags ignored, meme markers veto).
  `--llm` labels the rest by shelling out to `claude -p` (opus, low effort, no
  tools, one-line system prompt, JSON schema), 100 captions a call, ~11 s each,
  cached in `categories`. No API key, no SDK, zero runtime deps.
- Taste overlap = share of a friend's creators you also send. Introductions only
  count if the person later sent that creator themselves.
- Wrapped covers group chats: the same stats with "them" as everyone else, plus a
  per-member tally (sent, starts, reels, reactions, top emoji) drawn as ranked
  slides, six people each. `--anon` names members "person N".
- "Words only you two use" now means 5+ uses here and at most 2 anywhere else. The
  old 90% share rule handed ordinary words to a chat that held half the export.
- Reply time is the median wait from a conversation's opening message to the
  other side's first answer. The old in-conversation median came out as seconds.
- One test runs every page's script against a stand-in browser (no real
  rendering), so a typo or a missing data field fails `bun test`.
- Published: 0.3.0 by hand on 2026-12-03, then 0.3.1 through a GitHub release
  and `publish.yml` (npm trusted publisher, environment `npm`). Every later
  release is a version bump plus a GitHub release.
- Look (2026-12-03): Wrapped slides are posters (one huge number, one sentence,
  one plain shape, flat colour fields, split slides for you-vs-them). Nothing on
  a slide under 52px. Pages: paper and ink with one loud colour, Futura headings,
  Georgia text, rules instead of cards, no type under 15px. An actogram version
  (one tiny mark per message, mono labels) was tried and dropped as unreadable.
