#!/usr/bin/env node
/**
 * Starts the Hoko MCP server for the Claude Code plugin and the Gemini CLI
 * extension, which both run it from a copy of this repository.
 *
 * Those copies come from git, so they have no `dist/` (it is gitignored and
 * built by `bun run build`). Two cases:
 * - a local clone that has been built → run `dist/mcp/index.js` in this
 *   process (works before the npm package is published);
 * - anything else (the copy a client installed from GitHub) → run the
 *   published package of the *same version* through npx, so the plugin's
 *   skill and the server it starts never drift apart.
 *
 * Plain JavaScript on purpose: it has to run before anything is built.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const built = join(root, 'dist', 'mcp', 'index.js');

if (existsSync(built)) {
  await import(pathToFileURL(built).href);
} else {
  const { version } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  );
  const isWindows = process.platform === 'win32';
  // On Windows npx is a .cmd shim, which Node only spawns through a shell
  // (CVE-2024-27980). The arguments are fixed strings, nothing user-supplied.
  const child = spawn(
    isWindows ? 'npx.cmd' : 'npx',
    ['-y', '-p', `hoko-agent-kit@${version}`, 'hoko-mcp'],
    { stdio: 'inherit', shell: isWindows },
  );
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('error', (err) => {
    process.stderr.write(
      `hoko-mcp: could not start npx (${err.message}). Install Node.js 20+, ` +
        'or build a local clone: bun install && bun run build\n',
    );
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    process.exit(code ?? (signal ? 1 : 0));
  });
}
