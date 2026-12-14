import { mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The next number of the data the tests create (team decision, 2026-12-07): every case takes the next one, so the names
 * of one case never repeat those of an earlier case ('نادي الحوار الرياضي /1', then '/2', ...). Kept in
 * runtime/acm-run-number.txt (this computer only, not shared). Several workers take numbers at the same time, so the
 * file is changed under a lock (a folder: making it is atomic); a lock older than 30 s is left by a crashed worker.
 */
const FILE = path.resolve('runtime', 'acm-run-number.txt');
const LOCK = `${FILE}.lock`;

const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const takeLock = (): void => {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    try {
      mkdirSync(LOCK);
      return;
    } catch {
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > 30_000) {
          rmdirSync(LOCK);
          continue;
        }
      } catch {
        // The lock was just released: try again
      }
      pause(50);
    }
  }
  throw new Error(`RUN_NUMBER_LOCKED: ${LOCK} is held for too long.`);
};

export const nextRunNumber = (): number => {
  mkdirSync(path.dirname(FILE), { recursive: true });
  takeLock();
  try {
    let last = 0;
    try {
      last = Number.parseInt(readFileSync(FILE, 'utf8').trim(), 10) || 0;
    } catch {
      // First run on this computer
    }
    const next = last + 1;
    writeFileSync(FILE, String(next));
    return next;
  } finally {
    rmdirSync(LOCK);
  }
};
