// A stand-in chat for looking at the game card on this machine. The page frames the built card and speaks the MCP Apps host
// side to it; every tool goes through the real server (dist/) to a pretend EvonX API that plays a game's life in seconds:
// prepared, a question (preview-question.json), the build's steps, done. What the card asks of the chat is listed under it.
// Development only; nothing here ships.
//   node scripts/preview-host.mjs [port]      then open one of:
//   /            a new game, from the first message          /?open=change   a change to a finished game
//   /?open=show  the card of a game that waits on a question /?open=refused  a change EvonX did not take (no credits)
//   &theme=dark   &again=1 (the chat opened again: the card is handed an old answer)   &down=1 (EvonX cannot be reached)
//   &drawing=1 (EvonX asks which drawing to build, in the middle of the build)
//   &old=1 (with open=show: the card of a chat from 0.3.0)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { build } from "esbuild";
import { randomUUID } from "node:crypto";
import { createServer as createHttp } from "node:http";
import { readFile } from "node:fs/promises";
import { EvonxClient } from "../dist/api.js";
import { GAME_CARD_URI, createServer } from "../dist/server.js";

const port = Number(process.argv[2] ?? process.env.PORT ?? 4317);
const root = new URL("../", import.meta.url);
const question = JSON.parse(await readFile(new URL("scripts/preview-question.json", root), "utf8"));
// A drawing to pick, asked while the build goes on: the pictures stand in for the game's own.
const drawing = {
  cardId: "drawing",
  pictures: false,
  questions: [
    {
      id: "keep",
      question: "Which variant should keep have? The character is built from the one you pick.",
      kind: null,
      options: ["cartoon", "low-poly", "pixel-art"].map((look, i) => ({
        id: `keep:${i}`, label: `Variant ${i + 1}`, description: null, value: null, imageUrl: `https://evonx.ai/onboarding/art-styles/${look}.jpg`, recommended: i === 0, credits: 400,
      })),
    },
  ],
};
const STEPS = ["The valley and the castle", "The dragon flies", "Fire breath", "Knights raid the gate", "Waves and score", "Sound and menus"];

// ── the pretend API ──
const games = new Map();
const ago = (since) => (Date.now() - since) / 1000;
function game(id) {
  const g = games.get(id);
  const base = { gameId: id, name: "Dragon Keep", consoleUrl: `https://evonx.ai/businesses/${id}`, pendingQuestion: null, plan: null, lastReply: null, playUrl: null, playable: false };
  if (g.changed) {
    const done = ago(g.changed) > 14;
    // The work shows a moment after it was asked, as on EvonX.
    return { ...base, status: ago(g.changed) < 2 || done ? "complete" : "building", playUrl: "https://evonx.ai/play", playable: true, lastReply: done ? "It is **night** now: the castle's torches are lit and the knights carry lanterns." : "The game is ready." };
  }
  if (!g.answered) return ago(g.made) < 7 ? { ...base, status: "building" } : { ...base, status: "needs_answer", pendingQuestion: question, lastReply: "Pick a look." };
  const t = ago(g.answered);
  if (t < 5) return { ...base, status: "building" };
  const done = Math.min(Math.floor((t - 5) / 4), STEPS.length);
  const plan = { title: "Dragon Keep", done, total: STEPS.length, steps: STEPS.map((label, i) => ({ label, status: i < done ? "done" : i === done ? "in_progress" : "pending" })) };
  // The first step done is the first game to play; asleep, it has no address of its own.
  const playable = done > 0;
  if (g.drawing && !g.drawn && done > 0) return { ...base, status: done < STEPS.length ? "building" : "needs_answer", plan, playable, pendingQuestion: drawing };
  return done < STEPS.length ? { ...base, status: "building", plan, playable } : { ...base, status: "complete", plan, playable, playUrl: "https://evonx.ai/play", lastReply: "Dragon Keep is ready: fly over the valley, breathe fire on the raiders and keep the gate standing for ten waves." };
}
async function api(url, init) {
  const path = new URL(url).pathname.replace("/api/v1/public", "");
  const answer = (data) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
  const id = path.split("/")[2];
  if (init.method === "GET") return games.get(id)?.down ? new Response("", { status: 503 }) : answer(game(id));
  if (path === "/games") {
    const made = randomUUID();
    games.set(made, { made: Date.now() });
    return answer({ gameId: made, name: "Dragon Keep", runId: "r1", status: "building", consoleUrl: `https://evonx.ai/businesses/${made}` });
  }
  if (path.endsWith("/answer")) return (games.get(id)[games.get(id).answered ? "drawn" : "answered"] = Date.now()), answer({ gameId: id, runId: "r2" });
  if (games.get(id).refuses) return answer({ gameId: id, runId: null, delivery: "answered", reply: "You are out of credits. Add credits to go on with this game.", consoleUrl: `https://evonx.ai/businesses/${id}` });
  games.get(id).changed = Date.now();
  return answer({ gameId: id, runId: "r3", consoleUrl: `https://evonx.ai/businesses/${id}` });
}

const client = new Client({ name: "preview", version: "1" });
const [here, there] = InMemoryTransport.createLinkedPair();
await createServer(new EvonxClient("evx_preview", "https://api.invalid", api)).connect(there);
await client.connect(here);

/** What the chat's model called, before the card came up. */
async function opened(params) {
  const call = (name, args) => client.callTool({ name, arguments: args });
  const kind = params.get("open") ?? "create";
  let result;
  if (kind === "create") result = await call("evonx_create_game", { prompt: "A dragon guards its keep" });
  else {
    const id = randomUUID();
    games.set(id, { made: 0, answered: kind === "show" ? null : 1, refuses: kind === "refused" });
    result = kind === "show" ? await call("evonx_show_question", { game_id: id }) : await call("evonx_send_message", { game_id: id, message: "Make it night" });
  }
  const { gameId } = result.structuredContent;
  if (params.get("again")) {
    result.structuredContent.at = new Date(Date.now() - 3_600_000).toISOString();
    Object.assign(games.get(gameId), { answered: 1 });
  }
  // What 0.3.0 answered: the question alone, with no time on it.
  if (params.get("old")) result.structuredContent = Object.fromEntries(["gameId", "name", "status", "consoleUrl", "pendingQuestion"].map((k) => [k, result.structuredContent[k]]));
  if (params.get("drawing")) Object.assign(games.get(gameId), { drawing: true, answered: Date.now() });
  if (params.get("down")) games.get(gameId).down = true;
  return result;
}

// ── the pretend chat ──
const hostSource = `
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
const params = new URLSearchParams(location.search);
const theme = params.get("theme") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;
const frame = document.getElementById("card");
const log = document.getElementById("log");
const say = (kind, data) => { const li = document.createElement("li"); li.textContent = new Date().toISOString().slice(14, 19) + " " + kind + " " + JSON.stringify(data); li.dataset.kind = kind; log.append(li); };
const post = async (path, body) => (await fetch(path, { method: "POST", body: JSON.stringify(body) })).json();
const result = await post("/open" + location.search, {});
const bridge = new AppBridge(null, { name: "Card preview host", version: "1.0.0" }, { serverTools: {}, openLinks: {}, updateModelContext: { text: {} }, message: { text: {} }, logging: {} }, { hostContext: { theme } });
bridge.oncalltool = async (call) => { say("tools/call", call); return post("/tool", call); };
bridge.onmessage = async (message) => { say("ui/message", message); return {}; };
bridge.onupdatemodelcontext = async (context) => { say("model context", context.content[0].text); return {}; };
bridge.onopenlink = async ({ url }) => { say("open link", url); return {}; };
bridge.onsizechange = ({ height }) => { if (height) frame.style.height = height + "px"; };
bridge.oninitialized = () => { bridge.sendToolInput({ arguments: {} }); bridge.sendToolResult(result); };
// The chat listens before the card loads, so the card's first word is never missed.
await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
frame.src = "/card";
`;

const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Card preview</title>
<style>
  html[data-theme="dark"] { color-scheme: dark; }
  html[data-theme="dark"] body { background: #212121; color: #eee; }
  body { font: 14px system-ui; margin: 0; padding: 24px 16px; background: #fff; color: #222; }
  .chat { max-width: 720px; margin: 0 auto; }
  .bubble { margin: 0 0 12px auto; width: fit-content; background: #8882; padding: 8px 14px; border-radius: 16px; }
  iframe { width: 100%; height: 120px; border: 0; display: block; }
  ol { font: 12px ui-monospace, monospace; padding-left: 20px; opacity: .8; word-break: break-all; }
</style></head><body><div class="chat">
<p class="bubble">Make a game where a dragon guards its keep</p>
<iframe id="card" title="EvonX game card"></iframe>
<ol id="log"></ol></div><script type="module" src="/host.js"></script></body></html>`;

const host = await build({ stdin: { contents: hostSource, resolveDir: root.pathname, loader: "js" }, bundle: true, format: "esm", target: "es2022", write: false });

createHttp(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const send = (type, body) => res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }).end(body);
  let body = "";
  for await (const chunk of req) body += chunk;
  if (url.pathname === "/host.js") return send("text/javascript", host.outputFiles[0].text);
  // The styles ChatGPT's frame adds to the end of a card's head (read from its sandbox page, 2026-12-25), so the card here is the card there.
  if (url.pathname === "/card")
    return send("text/html", (await client.readResource({ uri: GAME_CARD_URI })).contents[0].text.replace("</head>", "<style>html, body, #root { margin-top: 0; margin-bottom: 0; padding-top: 0; padding-bottom: 0; }</style></head>"));
  if (url.pathname === "/open") return send("application/json", JSON.stringify(await opened(url.searchParams)));
  if (url.pathname === "/tool") return send("application/json", JSON.stringify(await client.callTool(JSON.parse(body))));
  if (url.pathname === "/") return send("text/html", page);
  res.writeHead(404).end();
}).listen(port, "127.0.0.1", () => console.log(`card preview: http://127.0.0.1:${port}/`));
