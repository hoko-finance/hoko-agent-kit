# Hoko Agent Kit

The `hoko` MCP server gives read-only access to the user's Hoko trading
records (crypto perpetuals and options on OKX, Bitget, Deribit, …) through a
Hoko API Key. For a trade review, use the `hoko-trade-review` skill: it says
how to fetch the data and which numbers are easy to get wrong.

- Start with `get_me`: live or paper deployment, the key's scopes, the bound
  accounts.
- Lists return one page; pass `nextCursor` back as `cursor` to continue.
  Narrow with `from` / `to` / `symbol` rather than paging through everything.
- Unknown funding is unknown, not zero. Fill statistics must say which
  `attribution` (`hoko` or `all`) they used. Exclude `simulated` rows from
  performance figures unless asked.
- Trade notes and playbooks are the user's private writing: read them only
  when the user asks.
- Errors come back as `{"error": {code, message, hint}}`; relay the hint (it
  says where to create a new key or which permission to tick).
- Never ask the user to paste the key into the chat. It is set in the
  extension settings: `gemini extensions config hoko-agent-kit`.
