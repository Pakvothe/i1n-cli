import { callCliSync } from "../../shared/supabase.js";
import {
  failedTranslationsWarning,
  MCP_RETRY_HINT,
} from "../../shared/translation-failures.js";
import { TranslationWait } from "../../shared/translation-wait.js";
import type { FailureReason, TranslationProgressResponse } from "../../shared/types.js";

const MAX_CONSECUTIVE_ERRORS = 10;

export interface WaitResult {
  done: boolean;
  completed: number;
  total: number;
  failed: number;
  failureReasons?: FailureReason[];
}

/** What the tool tells the agent once it stops waiting. */
export function waitMessage(result: WaitResult, queued: number): string {
  const warning = result.failed
    ? failedTranslationsWarning(result.failed, queued, MCP_RETRY_HINT, result.failureReasons)
    : "";
  if (result.done) return warning || "AI translation complete.";
  const pending =
    `Translation is still processing in the background (${result.completed} completed so far). ` +
    "Use the i1n_pull tool in 2-3 minutes to fetch the completed translations.";
  return warning ? `${pending}\n${warning}` : pending;
}

/** `since` is the `queued_at` of the translate response; without it the server reports no failures. */
export async function waitForTranslation(
  projectId: string,
  apiKey: string,
  since?: string,
): Promise<WaitResult> {
  let pollInterval = 1000;
  let lastCompleted = 0;
  let consecutiveErrors = 0;
  // An agent is waiting on the tool call: never longer than the base wait.
  const wait = new TranslationWait(false);

  while (true) {
    if (wait.expired() || consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      return {
        done: false,
        completed: lastCompleted,
        total: 0,
        failed: wait.failed,
        failureReasons: wait.failureReasons,
      };
    }

    await new Promise((resolve) => setTimeout(resolve, pollInterval));

    let progress: TranslationProgressResponse;
    try {
      progress = await callCliSync(
        "translation-progress",
        { project_id: projectId, since },
        apiKey,
      );
      consecutiveErrors = 0;
    } catch {
      consecutiveErrors++;
      pollInterval = Math.min(pollInterval * 1.5, 5000);
      continue;
    }

    wait.update(progress);

    if (progress.status === "done") {
      return {
        done: true,
        completed: progress.completed,
        total: progress.total,
        failed: wait.failed,
        failureReasons: wait.failureReasons,
      };
    }

    const madeProgress = progress.completed > lastCompleted;
    lastCompleted = progress.completed;

    if (madeProgress) {
      pollInterval = Math.max(1000, Math.min(2000, progress.remaining * 50));
    } else if (progress.completed > 0) {
      pollInterval = Math.min(3000, pollInterval * 1.2);
    } else {
      pollInterval = Math.min(pollInterval * 1.3, 5000);
    }
  }
}
