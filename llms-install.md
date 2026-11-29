# Installing the EvonX MCP server

There are two ways. If the client takes a server URL, prefer the hosted server: nothing is installed.

## Hosted server

Add a remote (Streamable HTTP) MCP server with the URL `https://mcp.evonx.ai/mcp`.

- If the client supports OAuth for remote servers, add the URL alone: the user signs in with their EvonX account.
- Otherwise send the header `Authorization: Bearer evx_...` with an EvonX API key (step 1 below).

## Local server (stdio)

1. The user needs an EvonX API key (starts with `evx_`). They create it at https://evonx.ai/settings?tab=api-keys.
   Ask the user for it; do not guess one.
2. Add this server to the MCP settings:

```json
{
  "mcpServers": {
    "evonx": {
      "command": "npx",
      "args": ["-y", "@evonx/mcp"],
      "env": { "EVONX_API_KEY": "evx_..." }
    }
  }
}
```

3. Requires Node.js 18 or newer. No build step: `npx` downloads the package from npm.
4. Check it works by calling `evonx_whoami` (shows the workspace and credits) or `evonx_list_templates`.

Every game build uses the user's EvonX credits, so only call `evonx_create_game` when the user asks for a game.
