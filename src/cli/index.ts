#!/usr/bin/env node
import { run } from './run.js';

// Binds the CLI to the real process. Kept separate from run.ts so tests can
// import the CLI without it executing.
const code = await run(process.argv.slice(2), process.env, {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
process.exitCode = code;
