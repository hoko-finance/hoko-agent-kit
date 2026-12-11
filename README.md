# hoko-agent-kit

Let AI assistants (Claude, Codex, Gemini, Cursor, …) read your Hoko trading
history — Hoko Terminal or Hoko Paper Trading — with a **read-only** Hoko API
Key, and review it with you: win rate, payoff ratio, PnL by symbol / side /
time of day / holding time, fees and funding, losing streaks.

What's in the box:

- **`hoko-mcp`** — a local (stdio) [MCP](https://modelcontextprotocol.io)
  server with read-only tools for every Hoko agent API endpoint.
- **[`hoko-trade-review`](skills/hoko-trade-review/SKILL.md)** — an
  [Agent Skill](https://agentskills.io) that tells the assistant how to fetch
  the data and how to avoid the usual mistakes (unknown funding is not zero,
  attribution changes denominators, …).
- **`hoko`** — a CLI (one JSON document per command) and a TypeScript client
  for the same API.
- Packaging for Claude Code (plugin + marketplace), Gemini CLI (extension),
  and config snippets for Codex, Claude Desktop, Cursor and other MCP
  clients.

Everything is read-only: the key cannot place, change or cancel orders, and
nothing here can either.

> **Status:** the npm package `hoko-agent-kit` is not published yet. Until it
> is, use a local build — see [Before the npm release](#before-the-npm-release).

[中文说明](#中文说明)

## 1. Create a Hoko API Key

1. In Hoko, open **设置 (Settings) → Hoko API Key** and create a key.
2. Scopes: `read` is always on. Tick **trade notes** (`read:notes`) only if
   you want the assistant to be able to read your trade notes and
   playbooks — it can only be chosen when the key is created.
3. Copy the key (it starts with `hk_` and is shown **once**). Keep it out of
   chats, screenshots and git.

Keys belong to one deployment:

| Deployment | `HOKO_API_URL` |
| --- | --- |
| Live (Hoko Terminal) | `https://app.hoko.finance/api` (default) |
| Paper trading | `https://paper.hoko.finance/api` |

A key created on the paper-trading site only works with the paper URL, and
vice versa.

Every client below reads two environment variables: `HOKO_API_KEY` (the key)
and `HOKO_API_URL` (optional, the table above).

## 2. Install

All clients run the same server. After the npm release the command is:

```text
npx -y -p hoko-agent-kit@0.1.0 hoko-mcp
```

(Node.js 20+. `-p` is needed because the package has two commands, `hoko` and
`hoko-mcp`.) Pin the version and update it when you want a newer one.

### Remote server (nothing to install)

> **Status:** the remote server ships with the next Hoko release; until it is
> deployed this URL doesn't answer. The client steps below follow each
> client's documentation and have not all been tried yet.

Hoko also runs the same read-only tools as a remote MCP server (Streamable
HTTP). This is the only way in for clients that can't run local programs —
claude.ai on the web and mobile, ChatGPT — and it works in the others too.

MCP server URL: **`https://mcp.hoko.finance/mcp`** (Hoko Terminal, live).

Paper trading has no remote server for now: use the local server (below)
with a key from the paper-trading site and
`HOKO_API_URL=https://paper.hoko.finance/api`.

Two ways to sign in:

- **Sign in with Hoko (OAuth)** — recommended. The client opens a Hoko page
  where you log in and approve the connection. The page shows which app is
  asking and where the approval is sent; reading trade notes and playbooks
  is a separate, unticked option. Approved apps are listed under
  **设置 (Settings) → 已授权的应用 (Connected apps)** and can be
  disconnected there. A connection stays until you disconnect it or it goes
  unused for 30 days.
- **A Hoko API Key** as `Authorization: Bearer hk_…`, for clients that take
  custom headers. Don't do this in a shared workspace: everyone using that
  connector reads *your* records.

Per client:

- **claude.ai (web, desktop, mobile):** add a custom connector with the URL
  above and sign in with Hoko when asked. On Team / Enterprise plans an owner
  adds it for the organisation; each member then signs in with their own
  Hoko account.
- **ChatGPT:** add the URL as a custom connector / app (developer mode). It
  supports OAuth only, so sign in with Hoko. Which ChatGPT plans can add
  custom connectors is decided by OpenAI and has changed over time.
- **Claude Code:**

  ```bash
  claude mcp add --transport http hoko https://mcp.hoko.finance/mcp
  ```

  then run `/mcp` in Claude Code to sign in. Or with a key instead of
  OAuth (Claude Code does **not** fall back to OAuth when a header it was
  given is refused, so remove the header if the key is revoked):

  ```bash
  claude mcp add --transport http hoko https://mcp.hoko.finance/mcp --header "Authorization: Bearer $HOKO_API_KEY"
  ```

- **Codex CLI** (`~/.codex/config.toml`):

  ```toml
  [mcp_servers.hoko]
  url = "https://mcp.hoko.finance/mcp"
  # with a key; leave this out and run `codex mcp login hoko` for OAuth
  bearer_token_env_var = "HOKO_API_KEY"
  ```

- **Cursor** (`~/.cursor/mcp.json`) — leave `headers` out to sign in with
  OAuth instead:

  ```json
  {
    "mcpServers": {
      "hoko": {
        "url": "https://mcp.hoko.finance/mcp",
        "headers": { "Authorization": "Bearer ${env:HOKO_API_KEY}" }
      }
    }
  }
  ```

- **Gemini CLI** (`~/.gemini/settings.json`) — same, `headers` optional:

  ```json
  {
    "mcpServers": {
      "hoko": {
        "httpUrl": "https://mcp.hoko.finance/mcp",
        "headers": { "Authorization": "Bearer $HOKO_API_KEY" }
      }
    }
  }
  ```

The remote server has the same tools and returns the same data as the local
one. What it doesn't bring is the `hoko-trade-review` skill — install the
plugin / extension (below) or copy the skill folder if you want it.

### Claude Code (plugin: MCP server + skill)

Set the key in the environment Claude Code starts from (e.g. your shell
profile), then add this repository as a plugin marketplace and install:

```bash
export HOKO_API_KEY=hk_...                            # never commit it
# export HOKO_API_URL=https://paper.hoko.finance/api  # paper trading only
```

```text
/plugin marketplace add hoko-finance/hoko-agent-kit
/plugin install hoko@hoko-terminal
```

Claude Code 2.1.275+ can do both in one step:
`/plugin install hoko --marketplace hoko-finance/hoko-agent-kit`.

The plugin bundles the `hoko-trade-review` skill and the `hoko` MCP server;
the server receives `HOKO_API_KEY` / `HOKO_API_URL` from your environment.
Then ask, for example: *"Review my Hoko trades from the last 30 days."*

### Codex CLI

Add to `~/.codex/config.toml` (`env_vars` forwards the variables from your
shell):

```toml
[mcp_servers.hoko]
command = "npx"
args = ["-y", "-p", "hoko-agent-kit@0.1.0", "hoko-mcp"]
env_vars = ["HOKO_API_KEY", "HOKO_API_URL"]
```

Install the skill by copying its folder into Codex's personal skills folder:

```bash
git clone https://github.com/hoko-finance/hoko-agent-kit.git
mkdir -p ~/.agents/skills
cp -R hoko-agent-kit/skills/hoko-trade-review ~/.agents/skills/
```

(or ask Codex's built-in `$skill-installer` to install
`skills/hoko-trade-review` from this repository). Restart Codex afterwards.

### Gemini CLI (extension: MCP server + skill + context)

```bash
gemini extensions install https://github.com/hoko-finance/hoko-agent-kit
```

The install asks for the **Hoko API Key** (stored in your system keychain)
and the **Hoko API URL** (leave empty for live). Change them later with
`gemini extensions config hoko-agent-kit`. Extensions don't see your shell
environment, so set the key there rather than exporting it.

Antigravity CLI users can convert the installed extension with
`agy plugin import gemini` (untested).

### Claude Desktop

Settings → Developer → Edit Config (`claude_desktop_config.json`), then
restart Claude Desktop:

```json
{
  "mcpServers": {
    "hoko": {
      "command": "npx",
      "args": ["-y", "-p", "hoko-agent-kit@0.1.0", "hoko-mcp"],
      "env": {
        "HOKO_API_KEY": "hk_...",
        "HOKO_API_URL": "https://app.hoko.finance/api"
      }
    }
  }
}
```

The key is stored in that file in plain text; keep the file private. This
adds the tools only (their descriptions carry the main data caveats); the
[`hoko-trade-review`](skills/hoko-trade-review/SKILL.md) skill is a separate
folder you can add wherever your Claude app supports skills.

### Cursor

`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project — then
don't commit a key):

```json
{
  "mcpServers": {
    "hoko": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "-p", "hoko-agent-kit@0.1.0", "hoko-mcp"],
      "env": {
        "HOKO_API_KEY": "${env:HOKO_API_KEY}",
        "HOKO_API_URL": "${env:HOKO_API_URL}"
      }
    }
  }
}
```

`${env:…}` reads the variables from the environment Cursor was started in.

### Other MCP clients

Any client that runs stdio servers: command `npx`, arguments
`-y -p hoko-agent-kit@0.1.0 hoko-mcp`, environment `HOKO_API_KEY` (and
`HOKO_API_URL` for paper trading).

### Before the npm release

Build a local clone and point the client at the built server:

```bash
git clone https://github.com/hoko-finance/hoko-agent-kit.git
cd hoko-agent-kit
bun install && bun run build      # or: npm install && npm run build
```

- **Claude Code:** `claude --plugin-dir /path/to/hoko-agent-kit` (this
  session only), or `/plugin marketplace add /path/to/hoko-agent-kit` then
  `/plugin install hoko@hoko-terminal` — a marketplace added from a local
  path loads the plugin in place, so it uses your build.
- **Gemini CLI:** `gemini extensions install /path/to/hoko-agent-kit`.
- **Everything else:** replace the `npx …` command with
  `node /path/to/hoko-agent-kit/dist/mcp/index.js` (absolute path).

The plugin and the extension start the server through
`scripts/mcp-launch.mjs`: it runs the local `dist/` when there is one and
otherwise `npx -y -p hoko-agent-kit@<this version> hoko-mcp`, so an install
from GitHub works once the package is on npm.

## 3. Tools

All tools are read-only (`readOnlyHint: true`). List tools return **one
page**: pass a response's `nextCursor` back as `cursor` for the next one (no
`nextCursor` = last page); the assistant decides whether to continue. Times
(`from` inclusive, `to` exclusive) accept `30d` / `12h` / `2w` (ago),
`2026-11-01`, `2026-11-01T08:00:00+08:00` or epoch ms. Every record carries
`exchange`, `marketType`, `symbol` (Hoko format), `rawSymbol` (the
exchange's own id), `accountId` and `accountName`.

| Tool | Parameters | Returns |
| --- | --- | --- |
| `get_me` | — | Key name / prefix / scopes / expiry, `live` or `paper`, bound accounts |
| `get_account_summary` | `exchange` | Open positions with risk metrics, portfolio totals |
| `list_closed_positions` | `from` `to` `symbol` `marketType` `exchange` `limit` `cursor` | Closed positions (the review rows) + `stats` on page 1 |
| `list_open_orders` | `symbol` `marketType` `exchange` `limit` `cursor` | Resting orders |
| `list_order_history` | `from` `to` `symbol` `marketType` `exchange` `includeConditionals` `limit` `cursor` | Terminal orders (+ terminated conditional orders) |
| `list_fills` | **`attribution`** (`hoko` \| `all`) `from` `to` `symbol` `marketType` `exchange` `limit` `cursor` | Executions |
| `list_option_settlements` | `from` `to` `exchange` `limit` `cursor` | Option expiry delivery / exercise |
| `list_funding_payments` | `from` `to` `symbol` `exchange` `limit` `cursor` | Perp funding ledger |
| `list_trade_notes` | `from` `to` `symbol` `marketType` `exchange` `limit` `cursor` | Trade notes (needs `read:notes`) |
| `list_trade_playbooks` | — | Trade playbook titles (needs `read:notes`) |
| `get_trade_playbook` | `id` | One playbook in full (needs `read:notes`) |
| `list_data_sources` | `exchange` | Exchanges' public market-data endpoints (no key needed) |
| `resolve_instrument` | `exchange` `symbol` | Native instrument id + ready public URLs (no key needed) |

Errors come back as a tool error with
`{"error": {"code", "message", "hint"}}` — e.g. `invalid_api_key`,
`api_key_expired`, `api_key_revoked`, `insufficient_scope`, `rate_limited`
(60 requests / minute per key; retried automatically up to 3 times).

## 4. CLI

```bash
export HOKO_API_KEY=hk_...
npx -y -p hoko-agent-kit@0.1.0 hoko --help      # or: node dist/cli/index.js
hoko me
hoko history --from 30d --pretty
hoko fills --attribution hoko --from 2026-11-01
hoko sources okx
hoko resolve --exchange okx --symbol BTC-USDT-PERP
```

Commands: `me`, `positions`, `history`, `orders [--history]`, `fills`,
`settlements`, `funding`, `notes`, `playbooks [<id>]`, `sources`, `resolve`.
Unlike the MCP tools, list commands follow `nextCursor` themselves, up to
`--max-pages` (default 10); a cut-off result says `"truncated": true`.

## 5. Privacy

- **What you fetch goes to your AI provider.** The server runs on your
  machine and talks only to the Hoko API, but every tool result becomes part
  of the conversation with the model you use (Anthropic, OpenAI, Google, …),
  under that provider's terms.
- **The key is read-only.** It can read trading records; it cannot trade,
  move funds or change settings. The server never prints it, and masks
  anything that looks like a key in its output.
- **Notes and playbooks need an extra permission** (`read:notes`, off by
  default). The tools tell the assistant to read them only when you ask.
- **Revoke any time** in Hoko → 设置 (Settings) → Hoko API Key, where each
  key shows when it was last used. A revoked key stops working immediately.
  Connections made with "Sign in with Hoko" (remote server) are listed and
  disconnected under 设置 → 已授权的应用 (Connected apps) the same way.
- Market data that Hoko doesn't store is fetched by the assistant directly
  from the exchange's public API — the Hoko key is never sent there.

## Development

```bash
bun install
bun run check      # typecheck + tests + Biome
bun run build      # emits dist/ (ESM, Node 20+)
```

`src/client` is the shared client, `src/cli` the CLI, `src/mcp` the MCP
server; `.claude-plugin/` and `gemini-extension.json` (+ `GEMINI.md`) are the
client manifests; `scripts/mcp-launch.mjs` starts the server for them.

## License

MIT

---

## 中文说明

**hoko-agent-kit** 让 AI 助手（Claude、Codex、Gemini、Cursor 等）用一把**只读**的
Hoko API Key 读取你在 Hoko（实盘 Hoko Terminal 或模拟交易 Hoko Paper
Trading）的交易记录，并和你一起复盘：胜率、盈亏比、按品种 / 方向 / 时段 /
持仓时长的盈亏、手续费与资金费占比、最长连亏等。

包含：本地 stdio MCP 服务器 `hoko-mcp`（只读工具）、复盘 Skill
`hoko-trade-review`、命令行 `hoko` 与 TypeScript 客户端，以及 Claude Code
插件 / Gemini CLI 扩展和各客户端的配置示例。

> **状态：** npm 包 `hoko-agent-kit` 尚未发布，发布前请按
> [Before the npm release](#before-the-npm-release) 用本地构建。

### 创建 Key

在 Hoko **设置 → Hoko API Key** 新建。`read` 权限固定开启；只有希望助手读取
交易笔记和交易手册时才勾选「交易笔记」（`read:notes`，只能在创建时选择）。
Key 以 `hk_` 开头，**只显示一次**，不要贴进聊天、截图或代码仓库。

Key 只在签发它的部署上有效：实盘 `https://app.hoko.finance/api`（默认），模拟
交易 `https://paper.hoko.finance/api`，通过 `HOKO_API_URL` 指定。

### 安装

- **Claude Code**：在启动 Claude Code 的环境里设置 `HOKO_API_KEY`（模拟交易
  再加 `HOKO_API_URL`），然后
  `/plugin marketplace add hoko-finance/hoko-agent-kit`、
  `/plugin install hoko@hoko-terminal`。插件同时带上 MCP 服务器与复盘 Skill。
- **Codex CLI**：在 `~/.codex/config.toml` 加上文 `[mcp_servers.hoko]` 一段
  （`env_vars` 转发环境变量）；Skill 复制到 `~/.agents/skills/hoko-trade-review`。
- **Gemini CLI**：`gemini extensions install https://github.com/hoko-finance/hoko-agent-kit`，
  安装时按提示填 Key（存系统钥匙串）与 URL；之后用
  `gemini extensions config hoko-agent-kit` 修改。
- **Claude Desktop / Cursor / 其他 MCP 客户端**：命令
  `npx -y -p hoko-agent-kit@0.1.0 hoko-mcp`，环境变量 `HOKO_API_KEY`
  （与可选的 `HOKO_API_URL`），JSON 示例见上文。
- **远程服务器（免安装）**：随下一次 Hoko 发版上线（上线前地址无响应）。
  地址 `https://mcp.hoko.finance/mcp`（实盘 Hoko Terminal）。模拟交易暂不提供远程服务器，
  请用本地服务器 + 模拟交易站点的 Key（`HOKO_API_URL=https://paper.hoko.finance/api`）。
  claude.ai（网页 / 桌面 / 手机）、ChatGPT 只能用这种方式：添加自定义连接器，按提示
  「用 Hoko 登录」（OAuth），在 Hoko 的授权页确认即可；授权页会写明是哪个应用、授权
  发往哪里，读取交易笔记是单独的选项、默认不勾。已授权的应用在 **设置 → 已授权的
  应用** 里查看和断开；连接一直有效，直到你断开或 30 天未使用。Claude Code / Codex /
  Cursor / Gemini 也可以连远程地址，既可 OAuth，也可在请求头里带
  `Authorization: Bearer hk_…`（共享工作区里别这么做：所有人读到的都是你的记录）。
  命令与配置见上文 [Remote server](#remote-server-nothing-to-install)。远程服务器的
  工具和返回与本地版相同，但不带复盘 Skill。
- **npm 发布前**：克隆本仓库后 `bun install && bun run build`，Claude Code 用
  `claude --plugin-dir <路径>`，Gemini 用 `gemini extensions install <路径>`，
  其他客户端把命令换成 `node <绝对路径>/dist/mcp/index.js`。

### 工具

全部只读。列表类工具一次只返回**一页**，把返回的 `nextCursor` 作为 `cursor`
传回即可取下一页（没有 `nextCursor` 即最后一页），由助手决定是否继续。工具
清单与参数见上文 [Tools](#3-tools) 表格；`list_fills` 必须指定 `attribution`
（`hoko` = 只算经 Hoko 下的单，`all` = 含交易所 App 等其他客户端），它决定所有
成交统计的分母。资金费「未知」不等于 0。

### 隐私

- 助手取到的数据会作为对话内容发送给你所使用的 AI 服务商，适用其条款。
- Key 只读：能读交易记录，不能下单、划转或改设置；服务器不会输出 Key，并会
  遮盖输出中任何像 Key 的字符串。
- 交易笔记与交易手册需要额外的 `read:notes` 权限（默认关闭），工具说明要求助手
  只在你要求时读取。
- 随时可在 Hoko **设置 → Hoko API Key** 吊销，列表里能看到每把 Key 的最近使用
  时间；吊销立即生效。用「用 Hoko 登录」授权的远程连接在 **设置 → 已授权的应用**
  里同样可以随时断开。
- Hoko 不存的行情数据由助手直接请求交易所公开接口，Hoko Key 不会发给交易所。
