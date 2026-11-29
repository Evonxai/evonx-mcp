/**
 * EvonX MCP server — make playable games from a prompt, from any MCP client.
 *
 *   EVONX_API_KEY=evx_… npx -y @evonx/mcp
 *
 * Docs: https://evonx.ai/docs/integrations/mcp-server
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { DEFAULT_API_URL, EvonxApiError, EvonxClient } from "./api.js";

export const VERSION = "0.1.0";

const KEY_HELP =
  "Set EVONX_API_KEY to an EvonX API key (evx_…). Create one at https://evonx.ai/settings?tab=api-keys — " +
  "it acts as your account and uses your normal EvonX credits.";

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

export function createServer(client: EvonxClient | null): McpServer {
  const server = new McpServer(
    { name: "evonx", version: VERSION },
    {
      instructions:
        "EvonX makes complete, playable browser games from a description. Typical flow: " +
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
        "for a few minutes. Follow it with evonx_get_game_status. Uses the account's EvonX credits.",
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
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ prompt, name, template }) =>
      run(async (c) => {
        const data = await c.createGame({ prompt, name, template });
        const started = data.status === "building";
        return ok(
          started
            ? `Game started (gameId ${data.gameId}). It builds for a few minutes: call evonx_get_game_status with this gameId until status is 'complete'.`
            : `The game was created but did not start building: ${data.reply ?? "see the console"}.`,
          data,
        );
      }),
  );

  server.registerTool(
    "evonx_get_game_status",
    {
      title: "Get game status",
      description:
        "Where a game's build stands: status (starting | building | complete | stopped | paused | crashed), the build checklist, " +
        "the agent's last reply, and the play / preview / published URLs once they exist.",
      inputSchema: { game_id: z.string().min(1).describe("The gameId returned by evonx_create_game or evonx_list_games.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ game_id }) =>
      run(async (c) => {
        const data = await c.getGame(game_id);
        const status = String(data.status ?? "unknown");
        const hint =
          status === "complete"
            ? `The game is ready. Play: ${data.playUrl ?? data.consoleUrl}`
            : status === "building" || status === "starting"
              ? "Still building — check again in about 30 seconds."
              : `Status: ${status}. Open ${data.consoleUrl} to see what happened, or send a message to continue.`;
        return ok(hint, data);
      }),
  );

  server.registerTool(
    "evonx_get_play_url",
    {
      title: "Get play URL",
      description:
        "The link to play a game: its published address when it has one, otherwise its live preview, plus the EvonX console link.",
      inputSchema: { game_id: z.string().min(1).describe("The gameId.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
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
        "each with example titles. Pass one as 'template' to evonx_create_game.",
      inputSchema: {
        search: z.string().optional().describe("Optional filter, e.g. 'puzzle', 'shooter', 'racing'."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ search }) =>
      run(async (c) => {
        const data = await c.listTemplates(search);
        return ok(`${data.count ?? 0} template(s).`, data);
      }),
  );

  server.registerTool(
    "evonx_list_games",
    {
      title: "List my games",
      description: "The games in the EvonX workspace, newest activity first, with their console links.",
      inputSchema: { limit: z.number().int().min(1).max(100).optional().describe("How many to return (default 20).") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ limit }) =>
      run(async (c) => {
        const data = await c.listGames(limit ?? 20);
        return ok(`${data.count ?? 0} game(s).`, data);
      }),
  );

  server.registerTool(
    "evonx_send_message",
    {
      title: "Change a game",
      description:
        "Ask EvonX's agent for a change to an existing game (new levels, a mechanic, art, difficulty…), as a message in the game's chat. " +
        "The change builds in the background; follow it with evonx_get_game_status. Uses EvonX credits.",
      inputSchema: {
        game_id: z.string().min(1).describe("The gameId."),
        message: z.string().min(1).max(8000).describe("The change, in plain words."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ game_id, message }) =>
      run(async (c) => {
        const data = await c.sendMessage(game_id, message);
        return ok(
          data.runId ? "Message sent — EvonX is working on it. Check evonx_get_game_status in a minute." : `Reply: ${data.reply ?? data.delivery}`,
          data,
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
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ game_id, limit }) => run(async (c) => ok("Recent messages.", await c.getMessages(game_id, limit ?? 10))),
  );

  server.registerTool(
    "evonx_publish_game",
    {
      title: "Publish a game",
      description:
        "Publish a game to its permanent public address so anyone can play it. Subject to the account's plan (publishing is on paid plans).",
      inputSchema: { game_id: z.string().min(1).describe("The gameId.") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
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
      description: "The EvonX account the API key belongs to: workspace, plan, credits left and what a new game costs.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => run(async (c) => ok("EvonX account.", await c.me())),
  );

  return server;
}

export async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`evonx-mcp ${VERSION} — EvonX MCP server (stdio)\n\n${KEY_HELP}\nOptional: EVONX_API_URL (default ${DEFAULT_API_URL}).\nDocs: https://evonx.ai/docs/integrations/mcp-server`);
    return;
  }

  const apiKey = process.env.EVONX_API_KEY?.trim();
  if (!apiKey) console.error(`[evonx-mcp] ${KEY_HELP}`);
  const client = apiKey ? new EvonxClient(apiKey, process.env.EVONX_API_URL?.trim() || DEFAULT_API_URL) : null;

  const server = createServer(client);
  await server.connect(new StdioServerTransport());
  console.error(`[evonx-mcp] ${VERSION} running on stdio`);
}
