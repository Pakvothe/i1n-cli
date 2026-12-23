import type { FailureReason } from "./types.js";

/** Cause codes of `translation-progress`, in words. */
const REASONS: Record<string, string> = {
  own_key_quota:
    "your Gemini API key is over its quota (429). Check its rate limits in Google AI Studio.",
  own_key_rejected: "your Gemini API key was rejected. Check it in Settings → API Keys.",
  provider_rate_limit: "the translation service was over its rate limit for too long.",
  provider_error: "the AI provider returned an error.",
  result_rejected: "the AI answer did not pass the quality checks.",
  timed_out: "they waited in the queue too long and expired.",
};

/**
 * Warning shown when a finished translation run left items untranslated.
 * `retry` says how to queue them again from the surface showing it.
 * `reasons` is missing on older servers.
 */
export function failedTranslationsWarning(
  failed: number,
  queued: number,
  retry: string,
  reasons?: FailureReason[],
): string {
  const summary = `Warning: ${failed} of ${queued} AI translations failed.`;
  if (!reasons?.length) {
    return `${summary} ${retry} If you use your own Gemini key, check it in Settings → API Keys.`;
  }
  const lines = reasons.map(
    ({ reason, count }) => `  - ${count}: ${REASONS[reason] ?? "another error."}`,
  );
  return [summary, ...lines, retry].join("\n");
}

export const CLI_RETRY_HINT = "Run `i1n push --translate` to retry them.";
export const MCP_RETRY_HINT = "Use the i1n_translate tool to retry them.";
