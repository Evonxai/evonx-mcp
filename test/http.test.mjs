import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttp } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpServer } from "../dist/index.js";

const ALICE = `evx_${"a".repeat(48)}`;
const BOB = `evx_${"b".repeat(48)}`;
const SIGNED_IN = `evxat_${"c".repeat(43)}`;
const REVOKED = `evx_${"d".repeat(48)}`;
const WHO = { [ALICE]: "alice@example.com", [BOB]: "bob@example.com", [SIGNED_IN]: "carol@example.com" };

// A fake EvonX public API: knows three credentials, records what it was asked and answers like the real one.
function fakeApi() {
  const calls = [];
  const server = createHttp((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const credential = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      calls.push({ method: req.method, url: req.url, credential, agent: req.headers["user-agent"], body: body ? JSON.parse(body) : null });
      res.setHeader("Content-Type", "application/json");
      const email = WHO[credential];
      if (!email) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ success: false, message: "bad key" }));
      }
      const path = req.url.replace("/api/v1/public", "");
      if (path === "/session")
        return res.end(JSON.stringify({ success: true, data: credential.startsWith("evxat_") ? { kind: "oauth", expiresInSeconds: 3600 } : { kind: "api_key", expiresInSeconds: null } }));
      if (path === "/me")
        return res.end(JSON.stringify({ success: true, data: { userId: "u1", email, organizationId: "o1", plan: { name: "Pro" }, credits: { leftUsd: 5, canBuyCredits: true } } }));
      if (path.startsWith("/templates"))
        return res.end(JSON.stringify({ success: true, data: { count: 1, templates: [{ id: "bubble", title: "Bubble shooter (aim a bubble off the walls)", description: "A long brief.", games: ["Some Other Game"], isDefault: false }] } }));
      if (path.startsWith("/games?"))
        return res.end(JSON.stringify({ success: true, data: { count: 1, games: [{ gameId: "g1", name: "Pop", createdAtUtc: "2026-01-01T00:00:00Z", lastActivityAtUtc: "2026-01-02T00:00:00Z", consoleUrl: "https://evonx.ai/businesses/g1" }] } }));
      if (path.startsWith("/games/g1/messages"))
        return res.end(JSON.stringify({ success: true, data: { gameId: "g1", sessionId: "s1", messages: [{ id: "m1", role: "user", content: "Hi", createdAtUtc: "2026-01-01T00:00:00Z" }] } }));
      if (req.method === "POST" && path === "/games")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g1", status: "building", consoleUrl: "https://evonx.ai/businesses/g1" } }));
      if (path === "/games/g2")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g2", status: "not_started", lastReply: "Verify your e-mail first.", consoleUrl: "https://evonx.ai/businesses/g2" } }));
      if (path === "/games/g1")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g1", status: "complete", sessionId: "s1", playUrl: "https://x.preview.evonx.ai/" } }));
      res.end(JSON.stringify({ success: true, data: { count: 0 } }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

async function start(options = {}) {
  const api = await fakeApi();
  const lines = [];
  const mcp = await startHttpServer({ port: 0, apiUrl: api.url, log: (line) => lines.push(line), ...options });
  return {
    api,
    lines,
    url: `${mcp.url}/mcp`,
    base: mcp.url,
    async stop() {
      await mcp.close();
      api.server.close();
    },
  };
}

async function connect(url, credential) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: credential ? { headers: { Authorization: `Bearer ${credential}` } } : undefined,
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  return client;
}

const post = (url, credential, body, headers = {}) =>
  fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const PING = { jsonrpc: "2.0", id: 1, method: "ping" };

test("over HTTP: lists the twelve tools and drives a game from prompt to play URL", async () => {
  const it = await start();
  const client = await connect(it.url, ALICE);
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 12);
    for (const tool of tools) assert.ok(tool.title && tool.annotations, `${tool.name} has a title and annotations`);
    // Directories (Claude's among them) ask every tool that changes something to say so: a tool that writes
    // is never read-only and always destructive, so the client asks the user before it runs.
    const writers = ["evonx_answer_question", "evonx_create_game", "evonx_publish_game", "evonx_send_message"];
    for (const tool of tools) {
      const writes = writers.includes(tool.name);
      assert.equal(tool.annotations.readOnlyHint, !writes, `${tool.name} readOnlyHint`);
      assert.equal(tool.annotations.destructiveHint, writes, `${tool.name} destructiveHint`);
      // Every hint is said outright, never left to a default. Only publishing leaves the signed-in
      // workspace: it puts the game on a public address.
      assert.equal(tool.annotations.openWorldHint, tool.name === "evonx_publish_game", `${tool.name} openWorldHint`);
      // Directory listings read annotations.title; a description tells what the tool does and never
      // directs the model to another tool (the flow lives in the server's instructions).
      assert.equal(tool.annotations.title, tool.title, `${tool.name} annotations.title`);
      assert.doesNotMatch(tool.description, /evonx_/, `${tool.name} description names no other tool`);
    }

    const created = await client.callTool({ name: "evonx_create_game", arguments: { prompt: "A bubble shooter" } });
    assert.ok(!created.isError);
    assert.match(created.content[0].text, /gameId g1/);
    // Over HTTP a request stands alone and does not say whether its client draws cards: the answer covers both.
    assert.match(created.content[0].text, /Where this client draws cards: .* Where it draws none .*Read the game's status/);
    const sent = it.api.calls.find((c) => c.method === "POST" && c.url === "/api/v1/public/games");
    assert.deepEqual(sent.body, { prompt: "A bubble shooter" });
    assert.equal(sent.credential, ALICE);
    assert.match(sent.agent, /^evonx-mcp\/.+ \(remote\)$/);

    const status = await client.callTool({ name: "evonx_get_game_status", arguments: { game_id: "g1" } });
    assert.match(status.content[0].text, /ready\. Play: https:\/\/x\.preview\.evonx\.ai/);

    // A project nothing was built in is never "ready": the client is told why, in EvonX's own words.
    const gated = await client.callTool({ name: "evonx_get_game_status", arguments: { game_id: "g2" } });
    assert.match(gated.content[0].text, /^Nothing was built yet\. EvonX answered: Verify your e-mail first\./);
    assert.doesNotMatch(gated.content[0].text, /ready/);
  } finally {
    await client.close();
    await it.stop();
  }
});

test("every request acts as its own credential, also side by side", async () => {
  const it = await start();
  const [alice, bob, carol] = await Promise.all([connect(it.url, ALICE), connect(it.url, BOB), connect(it.url, SIGNED_IN)]);
  try {
    const answers = await Promise.all(
      [alice, bob, carol, alice, bob, carol, bob, alice].map((client) => client.callTool({ name: "evonx_whoami", arguments: {} })),
    );
    const emails = answers.map((a) => /"email": "([^"]+)"/.exec(a.content[0].text)[1]);
    assert.deepEqual(emails, [
      "alice@example.com", "bob@example.com", "carol@example.com",
      "alice@example.com", "bob@example.com", "carol@example.com",
      "bob@example.com", "alice@example.com",
    ]);
  } finally {
    await Promise.all([alice.close(), bob.close(), carol.close()]);
    await it.stop();
  }
});

test("no credential is a 401 that says how to get in, and names the sign-in only when it is on", async () => {
  const keysOnly = await start();
  const signIn = await start({ publicUrl: "https://mcp.example.com", oauthIssuer: "https://api.example.com/" });
  try {
    const plain = await post(keysOnly.url, null, PING);
    assert.equal(plain.status, 401);
    assert.equal(plain.headers.get("www-authenticate"), 'Bearer realm="EvonX MCP"');
    assert.equal((await fetch(`${keysOnly.base}/.well-known/oauth-protected-resource`)).status, 404);
    assert.equal(keysOnly.api.calls.length, 0, "the API is not asked about a request with no credential");

    const withSignIn = await post(signIn.url, null, PING);
    assert.equal(withSignIn.status, 401);
    assert.equal(
      withSignIn.headers.get("www-authenticate"),
      'Bearer realm="EvonX MCP", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", scope="games"',
    );
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const metadata = await (await fetch(`${signIn.base}${path}`)).json();
      assert.equal(metadata.resource, "https://mcp.example.com/mcp");
      assert.deepEqual(metadata.authorization_servers, ["https://api.example.com"]);
      assert.deepEqual(metadata.scopes_supported, ["games"]);
    }
  } finally {
    await keysOnly.stop();
    await signIn.stop();
  }
});

test("a refused credential is a 401, asked of the API once, and never written to the log", async () => {
  const it = await start();
  try {
    for (let i = 0; i < 3; i++) {
      const response = await post(it.url, REVOKED, PING);
      assert.equal(response.status, 401);
      assert.match(response.headers.get("www-authenticate"), /error="invalid_token"/);
    }
    assert.equal(it.api.calls.filter((c) => c.url === "/api/v1/public/session").length, 1);

    const malformed = await post(it.url, "not-a-key", PING);
    assert.equal(malformed.status, 401);
    assert.equal(it.api.calls.length, 1, "a credential of the wrong shape never reaches the API");

    assert.equal((await post(it.url, ALICE, PING)).status, 200);
    const log = it.lines.join("\n");
    for (const secret of [ALICE, REVOKED, "not-a-key"]) assert.ok(!log.includes(secret), "no credential in the log");
    assert.match(log, /POST \/mcp 200 .* ping cred=[0-9a-f]{16}/);
  } finally {
    await it.stop();
  }
});

test("only POST is served, within the size limit, as JSON", async () => {
  const it = await start();
  try {
    const get = await fetch(it.url, { headers: { Authorization: `Bearer ${ALICE}`, Accept: "text/event-stream" } });
    assert.equal(get.status, 405);
    assert.equal(get.headers.get("allow"), "POST, OPTIONS");
    assert.equal((await fetch(it.url, { method: "DELETE", headers: { Authorization: `Bearer ${ALICE}` } })).status, 405);

    assert.equal((await post(it.url, ALICE, "{not json")).status, 400);
    assert.equal((await post(it.url, ALICE, { jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(300 * 1024) } })).status, 413);

    const ok = await post(it.url, ALICE, PING);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("content-type"), /^application\/json/);
    assert.equal(ok.headers.get("mcp-session-id"), null, "no session is kept");
    assert.equal(ok.headers.get("access-control-allow-origin"), "*");

    const preflight = await fetch(it.url, { method: "OPTIONS", headers: { Origin: "http://localhost:6274", "Access-Control-Request-Method": "POST" } });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-headers"), /Authorization/);

    assert.equal((await fetch(`${it.base}/healthz`)).status, 200);
    assert.equal((await fetch(`${it.base}/nowhere`)).status, 404);
  } finally {
    await it.stop();
  }
});

test("an address that keeps coming without a valid credential is slowed down; a caller known to be good is not", async () => {
  const it = await start();
  try {
    assert.equal((await post(it.url, ALICE, PING)).status, 200);

    let last;
    for (let i = 0; i < 61; i++) last = await post(it.url, null, PING);
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get("retry-after")) > 0);

    // Many callers share an address (a client's own servers): the one with a good credential goes on working,
    // and one never seen before is not asked about until the address calms down.
    assert.equal((await post(it.url, ALICE, PING)).status, 200);
    const asked = it.api.calls.length;
    assert.equal((await post(it.url, BOB, PING)).status, 429);
    assert.equal(it.api.calls.length, asked);
  } finally {
    await it.stop();
  }
});

test("a local server refuses another site's page, and a server answers only to its own host names", async () => {
  const local = await start();
  const named = await start({ allowedHosts: ["mcp.example.com"] });
  try {
    assert.equal((await post(local.url, ALICE, PING, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await post(local.url, ALICE, PING, { Origin: "http://localhost:6274" })).status, 200);
    assert.equal((await post(named.url, ALICE, PING)).status, 403);
    assert.equal((await fetch(`${named.base}/healthz`)).status, 200, "the container's own health check is not held to a host name");
  } finally {
    await local.stop();
    await named.stop();
  }
});

test("when the API cannot be reached the answer is a 503, not a sign-in", async () => {
  const mcp = await startHttpServer({ port: 0, apiUrl: "http://127.0.0.1:1", log: () => {} });
  try {
    const response = await post(`${mcp.url}/mcp`, ALICE, PING);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("www-authenticate"), null);
  } finally {
    await mcp.close();
  }
});

test("over HTTP: an answer carries what the chat asked for, not internal ids, timestamps or other games' names", async () => {
  const it = await start();
  const client = await connect(it.url, ALICE);
  try {
    const text = async (name, args = {}) => (await client.callTool({ name, arguments: args })).content[0].text;

    const me = await text("evonx_whoami");
    assert.match(me, /alice@example\.com/);
    assert.match(me, /"leftUsd": 5/);
    assert.doesNotMatch(me, /userId|organizationId|canBuyCredits/);

    const templates = await text("evonx_list_templates");
    assert.match(templates, /"id": "bubble"/);
    assert.match(templates, /"title": "Bubble shooter"/);
    assert.doesNotMatch(templates, /Some Other Game|A long brief|aim a bubble/);

    const games = await text("evonx_list_games");
    assert.match(games, /"gameId": "g1"/);
    assert.doesNotMatch(games, /AtUtc/);

    const messages = await text("evonx_get_messages", { game_id: "g1" });
    assert.match(messages, /"content": "Hi"/);
    assert.doesNotMatch(messages, /sessionId|"id"|AtUtc/);

    assert.doesNotMatch(await text("evonx_get_game_status", { game_id: "g1" }), /sessionId/);
  } finally {
    await client.close();
    await it.stop();
  }
});
