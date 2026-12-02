# leftonread

Your Instagram data export, turned into pages you actually open: a Wrapped for
every chat and a ranked, searchable archive of every reel you traded in DMs.
Everything runs locally. Your messages never leave your machine.

## Run it

```bash
npx @nitrimandylis/leftonread ingest ~/Downloads/instagram-*.zip
npm i -g @nitrimandylis/leftonread     # or: bun add -g @nitrimandylis/leftonread
lor wrapped
lor reels
man lor
```

Needs Node 24+ and `unzip`. Get the export from Instagram: Accounts Center >
Your information and permissions > Download your information, tick Messages,
format **JSON**. Big exports come as several zips; pass them all to one `ingest`.

| Command | What you get |
| --- | --- |
| `lor ingest <zip\|folder>...` | Reads the export into `~/.config/leftonread/data.db`. Safe to rerun. |
| `lor chats` | Every chat and its message count. |
| `lor wrapped [--chat name]` | Per-chat Wrapped: who texts first, reply time each way, peak hour, longest streak, words only you two use, reel balance, reactions. 9:16 slides with Save PNG. |
| `lor reels` | Every shared reel ranked by reactions, laugh replies within 30 min, and how many chats it was forwarded to. Search by caption, creator, chat, person or month. |

`--anon` swaps names for "them" before you post a slide. Every command takes
`--json` and prints one JSON value instead of the summary.

## Agent skill

`leftonread-cli/SKILL.md` tells a coding agent how to drive `lor`: every
command runs unattended with `--json`, the traps (ingest first, `--chat` matches
first names, owner detection), and what it cannot do yet. Copy the folder into
your agent's skills directory.

## Under the hood

```mermaid
flowchart LR
  zip[export zips] -- unzip, only message_N.json --> ingest
  ingest -- fix Meta's mojibake, dedupe --> db[(node:sqlite)]
  db --> wrapped[wrapped.html]
  db --> reels[reels.html]
```

Zero runtime dependencies. Each page is one HTML file with the data inlined.
The reels page loads Instagram's embed script to play each reel as you scroll.

MIT
