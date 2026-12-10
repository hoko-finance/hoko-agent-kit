# hoko-agent-kit

Let AI assistants (Claude, Codex, Gemini, …) read your Hoko trading history —
Hoko Terminal or Hoko Paper Trading — with a **read-only** Hoko API Key, and
review it with you.

- `hoko` CLI and a TypeScript client for Hoko's read-only `/agent/v1` API
  (`src/client`, `src/cli`)
- Agent skill [`skills/hoko-trade-review`](skills/hoko-trade-review/SKILL.md):
  how to fetch the data and analyse it without the usual mistakes

Work in progress: an MCP server and install instructions for each client are
coming next.

## Quick start (from source)

Create a key in Hoko → 设置 (Settings) → Hoko API Key, then:

```bash
export HOKO_API_KEY=...            # never commit or paste it anywhere
# paper trading: export HOKO_API_URL=https://paper.hoko.finance/api
bun install && bun run build
node dist/cli/index.js history --from 30d --pretty
node dist/cli/index.js --help
```

Runs on Node.js 20+; Bun is only used for development.

## Development

```bash
bun install
bun run check      # typecheck + tests + Biome
bun run build      # emits dist/ (ESM, Node 20+)
```

## License

MIT
