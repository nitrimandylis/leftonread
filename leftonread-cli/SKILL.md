---
name: leftonread-cli
description: Drive the lor CLI (npm @nitrimandylis/leftonread), which turns an Instagram data export into a per-chat Wrapped, a ranked, searchable archive of every reel traded in DMs, a printable keepsake booklet of one chat, a taste map of creators, and a backlog of reels and saved posts to act on. Use when the user mentions their Instagram export or data download, Instagram DMs stats, a keepsake or printed booklet of a chat, which creators they and friends share, saved posts or reels to cook, visit, buy or try, "who texts first", reply times, a chat Wrapped, story slides of a friendship, best or funniest reels they sent, finding a reel someone sent them, or leftonread / lor.
---

# lor (leftonread)

## Setup
- Needs Node 24+ and `unzip`. If `lor` is not on PATH it has not been installed: offer `npm i -g @nitrimandylis/leftonread`, or run once with `npx @nitrimandylis/leftonread <command>`.
- The user gets the export from Instagram: Accounts Center > Your information and permissions > Download your information, Messages ticked, **JSON** format. HTML exports do not work. Large exports arrive as several zips: pass all of them to one `ingest`.
- Data lives in `~/.config/leftonread/` (`data.db` and one `.html` per command). These are private messages: never paste their contents anywhere outside the conversation, never commit them.

## Commands (all run unattended, none wait for input)
- `lor ingest <zip|folder>... --json`: a few seconds per 100k messages. Safe to rerun; duplicates are skipped.
- `lor chats --json`: instant. Use it to find a name for `--chat`.
- `lor wrapped [--chat <name>] [--anon] --json`: writes the page and prints stats for every chat, groups included (a group has `isGroup: true` and a `members` list). Each chat also carries `ends` (last word), `leftOnRead` (`me` is how often the user got no answer), `doubleTexts`, `night` (00:00 to 05:00), `wordsPerText`, `media`, `busiest`, `silence`, `calls` (seconds; all zero until the export is ingested again with 0.4.0+) and `topMessage` (groups only, null with `--anon`); `--json` never opens a browser. Without `--json` it opens the browser, which is fine to run but leaves a window for the user.
- `lor reels [--anon] --json`: top 20 reels plus the page path.
- `lor keepsake --chat <name> [--anon] --json`: chapter counts plus the page path. The user picks moments and prints in the browser; you cannot do that part. Matches any chat title, groups included. Needs the original export still at the path `ingest` was given, for photos.
- `lor taste [--anon] --json`: per-person top creators and per-friend overlap and introductions.
- `lor backlog [--llm] [--anon] --json`: sorted items, counts and how many captions stayed unplaced. Without `--llm` it never touches the network except `yt-dlp` for saved posts. `--llm` sends public captions to Claude by running `claude -p` (Claude Code, logged in) about once per 100 captions, ~10 s each, so a big export takes minutes and uses the user's Claude quota: ask the user before adding it.
- Every command takes `--db <path>`.

## Things that will bite you
- Run `ingest` first. Every other command exits 1 with "no data yet" until then.
- `--chat` matches the other person's **first name** or a group's title, substring, case-insensitive.
- `--anon` changes names in output and pages to "them" / "chat N" ("person N" / "group N" for groups), but `--chat` still matches real names.
- The owner of the export is guessed from "You sent an attachment." messages. `ingest --json` reports it as `owner`; if that is wrong, every "you" stat is wrong.
- Times use the machine's local time zone.
- Saved posts only exist if the export had Saved ticked; their captions come from `yt-dlp`, one request every 2 seconds, so the first `backlog` run on a big Saved list takes a while. Failures are cached as empty and not retried.
- Databases from before keepsake have no photo paths: delete `data.db` and ingest again.
- `replyMinutes` is the median wait for the first answer to a conversation's opening message. `.me`/`.them` is `null` when none was answered in that direction, not zero.

## Cannot do (yet)
- Anything needing Instagram login or live data: it only reads the export.
