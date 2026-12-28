import { parseArgs } from 'node:util';
import { run } from './run.ts';
import type { Command } from './run.ts';

const COMMANDS: Command[] = ['ci', 'all', 'changed', 'baseline'];
const USAGE = `uso: node src/cli.ts <${COMMANDS.join('|')}> [--root PASTA]`;

function parse(): { command: Command; root: string } | null {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: { root: { type: 'string', default: '.' } } });
    const command = COMMANDS.find((name) => name === positionals[0]);
    return command && positionals.length === 1 ? { command, root: values.root } : null;
  } catch {
    return null;
  }
}

const args = parse();
if (args) process.exitCode = await run(args.command, args.root, process.env);
else {
  console.error(USAGE);
  process.exitCode = 2;
}
