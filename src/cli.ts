#!/usr/bin/env node
import { UsageError } from './cli-error.ts';

interface Command {
  summary: string;
  usage: string;
  run(args: string[]): Promise<void>;
}

const commands: Record<string, () => Promise<Command>> = {
  detect: () => import('./commands/detect.ts'),
  report: () => import('./commands/report.ts'),
  gate: () => import('./commands/gate.ts'),
  quarantine: () => import('./commands/quarantine.ts'),
  mine: () => import('./commands/mine.ts'),
  investigate: () => import('./commands/investigate.ts'),
  scan: () => import('./commands/scan.ts'),
  serve: () => import('./commands/serve.ts'),
};

const [name, ...args] = process.argv.slice(2);
const load = name ? commands[name] : undefined;
if (!load) {
  console.error('usage: flake-warden <command> [options]\n\ncommands:');
  for (const [key, loadCommand] of Object.entries(commands)) console.error(`  ${key.padEnd(12)} ${(await loadCommand()).summary}`);
  process.exit(name ? 2 : 0);
}

const command = await load();
try {
  await command.run(args);
} catch (error) {
  if (error instanceof UsageError) {
    console.error(command.usage);
    process.exit(2);
  }
  console.error((error as Error).message);
  process.exit(1);
}
