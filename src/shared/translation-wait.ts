import type { FailureReason, TranslationProgressResponse } from "./types.js";

/** How long every surface waits for a translation, and CI and MCP never wait longer. */
export const BASE_WAIT_MS = 3 * 60 * 1000;

/**
 * Cap for a person at a terminal. The server only counts items queued in the
 * last 10 minutes as active, so waiting past that would read as "done".
 */
export const MAX_INTERACTIVE_WAIT_MS = 9 * 60 * 1000;

export function isInteractiveTerminal(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CI;
}

/** What the progress polls of one translation run have shown so far. */
export class TranslationWait {
  failed = 0;
  failureReasons?: FailureReason[];
  private readonly start: number;
  private lastAdvance: number;
  private completed = 0;
  private remaining = Infinity;

  constructor(
    private readonly interactive: boolean,
    private readonly now: () => number = Date.now,
  ) {
    this.start = this.lastAdvance = now();
  }

  update(progress: TranslationProgressResponse): void {
    const failed = progress.failed ?? 0;
    const fewerLeft = this.remaining !== Infinity && progress.remaining < this.remaining;
    if (progress.completed > this.completed || failed > this.failed || fewerLeft) {
      this.lastAdvance = this.now();
    }
    this.completed = progress.completed;
    this.remaining = progress.remaining;
    // The server drops failed rows after 5 minutes, so a lower count later in a
    // long wait doesn't mean those translations succeeded.
    if (failed >= this.failed) {
      this.failed = failed;
      this.failureReasons = progress.failure_reasons;
    }
  }

  /**
   * Stop after BASE_WAIT_MS. At a terminal, keep going while something moved in
   * the last BASE_WAIT_MS, up to MAX_INTERACTIVE_WAIT_MS.
   */
  expired(): boolean {
    const elapsed = this.now() - this.start;
    if (elapsed <= BASE_WAIT_MS) return false;
    if (!this.interactive || elapsed > MAX_INTERACTIVE_WAIT_MS) return true;
    return this.now() - this.lastAdvance > BASE_WAIT_MS;
  }
}
