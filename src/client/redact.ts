/**
 * Last line of defence against printing a key. The client never puts the key
 * into messages on purpose; this catches what it does not control — text of
 * a thrown network error, a proxy that reflects headers — before it reaches
 * stdout, stderr or an MCP response.
 */

// `hk_` + 32 random bytes in base64url (43 chars); match generously so a
// truncated or slightly different future format is still caught — but not
// so short that it eats the key *prefix*: `/agent/v1/me` returns the first
// 12 characters (`hk_` + 9) on purpose, as the settings page shows them, so
// the user can tell which key is in use. The exact key is always masked
// above, whatever its length.
const KEY_PATTERN = /hk_[A-Za-z0-9_-]{16,}/g;

export function redact(text: string, apiKey?: string): string {
  let out = text;
  if (apiKey) out = out.split(apiKey).join('[REDACTED]');
  return out.replace(KEY_PATTERN, 'hk_[REDACTED]');
}
