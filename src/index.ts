/**
 * EvonX MCP server: make playable games from a prompt, from any MCP client.
 *
 *   EVONX_API_KEY=evx_… npx -y @evonx/mcp        stdio, for a client that runs a local command
 *   evonx-mcp --http                              Streamable HTTP, for a hosted endpoint
 *
 * Docs: https://evonx.ai/docs/integrations/mcp-server
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_API_URL, EvonxClient } from "./api.js";
import { DEFAULT_HTTP_PORT, startHttpServer } from "./http.js";
import { createServer, KEY_HELP, VERSION } from "./server.js";

export { createServer, VERSION } from "./server.js";
export { startHttpServer } from "./http.js";

const HELP = `evonx-mcp ${VERSION}: the EvonX MCP server

Usage:
  evonx-mcp                 stdio (the default). ${KEY_HELP}
  evonx-mcp --http          Streamable HTTP at POST /mcp. Every request carries its own credential
                            ('Authorization: Bearer evx_…'); EVONX_API_KEY is not read.

Environment:
  EVONX_API_URL             API base (default ${DEFAULT_API_URL})
  PORT, HOST                --http: where to listen (default 127.0.0.1:${DEFAULT_HTTP_PORT}); also --port, --host
  EVONX_MCP_PUBLIC_URL      --http: how clients reach the server, e.g. https://mcp.example.com
  EVONX_OAUTH_ISSUER        --http: the EvonX authorization server, to advertise sign-in beside API keys
  EVONX_MCP_ALLOWED_HOSTS   --http: host names to answer to, comma separated (default any)
  EVONX_MCP_TRUST_PROXY     --http: 1 behind your own proxy, to read the caller's address from its headers

Docs: https://evonx.ai/docs/integrations/mcp-server`;

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

export async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return;
  }

  const apiUrl = process.env.EVONX_API_URL?.trim() || DEFAULT_API_URL;

  if (args.includes("--http") || process.env.EVONX_MCP_TRANSPORT?.trim().toLowerCase() === "http") {
    const port = Number(option(args, "--port") ?? process.env.PORT ?? DEFAULT_HTTP_PORT);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("The port is not a number between 0 and 65535.");
    const running = await startHttpServer({
      port,
      host: option(args, "--host") ?? process.env.HOST?.trim() ?? "127.0.0.1",
      apiUrl,
      publicUrl: process.env.EVONX_MCP_PUBLIC_URL?.trim() || undefined,
      oauthIssuer: process.env.EVONX_OAUTH_ISSUER?.trim() || undefined,
      trustProxy: process.env.EVONX_MCP_TRUST_PROXY?.trim() === "1",
      allowedHosts: (process.env.EVONX_MCP_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
    });
    console.error(`[evonx-mcp] ${VERSION} listening on ${running.url}/mcp (API ${apiUrl})`);
    const stop = () => void running.close().then(() => process.exit(0));
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    return;
  }

  const apiKey = process.env.EVONX_API_KEY?.trim();
  if (!apiKey) console.error(`[evonx-mcp] ${KEY_HELP}`);
  const client = apiKey ? new EvonxClient(apiKey, apiUrl) : null;

  const server = createServer(client);
  await server.connect(new StdioServerTransport());
  console.error(`[evonx-mcp] ${VERSION} running on stdio`);
}
