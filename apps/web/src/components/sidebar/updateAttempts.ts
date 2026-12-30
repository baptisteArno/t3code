const ATTEMPTS_KEY = "t3code:update-attempts:v1";
const MAX_ATTEMPTS = 50;

/** Names one release on one machine. */
export const updateAttemptKey = (target: string, version: string) => `${target}:${version}`;

export function readUpdateAttempts(): ReadonlyArray<string> {
  try {
    return window.localStorage.getItem(ATTEMPTS_KEY)?.split("\n") ?? [];
  } catch {
    return [];
  }
}

function writeUpdateAttempts(attempts: ReadonlyArray<string>): boolean {
  try {
    window.localStorage.setItem(ATTEMPTS_KEY, attempts.slice(-MAX_ATTEMPTS).join("\n"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Automatic installs skip a recorded release. The record outlives the restart, so a build that
 * fails to apply cannot restart a machine in a loop. False when it could not be saved.
 */
export function recordUpdateAttempts(updates: ReadonlyArray<string>): boolean {
  return writeUpdateAttempts([
    ...readUpdateAttempts().filter((attempt) => !updates.includes(attempt)),
    ...updates,
  ]);
}

export function forgetUpdateAttempt(update: string): void {
  writeUpdateAttempts(readUpdateAttempts().filter((attempt) => attempt !== update));
}
