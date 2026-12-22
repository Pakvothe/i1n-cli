/**
 * Warning shown when a finished translation run left items untranslated.
 * `retry` says how to queue them again from the surface showing it.
 */
export function failedTranslationsWarning(
  failed: number,
  queued: number,
  retry: string,
): string {
  return (
    `Warning: ${failed} of ${queued} AI translations failed. ${retry} ` +
    "If you use your own Gemini key, check it in Settings → API Keys."
  );
}

export const CLI_RETRY_HINT = "Run `i1n push --translate` to retry them.";
export const MCP_RETRY_HINT = "Use the i1n_translate tool to retry them.";
