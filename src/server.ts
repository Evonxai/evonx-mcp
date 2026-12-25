/**
 * The EvonX MCP server itself: the twelve tools and the game card (an MCP Apps view), defined once. The transport is the caller's choice:
 * stdio (index.ts, one user, the key in EVONX_API_KEY) or Streamable HTTP (http.ts, a client per request).
 */
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RESOURCE_MIME_TYPE, getUiCapability, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { EvonxApiError, EvonxClient } from "./api.js";

export const VERSION = "0.4.5";

export const KEY_HELP =
  "Set EVONX_API_KEY to an EvonX API key (evx_…). Create one at https://evonx.ai/settings?tab=api-keys. " +
  "It acts as your account and uses your normal EvonX credits.";

/**
 * The game card a chat draws in place (MCP Apps): one card that follows a game from the message that started it, through
 * EvonX's question and the build, to the Play button.
 *
 * EVERY ADDRESS THE CARD WAS EVER PUBLISHED AT, newest first; the tools name the first. A client keeps a card it has loaded,
 * so a card that changes in a way an old copy would break gets a new address, put in front. None is taken away: chats keep
 * the address they were given, and all of them open today's card, which reads the game by its id.
 */
export const CARD_ADDRESSES = ["ui://evonx/game-card-v1.html", "ui://evonx/question-card-v1.html"] as const;
export const GAME_CARD_URI = CARD_ADDRESSES[0];

/**
 * Where the card's pictures come from, the only addresses it may load anything from: the looks and worlds are EvonX's own
 * pictures, a drawing made for this game is behind a signed address of the API.
 */
const PICTURE_ORIGINS = ["https://evonx.ai", "https://api.evonx.ai"];

/** The built card (scripts/build-widget.mjs), one self-contained file beside the compiled server. */
const gameCardHtml = (): string => readFileSync(new URL("./widget/game-card.html", import.meta.url), "utf8");

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(summary: string, data: unknown): ToolResult {
  return { content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(data, null, 2)}` }] };
}

function fail(error: unknown): ToolResult {
  const message =
    error instanceof EvonxApiError
      ? `EvonX API error (${error.status}): ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error);
  return { content: [{ type: "text", text: message }], isError: true };
}

type Row = Record<string, unknown>;

/** The API's answer without the fields a chat has no use for: internal ids, timestamps, flags. */
function without(data: Row, ...keys: string[]): Row {
  const out: Row = { ...data };
  for (const key of keys) delete out[key];
  return out;
}

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

/**
 * An option's own line. A character's look has none, and picking it starts its build: the line says what that takes, as EvonX's own
 * card does, before the user answers.
 */
const lineOf = (option: Row): string | null =>
  text(option.description) ??
  (typeof option.credits === "number" && option.credits > 0
    ? `Your pick starts the build: ${option.credits} credits, charged when it is in the game and returned if it cannot be made.`
    : null);

/** The open question as the card and the chat read it: the API's card without the route a chat has no use for. */
function cardOf(card: Row): Row {
  return {
    cardId: String(card.cardId ?? ""),
    pictures: card.pictures === true,
    questions: rows(card.questions).map((q) => ({
      id: String(q.id ?? ""),
      question: String(q.question ?? ""),
      kind: text(q.kind),
      options: rows(q.options).map((o) => ({
        id: String(o.id ?? ""),
        label: String(o.label ?? ""),
        description: lineOf(o),
        value: text(o.value),
        imageUrl: text(o.imageUrl),
        dimension: text(o.dimension),
        recommended: o.recommended === true,
        unavailable: o.unavailable === true,
      })),
    })),
  };
}

/** The game as the card draws it. `change`: the card was opened by a change to a game that was there already. */
function gameCard(data: Row, gameId: string, change = false): Row {
  const plan = isRow(data.plan) ? data.plan : null;
  return {
    gameId: String(data.gameId ?? gameId),
    name: text(data.name),
    status: String(data.status ?? "unknown"),
    change,
    // When this was true: a chat opened again hands the card its first answer, and the card then reads the game anew.
    at: new Date().toISOString(),
    plan: plan && {
      title: text(plan.title),
      done: Number(plan.done ?? 0),
      total: Number(plan.total ?? 0),
      steps: rows(plan.steps).map((s) => ({ label: String(s.label ?? ""), status: String(s.status ?? "") })),
    },
    pendingQuestion: isRow(data.pendingQuestion) ? cardOf(data.pendingQuestion) : null,
    lastReply: text(data.lastReply) ?? text(data.reply),
    playUrl: text(data.playUrl),
    playable: data.playable === true,
    consoleUrl: text(data.consoleUrl),
  };
}

const GAME_CARD_SHAPE = {
  gameId: z.string(),
  name: z.string().nullable(),
  status: z.string(),
  change: z.boolean(),
  at: z.string(),
  plan: z
    .object({
      title: z.string().nullable(),
      done: z.number(),
      total: z.number(),
      steps: z.array(z.object({ label: z.string(), status: z.string() })),
    })
    .nullable(),
  pendingQuestion: z
    .object({
      cardId: z.string(),
      pictures: z.boolean(),
      questions: z.array(
        z.object({
          id: z.string(),
          question: z.string(),
          kind: z.string().nullable(),
          options: z.array(
            z.object({
              id: z.string(),
              label: z.string(),
              description: z.string().nullable(),
              value: z.string().nullable(),
              imageUrl: z.string().nullable(),
              dimension: z.string().nullable(),
              recommended: z.boolean(),
              unavailable: z.boolean(),
            }),
          ),
        }),
      ),
    })
    .nullable(),
  lastReply: z.string().nullable(),
  playUrl: z.string().nullable(),
  playable: z.boolean(),
  consoleUrl: z.string().nullable(),
};

/** A tool whose answer the chat draws as the game card. */
const SHOWS_CARD = { ui: { resourceUri: GAME_CARD_URI } };

/** What the chat is told where a card follows the game. */
const CARD_FOLLOWS =
  "The user now has the game's card in front of them: it follows the build by itself, shows EvonX's question when there is " +
  "one, and the Play button when the game is ready. Say one short line and end your turn.";

/** What the chat does itself where no card follows the game. */
const NO_CARD_FOLLOWS =
  "Read the game's status with this gameId in about 30 seconds, and keep reading: EvonX either builds the game (a few minutes, " +
  "until status is 'complete') or first asks the user about its look (status 'needs_answer', often within the first minute). " +
  "Nothing is built while a question waits, so do not leave the user before you know which.";

/** The question in a status answer: what is asked and how many choices, never the options (the card carries those). */
function questionOutline(card: unknown): Row | null {
  if (!isRow(card)) return null;
  return {
    cardId: card.cardId,
    questions: rows(card.questions).map((q) => ({ id: q.id, question: q.question, options: rows(q.options).filter((o) => !o.unavailable).length })),
  };
}

/** What a status answer says while a question is open: whether the build waits for it, and that the question goes to the user. */
function waitingHint(card: Row, worksOn: boolean): string {
  const asked = rows(card.questions).map((q) => String(q.question)).join(" / ");
  return (
    (worksOn
      ? `Still building, and EvonX asks the user something meanwhile (${asked}). What the answer decides is not built until then. `
      : `EvonX is waiting for the user's answer before it goes on (${asked}). Nothing is built until it is answered. `) +
    "The user answers it in the game's card. If no card of this game is in front of them, show it with evonx_show_question " +
    "(this gameId): they choose, never you."
  );
}

/**
 * What the chat is told with the question shown: where the client drew the card the user answers there; where it did
 * not, the options are below as text, each with the id an answer names.
 */
function questionHint(card: Row): string {
  const blocks = rows(card.questions).map((q) => {
    const options = rows(q.options)
      .filter((o) => !o.unavailable)
      .map((o) => `  - ${o.label}${o.recommended ? " (recommended)" : ""} [option_id ${o.id}]`);
    // A line every option shares (what the pick costs) is said once, over them.
    const shared = new Set(rows(q.options).map((o) => text(o.description)));
    const line = shared.size === 1 ? [...shared][0] : null;
    return [`${q.question} [question_id ${q.id}]`, ...(line ? [line] : []), ...options].join("\n");
  });
  return [
    "The question is in front of the user as a card where this client draws cards: they pick there and EvonX goes on by itself. " +
      "Then say one short line and do not repeat the options.",
    "If the user sees no card, show them each question with its options yourself (name the recommended one; for a long list a " +
      `few others, the rest on request), then send their choice with evonx_answer_question: card_id "${card.cardId}" and, for each ` +
      "question, its question_id and the chosen option_id. If they say to go with the recommendations, pass each recommended option.",
    ...blocks,
  ].join("\n\n");
}

/** A template's kind without the bracketed note after it: "Bubble shooter (aim a bubble…)" is "Bubble shooter". */
const kind = (title: unknown): string => String(title ?? "").replace(/\s*\([^()]*\)\s*$/, "");

/** What a tool reads only: nothing changes, and it stays inside the signed-in workspace. */
const READS = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

export function createServer(client: EvonxClient | null): McpServer {
  const server = new McpServer(
    { name: "evonx", version: VERSION },
    {
      instructions:
        "EvonX makes complete, playable mobile and browser games from a description. Typical flow: " +
        "(1) evonx_create_game with the user's idea, as they said it; " +
        "(2) poll evonx_get_game_status every ~30 seconds until status is 'complete' (a first build takes a few minutes); " +
        "when status is 'needs_answer', EvonX asked the user something first (the game's view, look, world…) and builds nothing " +
        "until they answer: call evonx_show_question to put it in front of the user, send their choice with " +
        "evonx_answer_question, then keep polling. Where an answer says the game's card is in front of the user, the card does " +
        "all of (2) by itself and you do not; " +
        "(3) give the user playUrl (or consoleUrl to keep editing in EvonX). " +
        "Start from a template only when the user asks for one. " +
        "Use evonx_send_message to ask for changes to an existing game and evonx_publish_game for a permanent public link. " +
        "Every build uses the user's EvonX credits, so do not create games the user did not ask for.",
    },
  );

  /**
   * How the chat goes on after a game was started or changed. A client that keeps its connection said at the start whether
   * it draws cards; over HTTP every request stands alone, so there the answer covers both.
   */
  const goesOn = (): string => {
    const client = server.server.getClientCapabilities();
    if (!client) return `Where this client draws cards: ${CARD_FOLLOWS} Where it draws none (the user sees no card): ${NO_CARD_FOLLOWS}`;
    return getUiCapability(client) ? CARD_FOLLOWS : NO_CARD_FOLLOWS;
  };

  const run = async (fn: (c: EvonxClient) => Promise<ToolResult>): Promise<ToolResult> => {
    if (!client) return { content: [{ type: "text", text: KEY_HELP }], isError: true };
    try {
      return await fn(client);
    } catch (error) {
      return fail(error);
    }
  };

  registerAppTool(
    server,
    "evonx_create_game",
    {
      title: "Create a game",
      description:
        "Start a new playable game from the user's idea and show its live card, which follows the build. Returns a gameId at once; " +
        "the build runs on EvonX for a few minutes. EvonX may first ask the user how the game should look: the card shows the " +
        "question with its pictures, and the game's status says 'needs_answer'. Uses the account's EvonX credits.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .max(8000)
          .describe(
            "The user's idea in their own words and language, with everything they said about the game and nothing they did not. " +
              "EvonX designs the rest and asks the user, with pictures, about a view, look or world they left open; what is " +
              "written here counts as their choice, and they are not asked about it. E.g. 'A bubble shooter in a candy world with 30 levels'.",
          ),
        name: z.string().max(80).optional().describe("Optional project name. Derived from the prompt when left out."),
        template: z
          .string()
          .optional()
          .describe("Only when the user asks to start from a named template: its id or title. Otherwise leave it out."),
      },
      outputSchema: GAME_CARD_SHAPE,
      // Stays inside the signed-in workspace (openWorldHint false); spends credits, which cannot be taken back.
      annotations: { title: "Create a game", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      _meta: SHOWS_CARD,
    },
    async ({ prompt, name, template }) =>
      run(async (c) => {
        const data = await c.createGame({ prompt, name, template });
        const started = data.status === "building";
        return {
          ...ok(
            started
              ? `Game started (gameId ${data.gameId}). ${goesOn()}`
              : `The game was created but did not start building: ${data.reply ?? "see the console"}.`,
            without(data, "sessionId", "runId", "delivery", "next"),
          ),
          structuredContent: gameCard(data, String(data.gameId ?? "")),
        };
      }),
  );

  server.registerTool(
    "evonx_get_game_status",
    {
      title: "Get game status",
      description:
        "Where a game's build stands: status (starting | building | needs_answer | complete | not_started | stopped | paused | crashed), " +
        "the build checklist, the agent's last reply, the question EvonX is waiting on (pendingQuestion; with status building it asks while it builds on), " +
        "and the play / preview / published URLs once they exist.",
      inputSchema: { game_id: z.string().min(1).describe("The gameId returned by evonx_create_game or evonx_list_games.") },
      annotations: { title: "Get game status", ...READS },
    },
    async ({ game_id }) =>
      run(async (c) => {
        const data = await c.getGame(game_id);
        const status = String(data.status ?? "unknown");
        const hint =
          isRow(data.pendingQuestion) && (status === "needs_answer" || status === "building")
            ? waitingHint(data.pendingQuestion, status === "building")
            : status === "complete"
              ? `The game is ready. Play: ${data.playUrl ?? data.consoleUrl}`
              : status === "building" || status === "starting"
                ? "Still building. Its status can be read again in about 30 seconds."
                : status === "not_started"
                  ? `Nothing was built yet. EvonX answered: ${data.lastReply ?? "see the console"}. It can be answered with a message (evonx_send_message) or in the console: ${data.consoleUrl}.`
                  : `Status: ${status}. Open ${data.consoleUrl} to see what happened, or send a message to continue.`;
        return ok(hint, { ...without(data, "sessionId"), pendingQuestion: questionOutline(data.pendingQuestion) });
      }),
  );

  registerAppTool(
    server,
    "evonx_show_question",
    {
      title: "Show the game's card",
      description:
        "Put a game's live card in front of the user: the question EvonX is waiting on (the status's pendingQuestion) with every option " +
        "and its picture, the build's progress, or the Play button when it is ready. Where the client draws no cards, the " +
        "question's options come back as text. For a game whose card is not in the chat already. Changes nothing.",
      inputSchema: { game_id: z.string().min(1).describe("The gameId.") },
      outputSchema: GAME_CARD_SHAPE,
      annotations: { title: "Show the game's card", ...READS },
      _meta: SHOWS_CARD,
    },
    async ({ game_id }) =>
      run(async (c) => {
        const data = await c.getGame(game_id);
        const shown = gameCard(data, game_id);
        const question = shown.pendingQuestion as Row | null;
        return {
          content: [{ type: "text", text: question ? questionHint(question) : `No question is waiting for this game (status: ${shown.status}).` }],
          structuredContent: shown,
        };
      }),
  );

  // The card's own eyes: a client hides it from its model, which reads the game's status with the tool above.
  registerAppTool(
    server,
    "evonx_read_game_card",
    {
      title: "Read the game's card",
      description:
        "What a game's card on screen shows now: the open question with its options, the build's steps, the play link. " +
        "Read by the card itself every few seconds while a game is being made. Changes nothing.",
      inputSchema: { game_id: z.string().min(1).describe("The gameId.") },
      outputSchema: GAME_CARD_SHAPE,
      annotations: { title: "Read the game's card", ...READS },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ game_id }) =>
      run(async (c) => {
        const card = gameCard(await c.getGame(game_id), game_id);
        return { content: [{ type: "text", text: `Status: ${card.status}.` }], structuredContent: card };
      }),
  );

  for (const uri of CARD_ADDRESSES)
    registerAppResource(
      server,
      uri === GAME_CARD_URI ? "EvonX game card" : `EvonX game card (${uri})`,
      uri,
      { description: "A game as a live card: the question EvonX asks before it builds, each option with its picture, then the build's steps and the Play button." },
      async () => ({
        contents: [
          {
            uri,
            mimeType: RESOURCE_MIME_TYPE,
            text: gameCardHtml(),
            _meta: { ui: { csp: { resourceDomains: PICTURE_ORIGINS }, prefersBorder: false } },
          },
        ],
      }),
    );

  server.registerTool(
    "evonx_answer_question",
    {
      title: "Answer EvonX's question",
      description:
        "Answer the question EvonX is waiting on for a game (the status's pendingQuestion), with the " +
        "user's choice: one option per question, or the user's own words where no option fits. The choice is kept on the game " +
        "(its look and world) and EvonX goes on building. Ask the user first; pass skip only when they leave every question to EvonX. " +
        "Uses EvonX credits.",
      inputSchema: {
        game_id: z.string().min(1).describe("The gameId."),
        card_id: z.string().min(1).describe("The open question's cardId (pendingQuestion.cardId)."),
        answers: z
          .array(
            z.object({
              question_id: z.string().min(1).describe("The question's id."),
              option_id: z.string().optional().describe("The id of the option the user picked."),
              text: z.string().max(400).optional().describe("The user's own words, when no option fits. Leave out with option_id."),
            }),
          )
          .max(8)
          .optional()
          .describe("One entry per question the user answered."),
        skip: z.boolean().optional().describe("True when the user leaves every question to EvonX's own recommendation."),
      },
      annotations: { title: "Answer EvonX's question", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      // The card answers with this tool itself, by the ids it was given.
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    async ({ game_id, card_id, answers, skip }) =>
      run(async (c) => {
        let data: Row;
        try {
          data = await c.answerQuestion(game_id, card_id, {
            answers: (answers ?? []).map((a) => ({ questionId: a.question_id, optionId: a.option_id, text: a.text })),
            skip: skip ?? false,
          });
        } catch (error) {
          // The card on screen is an older one: EvonX has gone on, or asked something new since.
          if (error instanceof EvonxApiError && error.status === 409)
            return {
              content: [
                {
                  type: "text",
                  text: "That question is no longer open: EvonX has gone on, or asked a new one since. Read the game's status again (evonx_get_game_status) and show the question it names, if any.",
                },
              ],
              isError: true,
            };
          throw error;
        }
        return ok(
          data.runId
            ? "Answer sent. EvonX goes on with the game; its status shows the progress (or the next question) in about 30 seconds."
            : `Reply: ${data.reply ?? data.delivery}`,
          without(data, "sessionId", "runId", "delivery"),
        );
      }),
  );

  server.registerTool(
    "evonx_get_play_url",
    {
      title: "Get play URL",
      description:
        "The link to play a game: its published address when it has one, otherwise its live preview, plus the EvonX console link.",
      inputSchema: { game_id: z.string().min(1).describe("The gameId.") },
      annotations: { title: "Get play URL", ...READS },
    },
    async ({ game_id }) =>
      run(async (c) => {
        const data = await c.getPlayUrl(game_id);
        return ok(data.playUrl ? `Play it here: ${data.playUrl}` : String(data.note ?? "No play link yet."), data);
      }),
  );

  server.registerTool(
    "evonx_list_templates",
    {
      title: "List game templates",
      description:
        "The game kinds EvonX ships as tested templates (match-3, bubble shooter, runner, merge, tower defense, 3D games…), " +
        "each with the id a new game can start from.",
      inputSchema: {
        search: z.string().optional().describe("Optional filter, e.g. 'puzzle', 'shooter', 'racing'."),
      },
      annotations: { title: "List game templates", ...READS },
    },
    async ({ search }) =>
      run(async (c) => {
        const data = await c.listTemplates(search);
        const templates = rows(data.templates).map((t) => ({ id: t.id, title: kind(t.title), isDefault: t.isDefault }));
        return ok(`${data.count ?? 0} template(s).`, { count: data.count ?? templates.length, templates });
      }),
  );

  server.registerTool(
    "evonx_list_games",
    {
      title: "List my games",
      description: "The games in the EvonX workspace, newest activity first, with their console links.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional().describe("How many to return (default 20).") },
      annotations: { title: "List my games", ...READS },
    },
    async ({ limit }) =>
      run(async (c) => {
        const data = await c.listGames(limit ?? 20);
        const games = rows(data.games).map((g) => without(g, "createdAtUtc", "lastActivityAtUtc"));
        return ok(`${data.count ?? 0} game(s).`, { count: data.count ?? games.length, games });
      }),
  );

  registerAppTool(
    server,
    "evonx_send_message",
    {
      title: "Change a game",
      description:
        "Ask EvonX's agent for a change to an existing game (new levels, a mechanic, difficulty, the look…), as a message in the game's chat. " +
        "The change builds in the background and a live card in the chat follows it. Uses EvonX credits.",
      inputSchema: {
        game_id: z.string().min(1).describe("The gameId."),
        message: z.string().min(1).max(8000).describe("The change, in plain words."),
      },
      outputSchema: GAME_CARD_SHAPE,
      annotations: { title: "Change a game", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      _meta: SHOWS_CARD,
    },
    async ({ game_id, message }) =>
      run(async (c) => {
        const data = await c.sendMessage(game_id, message);
        const working = Boolean(data.runId);
        return {
          ...ok(
            working ? `Message sent. EvonX is working on it. ${goesOn()}` : `Reply: ${data.reply ?? data.delivery}`,
            without(data, "sessionId", "runId", "delivery"),
          ),
          // Nobody works on it (the credits are spent, say): the card shows EvonX's words, not a build.
          structuredContent: gameCard({ ...data, status: working ? "building" : "not_started" }, game_id, working),
        };
      }),
  );

  server.registerTool(
    "evonx_get_messages",
    {
      title: "Read the game's chat",
      description: "The recent messages of a game's chat: what was asked and what EvonX's agent answered.",
      inputSchema: {
        game_id: z.string().min(1).describe("The gameId."),
        limit: z.number().int().min(1).max(50).optional().describe("How many recent messages (default 10)."),
      },
      annotations: { title: "Read the game's chat", ...READS },
    },
    async ({ game_id, limit }) =>
      run(async (c) => {
        const data = await c.getMessages(game_id, limit ?? 10);
        const messages = rows(data.messages).map((m) => ({ role: m.role, content: m.content }));
        return ok("Recent messages.", { gameId: data.gameId, messages });
      }),
  );

  server.registerTool(
    "evonx_publish_game",
    {
      title: "Publish a game",
      description:
        "Publish a game to its permanent public address so anyone can play it. Subject to the account's plan (publishing is on paid plans).",
      inputSchema: { game_id: z.string().min(1).describe("The gameId.") },
      annotations: { title: "Publish a game", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    async ({ game_id }) =>
      run(async (c) => {
        const data = await c.publish(game_id);
        return ok(data.publishedUrl ? `Publishing to ${data.publishedUrl}` : `Publish status: ${data.status}`, data);
      }),
  );

  server.registerTool(
    "evonx_whoami",
    {
      title: "Account and credits",
      description: "The signed-in EvonX account: its e-mail, plan, credits left and what a new game costs.",
      inputSchema: {},
      annotations: { title: "Account and credits", ...READS },
    },
    async () =>
      run(async (c) => {
        const data = await c.me();
        const credits = data.credits && typeof data.credits === "object" ? without(data.credits as Row, "canBuyCredits") : data.credits;
        return ok("EvonX account.", { ...without(data, "userId", "organizationId"), credits });
      }),
  );

  return server;
}
