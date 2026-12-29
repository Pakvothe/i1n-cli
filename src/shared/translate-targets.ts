import { callCliSync } from "./supabase.js";
import { normalizeLocaleCode } from "./languages.js";
import type { I1nProjectConfig, ProjectLimitsResponse } from "./types.js";

export const CLI_ADD_HINT = "Add it with `i1n add-language`.";
export const MCP_ADD_HINT = "Add it with the i1n_add_language tool.";

/** The code in `codes` that was most likely meant: `ES-ar` → `es_ar`, `ja` → `ja_jp`. */
function closest(code: string, codes: string[]): string | undefined {
  const wanted = code.replace(/-/g, "_").toLowerCase();
  const base = wanted.split("_")[0];
  return (
    normalizeLocaleCode(wanted, codes) ??
    codes.find((c) => c === base || c.startsWith(`${base}_`))
  );
}

/**
 * One warning for each requested language the server will leave out without
 * saying so: it only translates the project's active languages, up to the
 * plan's limit, matched exactly.
 */
export function unknownTargetWarnings(
  requested: string[],
  limits: ProjectLimitsResponse,
  addHint: string,
): string[] {
  const active = limits?.languages?.active;
  if (!Array.isArray(active)) return [];
  const { limit } = limits.languages;
  const allowed = active.slice(0, limit ?? active.length);

  return [...new Set(requested.filter(Boolean))]
    .filter((code) => !allowed.includes(code))
    .map((code) => {
      const skipped = `Warning: "${code}" won't be translated:`;
      if (active.includes(code)) {
        return `${skipped} it's over your plan's limit of ${limit} languages.`;
      }
      const unknown = `${skipped} this project has no language with that code.`;
      const own = closest(code, allowed);
      if (own) return `${unknown} Did you mean "${own}"?`;
      const supported = closest(code, limits.supported_codes ?? []);
      if (!supported) return `${unknown} Its languages: ${allowed.join(", ")}.`;
      if (supported === code) return `${unknown} ${addHint}`;
      return `${unknown} Did you mean "${supported}"? ${addHint}`;
    });
}

/** `unknownTargetWarnings`, reading the limits first. Says nothing if they can't be read. */
export async function fetchUnknownTargetWarnings(
  requested: string[],
  config: I1nProjectConfig,
  addHint: string,
): Promise<string[]> {
  try {
    const limits = await callCliSync(
      "project-limits",
      { project_id: config.projectId },
      config.apiKey,
    );
    return unknownTargetWarnings(requested, limits, addHint);
  } catch {
    return [];
  }
}
