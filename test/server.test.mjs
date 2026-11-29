import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttp } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// A fake EvonX public API: records what it was asked and answers like the real one.
function fakeApi() {
  const calls = [];
  const server = createHttp((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      res.setHeader("Content-Type", "application/json");
      if (req.headers.authorization !== "Bearer evx_test") {
        res.statusCode = 401;
        return res.end(JSON.stringify({ success: false, message: "bad key" }));
      }
      if (req.method === "POST" && req.url === "/api/v1/public/games")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g1", status: "building", consoleUrl: "https://evonx.ai/businesses/g1" } }));
      if (req.url === "/api/v1/public/games/g1")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g1", status: "complete", playUrl: "https://x.preview.evonx.ai/" } }));
      res.end(JSON.stringify({ success: true, data: { count: 0 } }));
    });
  });
  return new Promise((resolve) => server.listen(0, () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

async function connect(env) {
  const transport = new StdioClientTransport({ command: process.execPath, args: ["dist/cli.js"], env: { ...process.env, ...env } });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return client;
}

test("lists the tools and drives a game from prompt to play URL", async () => {
  const api = await fakeApi();
  const client = await connect({ EVONX_API_KEY: "evx_test", EVONX_API_URL: api.url });
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    for (const name of ["evonx_create_game", "evonx_get_game_status", "evonx_get_play_url", "evonx_list_templates"])
      assert.ok(names.includes(name), name);

    const created = await client.callTool({ name: "evonx_create_game", arguments: { prompt: "A bubble shooter" } });
    assert.ok(!created.isError);
    assert.match(created.content[0].text, /gameId g1/);
    assert.deepEqual(api.calls.at(-1).body, { prompt: "A bubble shooter" });

    const status = await client.callTool({ name: "evonx_get_game_status", arguments: { game_id: "g1" } });
    assert.match(status.content[0].text, /ready\. Play: https:\/\/x\.preview\.evonx\.ai/);
  } finally {
    await client.close();
    api.server.close();
  }
});

test("without a key every tool explains how to get one", async () => {
  const client = await connect({ EVONX_API_KEY: "" });
  try {
    const result = await client.callTool({ name: "evonx_list_games", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /EVONX_API_KEY/);
  } finally {
    await client.close();
  }
});
