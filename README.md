# EvonX Game Creator MCP Server

[![Evonxai/evonx-mcp MCP server](https://glama.ai/mcp/servers/Evonxai/evonx-mcp/badges/score.svg)](https://glama.ai/mcp/servers/Evonxai/evonx-mcp)

Build and publish real playable 2D and 3D browser games from Claude, Cursor, Claude Code, Windsurf, VS Code, Cline,
Gemini CLI or any [Model Context Protocol](https://modelcontextprotocol.io) client.

[EvonX](https://evonx.ai) is an AI game maker and AI game generator: describe a game ("a bubble shooter in a candy
world", "a 3D runner with power-ups", "a cozy merge game about a bakery") and its agent builds a real, tested HTML5
game (Phaser or Three.js) with art, levels and a menu. Connect this server once and the AI you already use can start
a game, follow the build, get a link to play it, ask for changes and publish it to a public URL: match-3, bubble
shooter, runner, merge, tower defense, idle, racing, puzzle and 3D games.

- **Docs:** https://evonx.ai/docs/integrations/mcp-server
- **npm:** [`@evonx/mcp`](https://www.npmjs.com/package/@evonx/mcp)

## Tools

| Tool | What it does |
| --- | --- |
| `evonx_create_game` | Start a new game from a text prompt (optionally from a template). Returns a `gameId`. |
| `evonx_get_game_status` | Build state (`building`, `complete`…), the build checklist, the agent's last reply and the play URLs. |
| `evonx_get_play_url` | The link to play: the published address if there is one, else the live preview. |
| `evonx_list_templates` | The game kinds EvonX ships as tested templates (match-3, bubble shooter, runner, merge, tower defense, 3D…). |
| `evonx_list_games` | Your games, newest first. |
| `evonx_send_message` | Ask for a change to a game ("add 20 levels", "make it night time"). |
| `evonx_get_messages` | Read a game's chat: what was asked and what the agent answered. |
| `evonx_publish_game` | Publish a game to its permanent public address. |
| `evonx_whoami` | Your workspace, plan and credits left. |

## Setup

1. Sign up at [evonx.ai](https://evonx.ai) and create an API key in
   **Settings → API keys** ([direct link](https://evonx.ai/settings?tab=api-keys)). Keys start with `evx_`.
2. Add the server to your client with the key in `EVONX_API_KEY`.

Builds use your normal EvonX credits and plan limits, exactly as if you typed the prompt in the EvonX console. The
games appear in your EvonX workspace, where you can keep editing them.

### Claude Desktop

`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "evonx": {
      "command": "npx",
      "args": ["-y", "@evonx/mcp"],
      "env": { "EVONX_API_KEY": "evx_your_key" }
    }
  }
}
```

### Claude Code

```bash
claude mcp add evonx --env EVONX_API_KEY=evx_your_key -- npx -y @evonx/mcp
```

### Cursor

`~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "evonx": {
      "command": "npx",
      "args": ["-y", "@evonx/mcp"],
      "env": { "EVONX_API_KEY": "evx_your_key" }
    }
  }
}
```

### VS Code

```json
{
  "servers": {
    "evonx": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@evonx/mcp"],
      "env": { "EVONX_API_KEY": "evx_your_key" }
    }
  }
}
```

### Windsurf, Cline, Zed and others

Any client that runs stdio servers works with the same command: `npx -y @evonx/mcp` and the
`EVONX_API_KEY` environment variable.

## Example

> **You:** Make me a match-3 game about a pirate ship and give me a link when it's ready.
>
> **Assistant:** *(calls `evonx_create_game`, then `evonx_get_game_status` until it is complete)*
> Your game "Pirate Match" is ready — play it here: https://….preview.evonx.ai/ . Want more levels or a boss fight?

## Configuration

| Variable | Required | Default | |
| --- | --- | --- | --- |
| `EVONX_API_KEY` | yes | | Your EvonX API key (`evx_…`). |
| `EVONX_API_URL` | no | `https://api.evonx.ai` | The API base, for staging or self-hosted setups. |

## The REST API

The server is a thin wrapper over the EvonX public API, which you can call directly:

```bash
curl -X POST https://api.evonx.ai/api/v1/public/games \
  -H "Authorization: Bearer $EVONX_API_KEY" -H "Content-Type: application/json" \
  -d '{"prompt":"A tower defense game in a snowy forest"}'
```

Endpoints: `GET /me`, `GET /templates`, `GET /games`, `POST /games`, `GET /games/{id}`, `GET /games/{id}/play-url`,
`GET|POST /games/{id}/messages`, `POST /games/{id}/publish` — all under `https://api.evonx.ai/api/v1/public`, 60
requests a minute per key. See the [docs](https://evonx.ai/docs/integrations/mcp-server).

## Development

```bash
npm install
npm run build
npm test
EVONX_API_KEY=evx_… npx @modelcontextprotocol/inspector node dist/cli.js
```

## License

MIT © EvonX
