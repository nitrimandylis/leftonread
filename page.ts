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
:root { --bg: #f2f2f7; --ink: #111114; --muted: #6c6c73; --line: #d8d8de; --card: #ffffff; --accent: #ff5a36; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #000000; --ink: #f2f2f7; --muted: #8e8e93; --line: #2c2c2e; --card: #1c1c1e; --accent: #ff6a4d; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.45 -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif; }
a { color: inherit; }
main { max-width: 1100px; margin: 0 auto; padding: 24px 16px 80px; }
h1 { font-size: 40px; letter-spacing: -0.02em; margin: 8px 0 4px; }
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
