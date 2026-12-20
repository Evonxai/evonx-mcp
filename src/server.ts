/**
 * The EvonX MCP server itself: the nine tools, defined once. The transport is the caller's choice:
 * stdio (index.ts, one user, the key in EVONX_API_KEY) or Streamable HTTP (http.ts, a client per request).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { EvonxApiError, EvonxClient } from "./api.js";

export const VERSION = "0.2.1";

export const KEY_HELP =
  "Set EVONX_API_KEY to an EvonX API key (evx_…). Create one at https://evonx.ai/settings?tab=api-keys. " +
  "It acts as your account and uses your normal EvonX credits.";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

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
        "(1) optionally evonx_list_templates to find a matching game kind; " +
        "(2) evonx_create_game with the user's idea; " +
        "(3) poll evonx_get_game_status every ~30 seconds until status is 'complete' (a first build takes a few minutes); " +
        "(4) give the user playUrl (or consoleUrl to keep editing in EvonX). " +
        "Use evonx_send_message to ask for changes to an existing game and evonx_publish_game for a permanent public link. " +
        "Every build uses the user's EvonX credits, so do not create games the user did not ask for.",
    },
  );

  const run = async (fn: (c: EvonxClient) => Promise<ToolResult>): Promise<ToolResult> => {
    if (!client) return { content: [{ type: "text", text: KEY_HELP }], isError: true };
    try {
      return await fn(client);
    } catch (error) {
      return fail(error);
    }
  };

  server.registerTool(
    "evonx_create_game",
    {
      title: "Create a game",
      description:
        "Start building a new playable game from a text prompt. Returns a gameId at once; the build runs on EvonX " +
        "for a few minutes. Uses the account's EvonX credits.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .max(8000)
          .describe("What the game is, in plain words (any language): genre, theme, rules, look. E.g. 'A bubble shooter in a candy world with 30 levels'."),
        name: z.string().max(80).optional().describe("Optional project name. Derived from the prompt when left out."),
        template: z
          .string()
          .optional()
          .describe("Optional template id or title from evonx_list_templates to start from a specific game kind."),
      },
      // Stays inside the signed-in workspace (openWorldHint false); spends credits, which cannot be taken back.
      annotations: { title: "Create a game", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ prompt, name, template }) =>
      run(async (c) => {
        const data = await c.createGame({ prompt, name, template });
        const started = data.status === "building";
        return ok(
          started
            ? `Game started (gameId ${data.gameId}). It builds for a few minutes: call evonx_get_game_status with this gameId until status is 'complete'.`
            : `The game was created but did not start building: ${data.reply ?? "see the console"}.`,
          without(data, "sessionId", "runId", "delivery", "next"),
        );
      }),
  );

  server.registerTool(
    "evonx_get_game_status",
    {
      title: "Get game status",
      description:
        "Where a game's build stands: status (starting | building | complete | not_started | stopped | paused | crashed), the build checklist, " +
        "the agent's last reply, and the play / preview / published URLs once they exist.",
      inputSchema: { game_id: z.string().min(1).describe("The gameId returned by evonx_create_game or evonx_list_games.") },
      annotations: { title: "Get game status", ...READS },
    },
    async ({ game_id }) =>
      run(async (c) => {
        const data = await c.getGame(game_id);
        const status = String(data.status ?? "unknown");
        const hint =
          status === "complete"
            ? `The game is ready. Play: ${data.playUrl ?? data.consoleUrl}`
            : status === "building" || status === "starting"
              ? "Still building. Its status can be read again in about 30 seconds."
              : status === "not_started"
                ? `Nothing was built yet. EvonX answered: ${data.lastReply ?? "see the console"}. It can be answered with a message (evonx_send_message) or in the console: ${data.consoleUrl}.`
                : `Status: ${status}. Open ${data.consoleUrl} to see what happened, or send a message to continue.`;
        return ok(hint, without(data, "sessionId"));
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

  server.registerTool(
    "evonx_send_message",
    {
      title: "Change a game",
      description:
        "Ask EvonX's agent for a change to an existing game (new levels, a mechanic, difficulty, the look…), as a message in the game's chat. " +
        "The change builds in the background. Uses EvonX credits.",
      inputSchema: {
        game_id: z.string().min(1).describe("The gameId."),
        message: z.string().min(1).max(8000).describe("The change, in plain words."),
      },
      annotations: { title: "Change a game", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ game_id, message }) =>
      run(async (c) => {
        const data = await c.sendMessage(game_id, message);
        return ok(
          data.runId ? "Message sent. EvonX is working on it; the game status shows its progress in a minute." : `Reply: ${data.reply ?? data.delivery}`,
          without(data, "sessionId", "runId", "delivery"),
        );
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
