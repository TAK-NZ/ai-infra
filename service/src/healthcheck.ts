import { statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DEFAULT_HEARTBEAT_FILE } from './env.js';

export const HEARTBEAT_MAX_AGE_MS = 60_000;

/**
 * Process liveness only: the heartbeat file main writes every 10 s is recent. TAK
 * connectivity is not part of it, so a TAK outage cannot restart-loop the task.
 */
export function isAlive(file: string, nowMs: number = Date.now()): boolean {
  try {
    return nowMs - statSync(file).mtimeMs < HEARTBEAT_MAX_AGE_MS;
  } catch {
    return false;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(isAlive(process.env.HEARTBEAT_FILE || DEFAULT_HEARTBEAT_FILE) ? 0 : 1);
}
