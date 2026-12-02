#!/usr/bin/env node
// lor: turns an Instagram data export into pages you actually open.
import { parseArgs } from "node:util";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR, DEFAULT_DB, ingest, openDb } from "./ingest.ts";
import { buildWrapped, wrappedHtml } from "./wrapped.ts";
import { buildReels, reelsHtml } from "./reels.ts";
import pkg from "./package.json" with { type: "json" };

const HELP = `lor ${pkg.version}: your Instagram export, turned into pages you actually open.
Everything runs locally. Nothing leaves your machine.

Usage:
  lor ingest <zip|folder>...   read an export (all zip parts at once is fine)
  lor chats                    list chats and message counts
  lor wrapped [--chat name]    per-chat Wrapped with story slides (Save PNG)
  lor reels                    every shared reel, ranked by how it landed

Options:
  --db <path>     database file (default ~/.config/leftonread/data.db)
  --out <path>    where wrapped/reels write their HTML (default ~/.config/leftonread/)
  --no-open       write the HTML but do not open the browser
  --anon          wrapped/reels: replace names with "them"
  --json          print one JSON value instead of the summary
  -h, --help      show this help
  -v, --version   show the version

Get the export: Instagram > Accounts Center > Your information and permissions >
Download your information. Pick Messages, format JSON, any date range.`;

class UsageError extends Error {}

function fail(message: string, code = 1): never {
  console.error(`lor: ${message}`);
  process.exit(code);
}

function openInBrowser(path: string): void {
  let command = "xdg-open";
  let args = [path];
  if (process.platform === "darwin") command = "open";
  if (process.platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", path];
  }
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => console.error(`lor: could not open a browser. Open ${path} yourself.`));
  child.unref();
}

function requireDb(path: string) {
  if (!existsSync(path)) fail(`no data yet. Run: lor ingest <your-export.zip>`);
  return openDb(path);
}

const FLAGS = {
  db: { type: "string" },
  out: { type: "string" },
  chat: { type: "string" },
  "no-open": { type: "boolean" },
  anon: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

// Which flags each command accepts, besides --db, --json and --help.
const ALLOWED: Record<string, string[]> = {
  ingest: [],
  chats: [],
  wrapped: ["out", "chat", "no-open", "anon"],
  reels: ["out", "no-open", "anon"],
};

export function main(argv: string[]): void {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: FLAGS, allowPositionals: true, strict: true });
  } catch (error) {
    fail(`${(error as Error).message}\nRun lor --help for usage.`, 2);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (values.version) {
    console.log(pkg.version);
    return;
  }

  const [command, ...rest] = positionals;
  if (!command) {
    console.log(HELP);
    return;
  }
  if (!(command in ALLOWED)) fail(`unknown command "${command}". Run lor --help.`, 2);
  for (const flag of ["out", "chat", "no-open", "anon"] as const) {
    if (values[flag] !== undefined && !ALLOWED[command].includes(flag)) fail(`--${flag} does not apply to ${command}.`, 2);
  }
  if (command !== "ingest" && rest.length > 0) fail(`${command} takes no arguments, got "${rest[0]}".`, 2);

  const dbPath = resolve(values.db ?? DEFAULT_DB);
  const json = values.json === true;

  try {
    if (command === "ingest") {
      if (rest.length === 0) throw new UsageError("ingest needs at least one export zip or folder.");
      const summary = ingest(rest, dbPath);
      if (json) console.log(JSON.stringify(summary));
      else {
        console.log(`Read ${summary.files} files: ${summary.added.toLocaleString("en-US")} new messages.`);
        console.log(`${summary.chats} chats, ${summary.messages.toLocaleString("en-US")} messages, ${summary.reels.toLocaleString("en-US")} reels. Owner: ${summary.owner ?? "unknown"}.`);
        console.log(`Saved to ${summary.db}. Next: lor wrapped, lor reels`);
      }
      return;
    }

    const db = requireDb(dbPath);

    if (command === "chats") {
      const { overview } = buildWrapped(db, false);
      if (json) console.log(JSON.stringify(overview.list));
      else for (const c of overview.list) console.log(`${String(c.total).padStart(8)}  ${c.title}${c.isGroup ? "  (group)" : ""}`);
      return;
    }

    if (command === "wrapped") {
      const { overview, chats } = buildWrapped(db, values.anon === true);
      let initial = null;
      if (values.chat !== undefined) {
        const wanted = values.chat.toLowerCase();
        // Match on the real names even with --anon, then show the anonymised card.
        const real = values.anon ? buildWrapped(db, false).chats : chats;
        const match = real.find((c) => c.them.toLowerCase().includes(wanted));
        if (!match) throw new UsageError(`no one-to-one chat matches "${values.chat}". Run lor chats.`);
        initial = chats.find((c) => c.id === match.id) ?? null;
      }
      const path = resolve(values.out ?? join(DATA_DIR, "wrapped.html"));
      writeFileSync(path, wrappedHtml({ overview, chats, initial: initial ? initial.id : null }));
      if (json) {
        console.log(JSON.stringify(initial ? { path, chat: initial } : { path, overview, chats }));
      } else {
        const top = chats[0];
        console.log(`${overview.messages.toLocaleString("en-US")} messages across ${overview.chats} chats.`);
        if (initial) console.log(`You & ${initial.them}: ${initial.total.toLocaleString("en-US")} messages, longest streak ${initial.streak.days} days.`);
        else if (top) console.log(`Top chat: ${top.them}, ${top.total.toLocaleString("en-US")} messages.`);
        console.log(path);
      }
      if (!values["no-open"] && !json) openInBrowser(path);
      return;
    }

    if (command === "reels") {
      const reels = buildReels(db, values.anon === true);
      const path = resolve(values.out ?? join(DATA_DIR, "reels.html"));
      writeFileSync(path, reelsHtml(reels));
      if (json) {
        console.log(JSON.stringify({ path, total: reels.length, top: reels.slice(0, 20) }));
      } else {
        console.log(`${reels.length.toLocaleString("en-US")} reels ranked.`);
        for (const r of reels.slice(0, 5)) {
          console.log(`  ${r.score.toFixed(1).padStart(5)}  @${r.creator || "unknown"}  ${r.caption.split("\n")[0].slice(0, 60)}`);
        }
        console.log(path);
      }
      if (!values["no-open"] && !json) openInBrowser(path);
      return;
    }
  } catch (error) {
    fail((error as Error).message, error instanceof UsageError ? 2 : 1);
  }
}

// Run only when executed directly, not when imported by tests.
function isEntry(): boolean {
  const script = process.argv[1];
  if (!script) return false;
  const self = fileURLToPath(import.meta.url);
  if (script === self) return true;
  try {
    return realpathSync(script) === realpathSync(self);
  } catch {
    return false;
  }
}

if (isEntry()) main(process.argv.slice(2));
