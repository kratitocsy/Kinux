#!/usr/bin/env node
// Container entry point. `--doctor` prints what is inside the image; anything else is the MCP server's own
// arguments (see mcp/README.md), passed straight through so stdio stays the MCP channel.

import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const script = args[0] === '--doctor' ? join(root, 'scripts/doctor.mjs') : join(root, 'mcp/server.mjs');
const child = spawn(process.execPath, [script, ...(args[0] === '--doctor' ? [] : args)], { stdio: 'inherit' });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
