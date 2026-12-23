// Runs `i1n check --json` for the GitHub Action (../action.yml) and turns the
// report into pull request annotations and a job summary. Inputs arrive as
// environment variables, never as shell text.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// GitHub shows 10 error and 10 warning annotations per step
const ANNOTATION_LIMIT = 10;
const SUMMARY_LIMIT = 200;

const env = process.env;

// Locale files are untrusted: drop control characters, and escape what would
// end a workflow command or add a property to it.
const clean = text => String(text).replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");
const data = text => clean(text).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const property = text => data(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
// Every punctuation mark as an entity, so no key can become markdown or HTML
const cell = text =>
  clean(text)
    .replace(/[\t\n]/g, " ")
    .replace(/[!-/:-@[-`{-~]/g, c => `&#${c.charCodeAt(0)};`);

function annotate(level, message, properties = {}) {
  const list = Object.entries({ title: "i1n check", ...properties })
    .map(([name, value]) => `${name}=${property(value)}`)
    .join(",");
  console.log(`::${level} ${list}::${data(message)}`);
}

function summarize(lines) {
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
}

/** The check could not run: always a failure, even when only reporting. */
function abort(message, code = 2) {
  annotate("error", message);
  summarize(["## i1n check", "", "The check could not run:", "", cell(message)]);
  process.exit(code);
}

const version = env.I1N_ACTION_VERSION || "latest";
if (!/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) {
  abort('The "version" input must be an npm version or tag, such as latest or 1.8.0.');
}
const failOnError = env.I1N_ACTION_FAIL_ON_ERROR || "true";
if (failOnError !== "true" && failOnError !== "false") {
  abort('The "fail-on-error" input must be "true" or "false".');
}
if (process.platform === "win32") abort("This action runs on Linux and macOS runners.");

const args = ["--yes", `i1n@${version}`, "check", "--json"];
for (const [flag, value] of [
  ["--locales-dir", env.I1N_ACTION_LOCALES_DIR],
  ["--format", env.I1N_ACTION_FORMAT],
  ["--source", env.I1N_ACTION_SOURCE],
]) {
  if (value) args.push(`${flag}=${value}`);
}

// To a file: a long report written to a pipe can be cut off by process.exit
const tmp = fs.mkdtempSync(path.join(env.RUNNER_TEMP || os.tmpdir(), "i1n-check-"));
const reportPath = path.join(tmp, "report.json");
const out = fs.openSync(reportPath, "w");
const run = spawnSync("npx", args, {
  stdio: ["ignore", out, "pipe"],
  encoding: "utf-8",
  maxBuffer: 16 * 1024 * 1024,
});
fs.closeSync(out);
const output = fs.readFileSync(reportPath, "utf-8");
fs.rmSync(tmp, { recursive: true, force: true });

let report;
try {
  report = JSON.parse(output);
} catch {
  // Reported below with what the CLI printed
}
if (run.error || (run.status !== 0 && run.status !== 1) || !Array.isArray(report?.issues)) {
  const reason = (run.stderr || run.error?.message || output || "i1n check printed nothing.").trim();
  abort(
    `${reason.slice(-2000)}\nIn the action, the CLI options are the inputs locales-dir, format and source.`,
    run.status || 2,
  );
}

const { counts, coverage } = report;
const failing = failOnError === "true";
const issues = [...report.issues].sort(
  (a, b) => Number(b.severity === "error") - Number(a.severity === "error"),
);
// For a file problem the key is the file's absolute path on the runner
const file = issue => (issue.type === "parse_warning" ? path.relative(process.cwd(), issue.key) : "");
const where = issue =>
  file(issue) || (issue.namespace ? `${issue.namespace}.${issue.key}` : issue.key);

const shown = { error: 0, warning: 0 };
for (const issue of issues) {
  const level = issue.severity === "error" && failing ? "error" : "warning";
  if (shown[level] === ANNOTATION_LIMIT) continue;
  shown[level]++;
  const lang = issue.lang ? ` [${issue.lang}]` : "";
  const name = where(issue);
  annotate(
    level,
    name ? `${name}${lang}: ${issue.detail}` : issue.detail,
    // Only file problems come with a path
    file(issue) ? { file: file(issue) } : {},
  );
}

const totals = `${counts.errors} error(s), ${counts.warnings} warning(s) in ${counts.keys} keys, ${coverage.overall.toFixed(1)}% translated.`;
console.log(totals);
if (issues.length > shown.error + shown.warning) {
  console.log("Not every problem is annotated: see the job summary.");
}

const summary = ["## i1n check", "", totals];
if (counts.errors > 0 && !failing) summary.push("", "Reporting only: errors do not fail this job.");
if (issues.length > 0) {
  summary.push("", "| Severity | Key or file | Language | Problem |", "| --- | --- | --- | --- |");
  for (const issue of issues.slice(0, SUMMARY_LIMIT)) {
    summary.push(
      `| ${cell(issue.severity)} | ${cell(where(issue))} | ${cell(issue.lang ?? "")} | ${cell(issue.detail)} |`,
    );
  }
  if (issues.length > SUMMARY_LIMIT) {
    summary.push("", `...and ${issues.length - SUMMARY_LIMIT} more. Run \`i1n check\` locally to see them.`);
  }
}
summarize(summary);

process.exit(failing && counts.errors > 0 ? 1 : 0);
