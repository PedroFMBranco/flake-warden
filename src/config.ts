// .flaky/config.yml in the target repository: the trust level and the kill switch.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const LEVELS = ['observe', 'quarantine', 'investigate'] as const;
export type Level = (typeof LEVELS)[number];

export interface Config {
  level: Level;
  enabled: boolean;
}

export const DEFAULT_CONFIG: Config = { level: 'observe', enabled: true };

export const CONFIG_PATH = '.flaky/config.yml';

// Unknown keys are rejected too: a typo such as `enable: false` must not leave the tool switched on.
export function parseConfig(text: string): Config {
  const raw: unknown = parse(text) ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${CONFIG_PATH}: expected a mapping`);
  const { level = DEFAULT_CONFIG.level, enabled = DEFAULT_CONFIG.enabled, ...rest } = raw as Record<string, unknown>;
  const unknownKeys = Object.keys(rest);
  if (unknownKeys.length > 0) throw new Error(`${CONFIG_PATH}: unknown key(s) ${unknownKeys.join(', ')}; allowed: level, enabled`);
  if (!LEVELS.includes(level as Level)) throw new Error(`${CONFIG_PATH}: unknown level ${JSON.stringify(level)}; use one of ${LEVELS.join(', ')}`);
  if (typeof enabled !== 'boolean') throw new Error(`${CONFIG_PATH}: enabled must be true or false, got ${JSON.stringify(enabled)}`);
  return { level: level as Level, enabled };
}

export function readConfig(repoDir: string): Config {
  const path = join(repoDir, CONFIG_PATH);
  return existsSync(path) ? parseConfig(readFileSync(path, 'utf8')) : DEFAULT_CONFIG;
}

export function allows(config: Config, needed: Level): boolean {
  return LEVELS.indexOf(config.level) >= LEVELS.indexOf(needed);
}

export type WriteDecision = { write: true } | { write: false; reason: string };

/** Whether a writing command may act. The caller prints the reason and exits without writing. */
export function mayWrite(config: Config, command: string, needed: Level): WriteDecision {
  if (!config.enabled) return { write: false, reason: `flake-warden is switched off (enabled: false in ${CONFIG_PATH}); ${command} wrote nothing` };
  if (!allows(config, needed)) {
    return { write: false, reason: `${command} needs level ${needed} or higher, but ${CONFIG_PATH} sets level ${config.level}; it wrote nothing` };
  }
  return { write: true };
}
