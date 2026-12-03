// Shared bits for the HTML outputs: one self-contained file, data inlined as JSON.

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

// Lazy Instagram embeds: give a div data-link="<post url>" and observe it with embedObserver.
export const EMBED_SCRIPT = String.raw`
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
    quote.setAttribute("data-instgrm-permalink", entry.target.dataset.link);
    quote.setAttribute("data-instgrm-version", "14");
    const link = el("a", "", "View on Instagram");
    link.href = entry.target.dataset.link;
    link.target = "_blank";
    quote.append(link);
    entry.target.append(quote);
    processEmbeds();
  }
}, { rootMargin: "400px" });

`;

// "</script>" inside a caption would end the data block early, so escape "<".
function inlineJson(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export function page(title: string, css: string, data: unknown, script: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
/* Two inks on a plain ground: --ink is you and the text, --them is everyone else. Data is set in mono. */
:root { --bg: #ffffff; --ink: #0b0b0b; --muted: #5c5c5c; --line: #cfcfcf; --them: #1626c9; --mono: ui-monospace, "SF Mono", Menlo, Consolas, "Courier New", monospace; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #0c0c0e; --ink: #f4f4f4; --muted: #9a9a9a; --line: #3a3a3a; --them: #ffd400; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.45 "Helvetica Neue", Helvetica, Arial, sans-serif; }
a { color: inherit; }
main { max-width: 1100px; margin: 0 auto; padding: 32px 16px 80px; }
h1 { font-size: clamp(44px, 8vw, 88px); font-weight: 800; line-height: 0.95; letter-spacing: -0.045em; margin: 12px 0 8px; }
button { font: 13px/1 var(--mono); padding: 9px 12px; border: 1px solid var(--ink); border-radius: 0; background: transparent; color: var(--ink); cursor: pointer; }
button:hover { background: var(--ink); color: var(--bg); }
.muted { color: var(--muted); }
${css}
</style>
</head>
<body>
${body}
<script id="data" type="application/json">${inlineJson(data)}</script>
<script>
const DATA = JSON.parse(document.getElementById("data").textContent);
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
${script}
</script>
</body>
</html>
`;
}
