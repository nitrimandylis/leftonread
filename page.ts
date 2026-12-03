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
/* Paper and ink, one loud colour for "them". Headings in Futura, reading text in Georgia, nothing under 15px. */
:root { --bg: #f4efe6; --ink: #141414; --muted: #6b665c; --line: #d6cfc0; --them: #ff3d7f; --display: Futura, "Century Gothic", "Trebuchet MS", "Helvetica Neue", Arial, sans-serif; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #141414; --ink: #f4efe6; --muted: #a39d90; --line: #3a3833; --them: #c8f03c; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 18px/1.5 Georgia, "Times New Roman", serif; }
a { color: inherit; }
main { max-width: 1100px; margin: 0 auto; padding: 40px 20px 96px; }
h1 { font: 700 clamp(44px, 7vw, 84px)/1 var(--display); letter-spacing: -0.02em; margin: 14px 0 10px; }
h2, h3 { font-family: var(--display); }
button { font: 700 15px/1 var(--display); letter-spacing: 0.06em; text-transform: uppercase; padding: 12px 16px; border: 2px solid var(--ink); border-radius: 0; background: transparent; color: var(--ink); cursor: pointer; }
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
