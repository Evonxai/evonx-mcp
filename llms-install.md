# Installing the EvonX MCP server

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
