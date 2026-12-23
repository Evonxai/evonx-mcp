// Builds the question card the chat draws (MCP Apps): widget/question.js bundled with the MCP Apps client, set inside
// widget/question.html, written as ONE self-contained file to dist/widget/question.html. The server hands that file out
// as its ui:// resource, so the card loads nothing but EvonX's own pictures.
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const bundle = await build({
  entryPoints: [new URL("widget/question.js", root).pathname],
  bundle: true,
  format: "iife",
  target: "es2020",
  minify: true,
  write: false,
  legalComments: "none",
});
const script = bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = await readFile(new URL("widget/question.html", root), "utf8");
if (!html.includes("<!--SCRIPT-->")) throw new Error("widget/question.html has no <!--SCRIPT--> mark");
await mkdir(new URL("dist/widget/", root), { recursive: true });
await writeFile(new URL("dist/widget/question.html", root), html.replace("<!--SCRIPT-->", () => `<script>${script}</script>`));
console.log(`widget: dist/widget/question.html (${Math.round((html.length + script.length) / 1024)} KB)`);
