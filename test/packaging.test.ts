import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';

/**
 * The client manifests (Claude Code plugin + marketplace, Gemini CLI
 * extension) are plain JSON nobody compiles; these checks keep them in step
 * with package.json, which is what the launcher pins npx to. Formats are
 * checked against the official docs in the PR, and `claude plugin validate .`
 * is the authoritative check for the Claude Code files.
 */

const root = new URL('../', import.meta.url).pathname;
/** A `${name}` placeholder as the manifests write it (built, not literal: lint) */
const ref = (name: string) => ['$', '{', name, '}'].join('');
const read = (path: string) =>
  JSON.parse(readFileSync(root + path, 'utf8')) as Record<string, unknown>;

const pkg = read('package.json') as {
  name: string;
  version: string;
  bin: Record<string, string>;
};
const plugin = read('.claude-plugin/plugin.json') as {
  name: string;
  version: string;
  mcpServers: Record<
    string,
    { command: string; args: string[]; env: Record<string, string> }
  >;
};
const marketplace = read('.claude-plugin/marketplace.json') as {
  name: string;
  plugins: { name: string; source: string }[];
};
const gemini = read('gemini-extension.json') as {
  name: string;
  version: string;
  contextFileName: string;
  mcpServers: Record<string, { command: string; args: string[] }>;
  settings: { envVar: string; sensitive?: boolean }[];
};

describe('manifests', () => {
  test('versions match package.json', () => {
    expect(plugin.version).toBe(pkg.version);
    expect(gemini.version).toBe(pkg.version);
  });

  test('package exposes both bins', () => {
    expect(pkg.bin).toEqual({
      hoko: 'dist/cli/index.js',
      'hoko-mcp': 'dist/mcp/index.js',
    });
  });

  test('marketplace lists the plugin at the repo root under its own name', () => {
    expect(marketplace.plugins).toEqual([
      expect.objectContaining({ name: plugin.name, source: './' }),
    ]);
  });

  test('Claude Code server runs the launcher and passes the env through', () => {
    const server = plugin.mcpServers.hoko;
    expect(server?.command).toBe('node');
    expect(server?.args).toEqual([
      `${ref('CLAUDE_PLUGIN_ROOT')}/scripts/mcp-launch.mjs`,
    ]);
    // `:-` defaults: an unset variable without one is passed on as the
    // literal placeholder text (code.claude.com/docs/en/mcp)
    expect(server?.env).toEqual({
      HOKO_API_KEY: ref('HOKO_API_KEY:-'),
      HOKO_API_URL: ref('HOKO_API_URL:-https://app.hoko.finance/api'),
    });
  });

  test('Gemini extension runs the same launcher and declares both env vars', () => {
    const sep = ref('/');
    expect(gemini.mcpServers.hoko?.args).toEqual([
      `${ref('extensionPath')}${sep}scripts${sep}mcp-launch.mjs`,
    ]);
    // Extensions don't inherit the shell environment; only declared
    // settings reach the server (geminicli.com/docs/extensions/reference)
    expect(gemini.settings.map((s) => s.envVar)).toEqual([
      'HOKO_API_KEY',
      'HOKO_API_URL',
    ]);
    expect(gemini.settings[0]?.sensitive).toBe(true);
    expect(existsSync(root + gemini.contextFileName)).toBe(true);
  });

  test('files the manifests point at exist', () => {
    expect(existsSync(`${root}scripts/mcp-launch.mjs`)).toBe(true);
    expect(existsSync(`${root}skills/hoko-trade-review/SKILL.md`)).toBe(true);
  });

  test('launcher pins npx to this package and version', () => {
    const launcher = readFileSync(`${root}scripts/mcp-launch.mjs`, 'utf8');
    expect(launcher).toContain(`hoko-agent-kit@${ref('version')}`);
    expect(launcher).toContain("'hoko-mcp'");
    expect(pkg.name).toBe('hoko-agent-kit');
  });
});
