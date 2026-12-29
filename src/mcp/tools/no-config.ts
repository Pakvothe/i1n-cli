import fs from "node:fs";
import path from "node:path";

import { PROJECT_CONFIG, ProjectConfigSchema } from "../../shared/config.js";
import { error } from "./helpers.js";

/** Same convention as the link in `i1n init`, with its own medium. */
export const MCP_SIGNUP_URL =
  "https://dashboard.i1n.ai/login?utm_source=cli&utm_medium=mcp";

/** What only a person can do: it takes a browser sign-in and a terminal. */
export const PERSON_STEPS = [
  `1. Sign up or sign in at ${MCP_SIGNUP_URL} (the Starter plan is free, no credit card), then copy the project's API key from the Developer tab. Joining a team: ask the admin for the key and don't regenerate it.`,
  "2. Run `npx -y i1n init` in the project folder and paste the key there, so it stays out of this chat.",
].join("\n");

export const OFFLINE_CHECK =
  "`npx -y i1n check --locales-dir <dir> --format <format> --source <lang>` checks local translation files offline, with no account or API key (formats: nested-json, flat-json, arb, yaml, android-xml, apple-strings, typescript).";

/** Field names only: the file holds the API key, so no value is ever echoed. */
function invalidFields(configPath: string): string {
  try {
    const parsed = ProjectConfigSchema.safeParse(JSON.parse(fs.readFileSync(configPath, "utf-8")));
    if (parsed.success) return "";
    const names = parsed.error.issues.map((issue) => issue.path.join(".")).filter(Boolean);
    return names.length > 0 ? ` Missing or invalid: ${[...new Set(names)].join(", ")}.` : "";
  } catch {
    return " It is not readable JSON.";
  }
}

export function noConfigMessage(cwd = process.cwd()): string {
  const configPath = path.join(cwd, PROJECT_CONFIG);
  if (fs.existsSync(configPath)) {
    return `${PROJECT_CONFIG} in ${cwd} is incomplete or invalid.${invalidFields(configPath)} The person can run \`npx -y i1n init\` there to write it again.`;
  }
  return [
    `No ${PROJECT_CONFIG} found. Run \`i1n init\` first.`,
    `Looked in: ${cwd}. This tool works on an i1n project, which needs an account.`,
    "",
    "What the person has to do (you can't do it for them):",
    PERSON_STEPS,
    "",
    `What you can do without an account: ${OFFLINE_CHECK}`,
    "If this project doesn't use i1n and the user didn't ask for it, carry on without these tools.",
  ].join("\n");
}

export function noConfigError() {
  return error(noConfigMessage());
}
