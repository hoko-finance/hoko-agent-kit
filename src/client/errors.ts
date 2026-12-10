/**
 * Errors the client raises, each carrying a stable `code` (for programs) and
 * a `hint` telling a human — or the agent relaying to one — what to do next.
 *
 * The API answers auth failures with a bare code (`{"error":
 * "api_key_expired"}`); the user can only act on it if someone says *where*
 * to go, so the translation lives here once and the CLI and the MCP server
 * (next step) both show the same words.
 */

const SETTINGS_PATH = 'Hoko → 设置 (Settings) → Hoko API Key';

export type HokoErrorCode =
  | 'missing_api_key'
  | 'invalid_api_key'
  | 'api_key_expired'
  | 'api_key_revoked'
  | 'insufficient_scope'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'unknown_exchange'
  | 'rate_limited'
  | 'bad_request'
  | 'server_error'
  | 'network_error'
  | 'invalid_response'
  | 'http_error';

export class HokoError extends Error {
  readonly code: HokoErrorCode;
  /** HTTP status when the error came from a response */
  readonly status?: number;
  /** The code the server sent, when it differs from or refines `code` */
  readonly serverCode?: string;
  readonly hint?: string;

  constructor(
    code: HokoErrorCode,
    message: string,
    extra: { status?: number; serverCode?: string; hint?: string } = {},
  ) {
    super(message);
    this.name = 'HokoError';
    this.code = code;
    if (extra.status !== undefined) this.status = extra.status;
    if (extra.serverCode !== undefined) this.serverCode = extra.serverCode;
    if (extra.hint !== undefined) this.hint = extra.hint;
  }

  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      ...(this.status !== undefined ? { status: this.status } : {}),
      ...(this.serverCode !== undefined ? { serverCode: this.serverCode } : {}),
      ...(this.hint !== undefined ? { hint: this.hint } : {}),
    };
  }
}

export function missingApiKeyError(): HokoError {
  return new HokoError('missing_api_key', 'HOKO_API_KEY is not set.', {
    hint:
      `Create a read-only key in ${SETTINGS_PATH} and export it as ` +
      'HOKO_API_KEY. Keys are per deployment: a key from the paper trading ' +
      'site needs HOKO_API_URL=https://paper.hoko.finance/api.',
  });
}

/**
 * Map an HTTP error response to a `HokoError`. `serverCode` is the `error`
 * (or `code`) string of the JSON body, if any. Server-provided text is never
 * echoed beyond that code: a misbehaving proxy could reflect request headers
 * (including Authorization) into its error page.
 */
export function errorFromResponse(
  status: number,
  serverCode: string | undefined,
  baseUrl: string,
  /** `supported` of an `unknown_exchange` body, already filtered to ids */
  supported?: readonly string[],
): HokoError {
  const extra = (hint: string) =>
    serverCode === undefined ? { status, hint } : { status, serverCode, hint };

  if (status === 401) {
    switch (serverCode) {
      case 'api_key_expired':
        return new HokoError(
          'api_key_expired',
          'The Hoko API Key has expired.',
          extra(
            `Create a new key in ${SETTINGS_PATH} and update HOKO_API_KEY.`,
          ),
        );
      case 'api_key_revoked':
        return new HokoError(
          'api_key_revoked',
          'The Hoko API Key has been revoked.',
          extra(
            `Create a new key in ${SETTINGS_PATH} and update HOKO_API_KEY. ` +
              'If you did not revoke it yourself, check the key list there ' +
              'for unexpected "last used" times.',
          ),
        );
      case 'invalid_api_key':
        return new HokoError(
          'invalid_api_key',
          'The Hoko API Key was not accepted.',
          extra(invalidKeyHint(baseUrl)),
        );
      default:
        return new HokoError(
          'unauthorized',
          'The request was not authorized.',
          extra(invalidKeyHint(baseUrl)),
        );
    }
  }
  if (status === 403) {
    if (serverCode === 'insufficient_scope') {
      return new HokoError(
        'insufficient_scope',
        'This Hoko API Key does not have permission for this data.',
        extra(
          'Trade notes and trade playbooks need the notes permission ' +
            '(read:notes), which is off by default and can only be chosen ' +
            `when a key is created. Create a new key in ${SETTINGS_PATH} ` +
            'with the trade notes permission ticked, then update ' +
            'HOKO_API_KEY.',
        ),
      );
    }
    return new HokoError(
      'forbidden',
      'The request was refused (403).',
      extra(`Check the key's permissions in ${SETTINGS_PATH}.`),
    );
  }
  // The public-data routes answer a bad exchange / symbol with their own
  // codes; "check HOKO_API_URL" would send the user on the wrong errand.
  if (status === 404 && serverCode === 'unknown_exchange') {
    const list = supported?.length ? supported.join(', ') : undefined;
    return new HokoError(
      'unknown_exchange',
      'Hoko has no public-data catalog for that exchange.',
      extra(
        list
          ? `Supported exchanges: ${list}.`
          : 'List the supported exchanges with the data-source catalog ' +
              '(`hoko sources` / list_data_sources).',
      ),
    );
  }
  if (
    status === 422 &&
    (serverCode === 'invalid_symbol' ||
      serverCode === 'unsupported_market_type')
  ) {
    return new HokoError(
      'bad_request',
      'The exchange could not map this symbol.',
      extra(
        'Either it is not a Hoko unified symbol (e.g. BTC-USDT-PERP, ' +
          'BTC-27MAR26-70000-C), or that exchange does not map this kind of ' +
          'instrument (Bitget: USDT-margined perpetuals only). The ' +
          "exchange's data-source catalog lists what it maps under " +
          'symbolRules.',
      ),
    );
  }
  // A route that exists answering "no such record" (a playbook id)
  if (status === 404 && serverCode === 'not_found') {
    return new HokoError(
      'not_found',
      'No such record for this user.',
      extra('Check the id: list the records again and use an id from there.'),
    );
  }
  if (status === 404) {
    return new HokoError(
      'not_found',
      'Endpoint not found (404).',
      extra(
        `Check HOKO_API_URL (now ${baseUrl}); it should end in /api, e.g. ` +
          'https://app.hoko.finance/api. The server may also be older than ' +
          'this client.',
      ),
    );
  }
  if (status === 429) {
    return new HokoError(
      'rate_limited',
      'Rate limited by the Hoko API (429) and retries ran out.',
      extra('Each key allows about 60 requests per minute; wait and retry.'),
    );
  }
  if (status === 400 || status === 422) {
    return new HokoError(
      'bad_request',
      `The request was rejected (${status}).`,
      extra('Check the parameters (dates, symbol, market type, exchange).'),
    );
  }
  if (status >= 500) {
    return new HokoError(
      'server_error',
      `The Hoko API returned a server error (${status}).`,
      extra('Retry later; if it persists, the service may be down.'),
    );
  }
  return new HokoError(
    'http_error',
    `Unexpected HTTP status ${status}.`,
    serverCode === undefined ? { status } : { status, serverCode },
  );
}

function invalidKeyHint(baseUrl: string): string {
  return (
    `Check HOKO_API_KEY (keys start with "hk_" and are shown only once, ` +
    `when created). Keys are per deployment: this client is talking to ` +
    `${baseUrl}; a key made on the paper trading site only works with ` +
    `https://paper.hoko.finance/api and vice versa. If in doubt, create a ` +
    `new key in ${SETTINGS_PATH}.`
  );
}
