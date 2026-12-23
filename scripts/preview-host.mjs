// A stand-in chat for looking at the question card on this machine: it frames the built card (dist/widget/question.html),
// speaks the MCP Apps host side to it, hands it a look card like the API's, and lists what the card asks of the chat
// (tool calls, messages) on the page. Development only; nothing here ships.
//   node scripts/preview-host.mjs [port] [card.json]   card.json: what evonx_show_question answered (its structuredContent)
import { build } from "esbuild";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const port = Number(process.argv[2] ?? process.env.PORT ?? 4317);
const root = new URL("../", import.meta.url);

const styles = [
  ["realistic-casual", "Realistic Casual"], ["casual", "Royal Casual"], ["realistic", "AAA Realistic"], ["toon-casual", "Toon Casual"],
  ["hybrid-casual", "Hybrid Casual"], ["minimal-casual", "Minimal Casual"], ["cube-hybrid-casual", "Cube Hybrid Casual"], ["cartoon", "Cartoon"],
  ["pixel-art", "Pixel Art"], ["painted", "Painted"], ["fantasy-mmo", "Fantasy MMO"], ["anime", "Anime"],
];
const themes = [
  ["fantasy-medieval", "Fantasy Medieval"], ["sci-fi", "Sci-Fi"], ["cyberpunk", "Cyberpunk"], ["pirate", "Pirate"], ["western", "Western"],
  ["zombie", "Zombie"], ["samurai", "Samurai"], ["steampunk", "Steampunk"], ["mythology", "Mythology"], ["modern-city", "Modern City"],
  ["military", "Military"], ["horror", "Horror"], ["frozen-survival", "Frozen Survival"], ["post-apocalyptic", "Post-Apocalyptic"],
];
const options = (question, rows, folder, recommended) =>
  rows.map(([value, label], i) => ({
    id: `question:${question}:${i}`, label, description: null, value,
    imageUrl: folder ? `https://evonx.ai/onboarding/${folder}/${value}.jpg` : null,
    recommended: value === recommended, unavailable: false,
  }));
const sample = {
  gameId: "game-1", name: "Gem Garden", status: "needs_answer", consoleUrl: "https://evonx.ai/businesses/game-1",
  pendingQuestion: {
    cardId: "card-1", pictures: true,
    questions: [
      { id: "aaaaaaaaaaaa", question: "Which look should Gem Garden have?", kind: "art_style", options: options("aaaaaaaaaaaa", styles, "art-styles", "toon-casual") },
      { id: "bbbbbbbbbbbb", question: "Which world is it set in?", kind: "art_theme", options: options("bbbbbbbbbbbb", themes, "art-themes", "fantasy-medieval") },
      {
        id: "cccccccccccc", question: "Where is it played?", kind: "art_platform",
        options: [
          { id: "question:cccccccccccc:0", label: "Phone, upright", description: "One thumb, portrait.", value: "portrait", imageUrl: null, recommended: true, unavailable: false },
          { id: "question:cccccccccccc:1", label: "Phone, sideways", description: "Two thumbs, landscape.", value: "landscape", imageUrl: null, recommended: false, unavailable: false },
          { id: "question:cccccccccccc:2", label: "Computer", description: "Keyboard and mouse.", value: "desktop", imageUrl: null, recommended: false, unavailable: true },
        ],
      },
    ],
  },
};

const fixture = process.argv[3] ? JSON.parse(await readFile(process.argv[3], "utf8")) : sample;

const hostSource = `
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
const fixture = ${JSON.stringify(fixture)};
const frame = document.getElementById("card");
const log = document.getElementById("log");
const say = (kind, data) => { const li = document.createElement("li"); li.textContent = kind + " " + JSON.stringify(data); li.dataset.kind = kind; log.append(li); };
const dark = new URLSearchParams(location.search).get("theme") === "dark";
document.documentElement.dataset.theme = dark ? "dark" : "light";
const fail = new URLSearchParams(location.search).get("fail") === "1";
{
  const bridge = new AppBridge(null, { name: "Card preview host", version: "1.0.0" }, { serverTools: {}, message: { text: {} }, logging: {} }, { hostContext: { theme: dark ? "dark" : "light" } });
  bridge.oncalltool = async (params) => {
    say("tools/call", params);
    return fail
      ? { isError: true, content: [{ type: "text", text: "EvonX API error (409): That question is no longer open." }] }
      : { content: [{ type: "text", text: "Answer sent." }] };
  };
  bridge.onmessage = async (params) => { say("ui/message", params); return {}; };
  bridge.onsizechange = ({ height }) => { if (height) frame.style.height = height + "px"; };
  bridge.oninitialized = () => {
    bridge.sendToolInput({ arguments: { game_id: fixture.gameId } });
    bridge.sendToolResult({ content: [{ type: "text", text: "shown" }], structuredContent: fixture });
  };
  // The chat listens before the card loads, so the card's first word is never missed.
  await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
  frame.src = "/card";
}
`;

const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Card preview</title>
<style>
  html[data-theme="dark"] body { background: #212121; color: #eee; }
  body { font: 14px system-ui; margin: 0; padding: 24px; background: #fff; color: #222; }
  .chat { max-width: 720px; margin: 0 auto; }
  .bubble { margin: 0 0 12px auto; width: fit-content; background: #8882; padding: 8px 14px; border-radius: 16px; }
  iframe { width: 100%; height: 200px; border: 0; display: block; }
  ol { font: 12px ui-monospace, monospace; padding-left: 20px; opacity: .8; word-break: break-all; }
</style></head><body><div class="chat">
<p class="bubble">Make a match-3 game called Gem Garden</p>
<iframe id="card" title="EvonX question card"></iframe>
<ol id="log"></ol></div><script type="module" src="/host.js"></script></body></html>`;

const host = await build({ stdin: { contents: hostSource, resolveDir: root.pathname, loader: "js" }, bundle: true, format: "esm", write: false });

createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (path === "/host.js") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(host.outputFiles[0].text);
  if (path === "/card") return res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" }).end(await readFile(new URL("dist/widget/question.html", root)));
  if (path === "/") return res.writeHead(200, { "Content-Type": "text/html" }).end(page);
  res.writeHead(404).end();
}).listen(port, "127.0.0.1", () => console.log(`card preview: http://127.0.0.1:${port}/`));
