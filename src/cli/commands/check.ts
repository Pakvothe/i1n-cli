import { Command } from "commander";
import * as p from "@clack/prompts";
import fs from "node:fs";
import path from "node:path";

import { resolveCheckSettings } from "../../shared/check-settings.js";
import { readProjectConfig } from "../../shared/config.js";
import type { CheckFlags } from "../../shared/check-settings.js";
import { getParser } from "../../parsers/index.js";
import { runCheck } from "../../shared/check.js";
import type { CheckIssue, CheckReport } from "../../shared/check.js";
import { callCliSync } from "../../shared/supabase.js";
import type { I1nProjectConfig } from "../../shared/types.js";

const ISSUE_LABELS: Record<CheckIssue["type"], string> = {
  terminology: "Terminology violations flagged in i1n",
  parse_warning: "File problems",
  placeholder_mismatch: "Placeholder mismatches",
  missing_key: "Missing translations",
  empty_value: "Empty values",
};

// Locale file contents are untrusted: strip control chars (ANSI/OSC escapes)
// so a malicious key or value can't spoof or overwrite terminal output.
function sanitize(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");
}

function formatIssue(issue: CheckIssue): string {
  const where = issue.namespace ? `${issue.namespace}.${issue.key}` : issue.key;
  const lang = issue.lang ? ` [${issue.lang}]` : "";
  return sanitize(`${where}${lang} — ${issue.detail}`);
}

export function printReport(report: CheckReport): void {
  const grouped = new Map<CheckIssue["type"], CheckIssue[]>();
  for (const issue of report.issues) {
    const list = grouped.get(issue.type) ?? [];
    list.push(issue);
    grouped.set(issue.type, list);
  }

  for (const [type, label] of Object.entries(ISSUE_LABELS) as [CheckIssue["type"], string][]) {
    const list = grouped.get(type);
    if (!list || list.length === 0) continue;
    // Errors first: the limit below must never hide what fails the run.
    list.sort((x, y) => Number(y.severity === "error") - Number(x.severity === "error"));
    const log = list[0].severity === "error" ? p.log.error : p.log.warn;
    log(`${label} (${list.length})`);
    const limit = 20;
    for (const issue of list.slice(0, limit)) {
      p.log.info(`  ${formatIssue(issue)}`);
    }
    if (list.length > limit) {
      p.log.info(`  ...and ${list.length - limit} more`);
    }
  }

  const langs = Object.entries(report.coverage.byLanguage).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  if (langs.length > 0) {
    p.log.info("Coverage by language:");
    for (const [lang, pct] of langs) {
      p.log.info(`  ${lang.padEnd(8)} ${pct.toFixed(1)}%`);
    }
  }
}

/**
 * Add the texts i1n has flagged for breaking a terminology rule. Returns why
 * they couldn't be read, so that case is never reported as a pass.
 */
async function addTerminologyFlags(
  report: CheckReport,
  config: I1nProjectConfig,
): Promise<string | undefined> {
  try {
    const { terminology_flags: flags } = await callCliSync(
      "pull",
      { project_id: config.projectId, include_terminology_flags: true },
      config.apiKey,
    );
    if (!Array.isArray(flags)) {
      return "The i1n server did not report terminology flags. It may not support this option yet.";
    }
    for (const flag of flags) {
      report.issues.push({
        type: "terminology",
        severity: "error",
        namespace: flag.namespace,
        key: flag.key,
        lang: flag.lang,
        detail: `flagged term(s): ${flag.terms.join(", ")}`,
      });
    }
    report.counts.errors += flags.length;
  } catch (err) {
    return err instanceof Error ? err.message : "Unknown error";
  }
}

export const checkCommand = new Command("check")
  .description(
    "Validate local translation files: missing keys, broken placeholders, coverage. Offline unless you pass --terminology — safe for CI.",
  )
  .option("--locales-dir <dir>", "Locale files directory, instead of i1n.config.json")
  .option("--format <format>", "Locale file format, instead of i1n.config.json (nested-json, flat-json, arb, ...)")
  .option("--source <code>", "Source language as your files name it, instead of i1n.config.json")
  .option(
    "--min-coverage <percent>",
    "Fail when overall translation coverage is below this percentage",
    parseFloat,
  )
  .option("--json", "Output the full report as JSON (for CI tooling)")
  .option(
    "--terminology",
    "Also fail on texts that i1n has flagged for breaking a terminology rule (needs network and i1n.config.json with your API key). Only existing flags count: saving a rule doesn't re-check saved texts",
  )
  .action(async (options: CheckFlags & { minCoverage?: number; json?: boolean; terminology?: boolean }) => {
    // Asked first: without a key, passing the three options wouldn't help.
    const config = options.terminology ? readProjectConfig() : null;
    if (options.terminology && !config) {
      console.error(
        "--terminology needs a complete i1n.config.json with your API key, and there is none here or it's incomplete. --locales-dir, --format and --source don't replace it. Run `i1n init`, or drop --terminology to check offline.",
      );
      process.exit(2);
    }
    const resolved = resolveCheckSettings(options);
    if ("error" in resolved) {
      console.error(resolved.error);
      process.exit(2);
    }
    if ("missingFlags" in resolved) {
      console.error(
        `No i1n.config.json here (\`i1n init\` gitignores it, so a CI checkout doesn't have it). Pass ${resolved.missingFlags.join(", ")}, for example:\n  i1n check --locales-dir locales --format nested-json --source en\nOr run \`i1n init\` to create the config.`,
      );
      process.exit(2);
    }
    const { settings } = resolved;

    if (
      options.minCoverage !== undefined &&
      (Number.isNaN(options.minCoverage) ||
        options.minCoverage < 0 ||
        options.minCoverage > 100)
    ) {
      console.error("--min-coverage must be a number between 0 and 100.");
      process.exit(2);
    }

    const localesPath = path.resolve(process.cwd(), settings.localesDir);
    if (!fs.existsSync(localesPath)) {
      console.error(`Directory not found: ${settings.localesDir}`);
      process.exit(2);
    }

    const parser = getParser(settings.format);
    const { wordings, warnings } = parser.read(settings.localesDir, settings.sourceLocale);

    // Zero keys means the parser found nothing — almost always a format/dir
    // mismatch in config. A green "0 keys" exit would be a false pass in CI.
    if (wordings.length === 0) {
      console.error(
        `No translation keys found in ${settings.localesDir} with format "${settings.format}". Check ${
          options.localesDir || options.format
            ? "--locales-dir and --format"
            : "the format and localesDir settings in i1n.config.json"
        }.`,
      );
      process.exit(2);
    }
    // A mistyped --source would compare against nothing and pass with warnings only.
    if (options.source && !wordings.some(w => options.source! in w.value_json)) {
      const found = [...new Set(wordings.flatMap(w => Object.keys(w.value_json)))].sort();
      console.error(
        sanitize(`No "${options.source}" (--source) translations found. Languages found: ${found.join(", ")}.`),
      );
      process.exit(2);
    }
    const report = runCheck(settings, wordings, warnings, {
      minCoverage: options.minCoverage,
    });

    // `config` is only read with --terminology
    const unchecked = config
      ? await addTerminologyFlags(report, config)
      : undefined;

    if (options.json) {
      const terminology = options.terminology
        ? { terminology: unchecked ? { checked: false, error: unchecked } : { checked: true } }
        : {};
      console.log(JSON.stringify({ ...report, ...terminology }, null, 2));
      process.exit(unchecked ? 2 : report.counts.errors > 0 ? 1 : 0);
    }

    p.intro("i1n check");

    p.log.info(
      `${report.counts.keys} keys · ${report.languages.length} language(s) · ${report.coverage.overall.toFixed(1)}% translated`,
    );

    printReport(report);

    if (unchecked) {
      p.log.error(`Could not check terminology: ${sanitize(unchecked)}`);
      p.outro(
        `Terminology was NOT checked. ${report.counts.errors} other error(s), ${report.counts.warnings} warning(s).`,
      );
      process.exit(2);
    }

    if (report.counts.errors > 0) {
      p.outro(
        `${report.counts.errors} error(s), ${report.counts.warnings} warning(s). Fix errors before shipping.`,
      );
      process.exit(1);
    }

    if (report.counts.warnings > 0) {
      p.outro(
        report.issues.some(i => i.type === "placeholder_mismatch")
          ? `No errors. ${report.counts.warnings} warning(s) — review the placeholder ones before shipping.`
          : `No errors. ${report.counts.warnings} warning(s) — run \`i1n push --translate\` to fill gaps.`,
      );
      process.exit(0);
    }

    p.outro("All translations are consistent. Ship it.");
    process.exit(0);
  });
