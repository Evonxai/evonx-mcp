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
      if (req.method === "POST" && req.url === "/api/v1/public/games/g1/messages")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g1", sessionId: "s", runId: "r2", delivery: "started", consoleUrl: "https://evonx.ai/businesses/g1" } }));
      if (req.method === "POST" && req.url === "/api/v1/public/games/g2/messages")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g2", sessionId: "s", runId: null, delivery: "answered", reply: "You are out of credits.", consoleUrl: "https://evonx.ai/businesses/g2" } }));
      if (req.url === "/api/v1/public/games/g1")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g1", status: "complete", playUrl: "https://x.preview.evonx.ai/" } }));
      if (req.url === "/api/v1/public/games/g2")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g2", status: "needs_answer", lastReply: "Pick a look.", pendingQuestion: QUESTION, consoleUrl: "https://evonx.ai/businesses/g2" } }));
      if (req.url === "/api/v1/public/games/g3")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g3", status: "building", playable: true, pendingQuestion: QUESTION, consoleUrl: "https://evonx.ai/businesses/g3" } }));
      if (req.method === "POST" && req.url === "/api/v1/public/games/g2/questions/card-1/answer")
        return res.end(JSON.stringify({ success: true, data: { gameId: "g2", sessionId: "s", runId: "r1", delivery: "started", answered: "Which look? → Pixel art" } }));
      if (req.method === "POST" && req.url === "/api/v1/public/games/g2/questions/card-old/answer") {
        res.statusCode = 409;
        return res.end(JSON.stringify({ success: false, message: "That question is no longer open. The open one is 'card-1': read pendingQuestion of GET /api/v1/public/games/{gameId}." }));
      }
      res.end(JSON.stringify({ success: true, data: { count: 0 } }));
    });
  });
  return new Promise((resolve) => server.listen(0, () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

// The look card as GET games/{id} carries it: every id an answer names.
const QUESTION = {
  cardId: "card-1",
  pictures: true,
  questions: [
    {
      id: "q-look",
      question: "Which look?",
      kind: "art_style",
      options: [
        { id: "question:q-look:0", label: "Cartoon", imageUrl: "https://evonx.ai/onboarding/art-styles/cartoon.jpg", recommended: false, unavailable: false },
        { id: "question:q-look:1", label: "Pixel art", imageUrl: "https://evonx.ai/onboarding/art-styles/pixel-art.jpg", dimension: "2d", recommended: true, unavailable: false },
      ],
    },
    {
      id: "q-platform",
      question: "Where is it played?",
      kind: "art_platform",
      options: [
        { id: "question:q-platform:0", label: "Phone, upright", recommended: true, unavailable: false },
        { id: "question:q-platform:1", label: "Computer", recommended: false, unavailable: true },
      ],
    },
    {
      id: "q-hero",
      question: "Which variant should hero have?",
      options: [
        { id: "question:q-hero:0", label: "Variant 1", recommended: true, unavailable: false, credits: 400 },
        { id: "question:q-hero:1", label: "Variant 2", recommended: false, unavailable: false, credits: 400 },
      ],
    },
  ],
};

async function connect(env, capabilities = {}) {
  const transport = new StdioClientTransport({ command: process.execPath, args: ["dist/cli.js"], env: { ...process.env, ...env } });
  const client = new Client({ name: "test", version: "0" }, { capabilities });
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

test("an open question reaches the chat with its options and is answered by their ids", async () => {
  const api = await fakeApi();
  const client = await connect({ EVONX_API_KEY: "evx_test", EVONX_API_URL: api.url });
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === "evonx_answer_question"));

    // The status says a question waits and what it asks; the options are the card's to carry.
    const status = await client.callTool({ name: "evonx_get_game_status", arguments: { game_id: "g2" } });
    assert.ok(!status.isError);
    assert.match(status.content[0].text, /waiting for the user's answer before it goes on \(Which look\? \/ Where is it played\? \/ Which variant should hero have\?\)/);
    assert.match(status.content[0].text, /evonx_show_question/);
    assert.doesNotMatch(status.content[0].text, /question:q-look:1/);

    // Showing it: the card's data for a client that draws cards, the same options as text for one that does not.
    const show = tools.find((t) => t.name === "evonx_show_question");
    assert.equal(show._meta.ui.resourceUri, "ui://evonx/game-card-v1.html");
    const shown = await client.callTool({ name: "evonx_show_question", arguments: { game_id: "g2" } });
    assert.ok(!shown.isError);
    const card = shown.structuredContent.pendingQuestion;
    assert.equal(shown.structuredContent.gameId, "g2");
    assert.equal(card.cardId, "card-1");
    assert.deepEqual(card.questions.map((q) => q.id), ["q-look", "q-platform", "q-hero"]);
    assert.equal(card.questions[0].options[1].imageUrl, "https://evonx.ai/onboarding/art-styles/pixel-art.jpg");
    assert.equal(card.questions[0].options[1].recommended, true);
    // What the option is made in, so the card never offers a 2D camera for a 3D game.
    assert.equal(card.questions[0].options[1].dimension, "2d");
    assert.equal(card.questions[0].options[0].dimension, null);
    // What a pick costs is on the card and in the text; an option that costs nothing by itself says nothing.
    assert.match(card.questions[2].options[1].description, /400 credits/);
    assert.equal(card.questions[0].options[0].description, null);
    const text = shown.content[0].text;
    assert.match(text, /Which look\? \[question_id q-look\]/);
    assert.match(text, /- Pixel art \(recommended\) \[option_id question:q-look:1\]/);
    // An option the game cannot take is not offered in text.
    assert.doesNotMatch(text, /Computer/);
    assert.match(text, /card_id "card-1"/);
    assert.match(text, /q-hero\]\nYour pick starts the build: 400 credits/);

    // The card itself: one self-contained page that loads nothing but EvonX's pictures.
    const { resources } = await client.listResources();
    assert.deepEqual(resources.map((r) => r.uri), ["ui://evonx/game-card-v1.html", "ui://evonx/question-card-v1.html"]);
    const page = (await client.readResource({ uri: "ui://evonx/game-card-v1.html" })).contents[0];
    assert.equal(page.mimeType, "text/html;profile=mcp-app");
    // Every address the card was ever published at opens today's card: a chat keeps the one it was given.
    for (const { uri } of resources) {
      const [content] = (await client.readResource({ uri })).contents;
      assert.equal(content.uri, uri);
      assert.equal(content.text, page.text);
    }
    assert.deepEqual(page._meta.ui.csp, { resourceDomains: ["https://evonx.ai", "https://api.evonx.ai"] });
    assert.match(page.text, /<div id="game"/);
    // ChatGPT's frame takes the padding off an element of this id.
    assert.doesNotMatch(page.text, /id="root"/);
    assert.doesNotMatch(page.text, /<script[^>]+src=/);
    assert.doesNotMatch(page.text, /<!--SCRIPT-->/);

    // A game with nothing open shows no card data.
    const none = await client.callTool({ name: "evonx_show_question", arguments: { game_id: "g1" } });
    assert.equal(none.structuredContent.pendingQuestion, null);
    assert.match(none.content[0].text, /No question is waiting/);
    assert.equal(none.structuredContent.playUrl, "https://x.preview.evonx.ai/");

    const answered = await client.callTool({
      name: "evonx_answer_question",
      arguments: { game_id: "g2", card_id: "card-1", answers: [{ question_id: "q-look", option_id: "question:q-look:1" }] },
    });
    assert.ok(!answered.isError);
    assert.match(answered.content[0].text, /Answer sent/);
    assert.deepEqual(api.calls.at(-1).body, { answers: [{ questionId: "q-look", optionId: "question:q-look:1" }], skip: false });

    await client.callTool({ name: "evonx_answer_question", arguments: { game_id: "g2", card_id: "card-1", skip: true } });
    assert.deepEqual(api.calls.at(-1).body, { answers: [], skip: true });

    // A card EvonX has gone past: the chat is told to read the game again, in its own words, never the API's path.
    const stale = await client.callTool({ name: "evonx_answer_question", arguments: { game_id: "g2", card_id: "card-old", skip: true } });
    assert.ok(stale.isError);
    assert.match(stale.content[0].text, /no longer open/);
    assert.doesNotMatch(stale.content[0].text, /api\/v1/);
  } finally {
    await client.close();
    api.server.close();
  }
});

test("a new game and a change open the live card, which reads the game with a tool of its own", async () => {
  const api = await fakeApi();
  const client = await connect({ EVONX_API_KEY: "evx_test", EVONX_API_URL: api.url });
  try {
    const { tools } = await client.listTools();
    const meta = (name) => tools.find((t) => t.name === name)._meta;
    for (const name of ["evonx_create_game", "evonx_send_message", "evonx_show_question"])
      assert.equal(meta(name).ui.resourceUri, "ui://evonx/game-card-v1.html", name);
    // The card's reading belongs to the card: a client keeps it from its model, and it draws no second card.
    assert.deepEqual(meta("evonx_read_game_card").ui, { visibility: ["app"] });
    // Reading a status is data for the model: a card for every poll would fill the chat.
    assert.equal(meta("evonx_get_game_status")?.ui, undefined);

    // The first message alone opens the card, before EvonX has asked anything.
    const before = Date.now();
    const created = await client.callTool({ name: "evonx_create_game", arguments: { prompt: "A dragon guards its keep" } });
    const card = created.structuredContent;
    assert.deepEqual([card.gameId, card.status, card.change, card.pendingQuestion], ["g1", "building", false, null]);
    assert.ok(Date.parse(card.at) >= before - 1000);

    // The question asked seconds later reaches the card by its own reading, whole.
    const read = await client.callTool({ name: "evonx_read_game_card", arguments: { game_id: "g2" } });
    assert.equal(read.structuredContent.status, "needs_answer");
    assert.equal(read.structuredContent.pendingQuestion.questions[0].options.length, 2);
    assert.doesNotMatch(read.content[0].text, /question:q-look/);

    const changed = await client.callTool({ name: "evonx_send_message", arguments: { game_id: "g1", message: "Make it night" } });
    assert.deepEqual([changed.structuredContent.gameId, changed.structuredContent.status, changed.structuredContent.change], ["g1", "building", true]);

    // Nobody took the change up: the card carries EvonX's words and waits for no build.
    const refused = await client.callTool({ name: "evonx_send_message", arguments: { game_id: "g2", message: "Make it night" } });
    assert.deepEqual([refused.structuredContent.status, refused.structuredContent.change], ["not_started", false]);
    assert.equal(refused.structuredContent.lastReply, "You are out of credits.");
  } finally {
    await client.close();
    api.server.close();
  }
});

test("a chat whose client draws the card is told to stop there; one whose client does not is told to keep reading", async () => {
  const api = await fakeApi();
  const env = { EVONX_API_KEY: "evx_test", EVONX_API_URL: api.url };
  const draws = await connect(env, { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } });
  const plain = await connect(env);
  try {
    const said = async (client) => (await client.callTool({ name: "evonx_create_game", arguments: { prompt: "A dragon" } })).content[0].text;
    assert.match(await said(draws), /card in front of them.*end your turn/);
    assert.doesNotMatch(await said(draws), /Read the game's status/);
    assert.match(await said(plain), /Read the game's status.*needs_answer/);
    assert.doesNotMatch(await said(plain), /card in front of them|end your turn/);
  } finally {
    await Promise.all([draws.close(), plain.close()]);
    api.server.close();
  }
});

test("a question asked while the build goes on is put to the user too", async () => {
  const api = await fakeApi();
  const client = await connect({ EVONX_API_KEY: "evx_test", EVONX_API_URL: api.url });
  try {
    const status = await client.callTool({ name: "evonx_get_game_status", arguments: { game_id: "g3" } });
    assert.match(status.content[0].text, /^Still building, and EvonX asks the user something meanwhile.*evonx_show_question/);
    const read = await client.callTool({ name: "evonx_read_game_card", arguments: { game_id: "g3" } });
    assert.deepEqual([read.structuredContent.status, read.structuredContent.pendingQuestion.cardId], ["building", "card-1"]);
    // There is a game to play beside the question, whether or not its preview is awake to have an address.
    assert.deepEqual([read.structuredContent.playable, read.structuredContent.playUrl], [true, null]);
    const unbuilt = await client.callTool({ name: "evonx_read_game_card", arguments: { game_id: "g2" } });
    assert.equal(unbuilt.structuredContent.playable, false);
  } finally {
    await client.close();
    api.server.close();
  }
});

test("the chat is not steered to templates", async () => {
  const client = await connect({ EVONX_API_KEY: "evx_test" });
  try {
    assert.doesNotMatch(client.getInstructions(), /evonx_list_templates/);
  } finally {
    await client.close();
  }
});
