/**
 * Where the client talks to and with what key.
 *
 * Live and paper trading are separate deployments with separate databases, so
 * a key only works on the deployment that issued it: a key created on
 * app.hoko.finance gets `invalid_api_key` on paper.hoko.finance and vice
 * versa. That is why the URL is part of the configuration rather than a
 * constant.
 */

export const DEFAULT_API_URL = 'https://app.hoko.finance/api';
export const PAPER_API_URL = 'https://paper.hoko.finance/api';

export interface HokoConfig {
  /** Absent only for the endpoints that need no key (data-source catalog) */
  apiKey?: string;
  /** Base URL without a trailing slash, e.g. `https://app.hoko.finance/api` */
  baseUrl: string;
}

/**
 * Read `HOKO_API_KEY` / `HOKO_API_URL` from an environment object. The key is
 * optional here: the commands that need it check at call time (see
 * `HokoClient`), so `hoko sources` works before the user has created a key.
 */
export function configFromEnv(
  env: Record<string, string | undefined>,
): HokoConfig {
  const apiKey = env.HOKO_API_KEY?.trim();
  const baseUrl = normalizeBaseUrl(env.HOKO_API_URL?.trim() || DEFAULT_API_URL);
  return apiKey ? { apiKey, baseUrl } : { baseUrl };
}

export function normalizeBaseUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      `HOKO_API_URL is not a valid URL: ${JSON.stringify(url)} ` +
        `(expected e.g. ${DEFAULT_API_URL})`,
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('HOKO_API_URL must be an http(s) URL');
  }
  // Credentials in the URL would end up in error messages and shell history
  if (parsed.username || parsed.password) {
    throw new Error('HOKO_API_URL must not contain credentials');
  }
  return parsed.toString().replace(/\/+$/, '');
}
