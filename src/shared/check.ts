import { compareIcu, icuArgumentTypes } from "./icu.js";
import { printfSignature, replacePrintf } from "./printf.js";
import type { I1nProjectConfig, ParseWarning, Wording } from "./types.js";
import { extractVariables, placeholderNames } from "./variables.js";

export type CheckIssueType =
  | "missing_key"
  | "empty_value"
  | "placeholder_mismatch"
  | "parse_warning";

export interface CheckIssue {
  type: CheckIssueType;
  severity: "error" | "warning";
  namespace: string;
  key: string;
  lang?: string;
  detail: string;
}

export interface CheckReport {
  issues: CheckIssue[];
  coverage: {
    overall: number;
    byLanguage: Record<string, number>;
  };
  counts: {
    keys: number;
    languages: number;
    errors: number;
    warnings: number;
  };
  languages: string[];
}

export interface CheckOptions {
  /** Fail (treat as error) when overall coverage % is below this value. */
  minCoverage?: number;
}

function hasValue(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** What a translation did to the %s / %d of its source, or null when nothing. */
function printfProblem(source: string, value: string): string | null {
  const tokens = (text: string): string[] => {
    const found: string[] = [];
    replacePrintf(text, token => {
      found.push(token);
      return token;
    });
    return found;
  };
  const expected = tokens(source);
  if (expected.length === 0) return null;

  // ICU branches repeat tokens as the language needs, so only presence counts.
  const found = tokens(value);
  const ok = icuArgumentTypes(source)
    ? expected.every(token => found.includes(token))
    : printfSignature(source) === printfSignature(value);
  return ok ? null : `expected ${expected.join(" ")}, found ${found.join(" ") || "none"}`;
}

/**
 * Validate parsed wordings offline: key coverage across languages,
 * interpolation placeholder consistency against the source locale, and
 * parser warnings. Pure — no filesystem or network access.
 */
export function runCheck(
  config: Pick<I1nProjectConfig, "sourceLocale">,
  wordings: Wording[],
  parseWarnings: ParseWarning[] = [],
  options: CheckOptions = {},
): CheckReport {
  const issues: CheckIssue[] = [];
  const source = config.sourceLocale;

  // Language universe = every locale seen in any wording (config has no target list)
  const langSet = new Set<string>();
  for (const w of wordings) {
    for (const lang of Object.keys(w.value_json)) langSet.add(lang);
  }
  langSet.add(source);
  const languages = [...langSet].sort();
  const targets = languages.filter(l => l !== source);

  for (const warning of parseWarnings) {
    issues.push({
      type: "parse_warning",
      severity: "error",
      namespace: "",
      key: warning.file,
      detail: warning.message,
    });
  }

  let translatedCells = 0;
  const translatedByLang: Record<string, number> = {};
  for (const lang of targets) translatedByLang[lang] = 0;

  for (const w of wordings) {
    const sourceValue = w.value_json[source];

    if (!hasValue(sourceValue)) {
      issues.push({
        type: "missing_key",
        severity: "warning",
        namespace: w.namespace,
        key: w.key,
        lang: source,
        detail: `No ${source} (source) value`,
      });
    }

    const sourceVars = hasValue(sourceValue) ? extractVariables(sourceValue!) : [];

    for (const lang of targets) {
      const value = w.value_json[lang];

      if (value === undefined) {
        issues.push({
          type: "missing_key",
          severity: "warning",
          namespace: w.namespace,
          key: w.key,
          lang,
          detail: `Missing in ${lang}`,
        });
        continue;
      }

      if (!hasValue(value)) {
        issues.push({
          type: "empty_value",
          severity: "warning",
          namespace: w.namespace,
          key: w.key,
          lang,
          detail: `Empty value in ${lang}`,
        });
        continue;
      }

      translatedCells++;
      translatedByLang[lang]++;

      // Masking-style tokens (__VAR_1__, __wu__) leaking from a translation
      // pipeline are wrong even when the source has no variables — unless the
      // source itself contains the token (then it's legitimate content, e.g.
      // docs mentioning __init__ or __VAR_N__).
      const leaked = (value.match(/__[A-Za-z]+_?\d*__/g) ?? []).filter(
        token => !(sourceValue ?? "").includes(token),
      );
      if (leaked.length > 0) {
        issues.push({
          type: "placeholder_mismatch",
          severity: "error",
          namespace: w.namespace,
          key: w.key,
          lang,
          detail: `Leaked masking token(s): ${[...new Set(leaked)].join(", ")}`,
        });
      }

      // A warning, not an error: an upgrade shouldn't turn a green CI red.
      const printf = hasValue(sourceValue) ? printfProblem(sourceValue!, value) : null;
      if (printf) {
        issues.push({
          type: "placeholder_mismatch",
          severity: "warning",
          namespace: w.namespace,
          key: w.key,
          lang,
          detail: `printf placeholders differ from ${source} (${printf})`,
        });
      }

      if (hasValue(sourceValue)) {
        const langVars = extractVariables(value);
        let missing = sourceVars.filter(v => !langVars.includes(v));
        let added = langVars.filter(v => !sourceVars.includes(v));

        // The plain comparison takes ICU branches for variables, so what it
        // reports on an ICU message is checked again with its real structure.
        const icu =
          missing.length > 0 || added.length > 0 ? compareIcu(sourceValue!, value, lang) : null;
        if (icu === "invalid") {
          issues.push({
            type: "placeholder_mismatch",
            severity: "error",
            namespace: w.namespace,
            key: w.key,
            lang,
            detail:
              "Invalid ICU message: check its braces and that every plural/select has an other branch",
          });
          continue;
        }
        if (icu) {
          missing = icu.missing;
          added = icu.unexpected;
        } else if (missing.length > 0 || added.length > 0) {
          // Names as written differ; compare again as `%{{x}}` and `{{ x }}`
          // are meant. Only ever clears a report, so nothing new can fail.
          const from = placeholderNames(sourceValue!);
          const to = placeholderNames(value);
          missing = from.filter(v => !to.includes(v));
          added = to.filter(v => !from.includes(v));
        }

        if (missing.length > 0 || added.length > 0) {
          const parts: string[] = [];
          if (missing.length > 0) parts.push(`missing: ${missing.join(", ")}`);
          if (added.length > 0) parts.push(`unexpected: ${added.join(", ")}`);
          issues.push({
            type: "placeholder_mismatch",
            severity: "error",
            namespace: w.namespace,
            key: w.key,
            lang,
            detail: `Placeholders differ from ${source} (${parts.join("; ")})`,
          });
        }
      }
    }
  }

  const totalCells = wordings.length * targets.length;
  const overall = totalCells === 0 ? 100 : (translatedCells / totalCells) * 100;
  const byLanguage: Record<string, number> = {};
  for (const lang of targets) {
    byLanguage[lang] =
      wordings.length === 0 ? 100 : (translatedByLang[lang] / wordings.length) * 100;
  }

  if (options.minCoverage !== undefined && overall < options.minCoverage) {
    issues.push({
      type: "missing_key",
      severity: "error",
      namespace: "",
      key: "",
      detail: `Coverage ${overall.toFixed(1)}% is below required minimum ${options.minCoverage}%`,
    });
  }

  const errors = issues.filter(i => i.severity === "error").length;
  const warnings = issues.filter(i => i.severity === "warning").length;

  return {
    issues,
    coverage: { overall, byLanguage },
    counts: { keys: wordings.length, languages: languages.length, errors, warnings },
    languages,
  };
}
