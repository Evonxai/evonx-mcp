// Builds the game card the chat draws (MCP Apps): widget/game-card.js bundled with the MCP Apps client, set inside
// widget/game-card.html, written as ONE self-contained file to dist/widget/game-card.html. The server hands that file out
// as its ui:// resource, so the card loads nothing but EvonX's own pictures.
import { build } from "esbuild";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const bundle = await build({
  entryPoints: [new URL("widget/game-card.js", root).pathname],
  bundle: true,
  format: "iife",
  target: "es2020",
  minify: true,
  write: false,
  legalComments: "none",
});
const script = bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = await readFile(new URL("widget/game-card.html", root), "utf8");
if (!html.includes("<!--SCRIPT-->")) throw new Error("widget/game-card.html has no <!--SCRIPT--> mark");
// Only what this build made is shipped: dist/ is packed as it stands.
await rm(new URL("dist/widget/", root), { recursive: true, force: true });
await mkdir(new URL("dist/widget/", root), { recursive: true });
await writeFile(new URL("dist/widget/game-card.html", root), html.replace("<!--SCRIPT-->", () => `<script>${script}</script>`));
console.log(`widget: dist/widget/game-card.html (${Math.round((html.length + script.length) / 1024)} KB)`);
