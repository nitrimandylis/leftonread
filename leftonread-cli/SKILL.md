---
name: leftonread-cli
description: Drive the lor CLI (npm @nitrimandylis/leftonread), which turns an Instagram data export into a per-chat Wrapped and a ranked, searchable archive of every reel traded in DMs. Use when the user mentions their Instagram export or data download, Instagram DMs stats, "who texts first", reply times, a chat Wrapped, story slides of a friendship, best or funniest reels they sent, finding a reel someone sent them, or leftonread / lor.
---

# lor (leftonread)

## Setup
- Needs Node 24+ and `unzip`. If `lor` is not on PATH it has not been installed: offer `npm i -g @nitrimandylis/leftonread`, or run once with `npx @nitrimandylis/leftonread <command>`.
- The user gets the export from Instagram: Accounts Center > Your information and permissions > Download your information, Messages ticked, **JSON** format. HTML exports do not work. Large exports arrive as several zips: pass all of them to one `ingest`.
- Data lives in `~/.config/leftonread/` (`data.db`, `wrapped.html`, `reels.html`). These are private messages: never paste their contents anywhere outside the conversation, never commit them.

## Commands (all run unattended, none wait for input)
- `lor ingest <zip|folder>... --json`: a few seconds per 100k messages. Safe to rerun; duplicates are skipped.
- `lor chats --json`: instant. Use it to find a name for `--chat`.
- `lor wrapped [--chat <first name>] [--anon] --json`: writes the page and prints stats; `--json` never opens a browser. Without `--json` it opens the browser, which is fine to run but leaves a window for the user.
- `lor reels [--anon] --json`: top 20 reels plus the page path.
- Every command takes `--db <path>`.

## Things that will bite you
- Run `ingest` first. Every other command exits 1 with "no data yet" until then.
- `--chat` matches the other person's **first name**, substring, case-insensitive, one-to-one chats only. Groups have no Wrapped in 0.1.0.
- `--anon` changes names in output and pages to "them" / "chat N", but `--chat` still matches real names.
- The owner of the export is guessed from "You sent an attachment." messages. `ingest --json` reports it as `owner`; if that is wrong, every "you" stat is wrong.
- Times use the machine's local time zone.
- `replyMinutes.me`/`.them` is `null` when there were no replies in that direction, not zero.

## Cannot do (yet)
- Keepsake booklets, taste map, saved-posts backlog: planned, not built.
- Group-chat Wrapped.
- Anything needing Instagram login or live data: it only reads the export.
