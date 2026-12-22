import { callCliSync } from "../../shared/supabase.js";
import {
  failedTranslationsWarning,
  MCP_RETRY_HINT,
} from "../../shared/translation-failures.js";
import type { TranslationProgressResponse } from "../../shared/types.js";

const MAX_WAIT_MS = 3 * 60 * 1000; // 3 minutes
const MAX_CONSECUTIVE_ERRORS = 10;

export interface WaitResult {
  done: boolean;
  completed: number;
  total: number;
  failed: number;
}

/** What the tool tells the agent once it stops waiting. */
export function waitMessage(result: WaitResult, queued: number): string {
  const warning = result.failed
    ? failedTranslationsWarning(result.failed, queued, MCP_RETRY_HINT)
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
  let failed = 0;
  let consecutiveErrors = 0;
  const startTime = Date.now();

  while (true) {
    if (Date.now() - startTime > MAX_WAIT_MS) {
      return { done: false, completed: lastCompleted, total: 0, failed };
    }

    if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      return { done: false, completed: lastCompleted, total: 0, failed };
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

    failed = progress.failed ?? 0;

    if (progress.status === "done") {
      return { done: true, completed: progress.completed, total: progress.total, failed };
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
