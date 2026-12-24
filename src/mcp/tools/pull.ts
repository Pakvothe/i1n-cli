import { readProjectConfig } from "../../shared/config.js";
import { executePull } from "../../cli/commands/pull.js";
import { text, error } from "./helpers.js";
import { noConfigError } from "./no-config.js";
import { nativeNotices } from "../../parsers/native-locales.js";

export async function handlePull() {
  const config = readProjectConfig();
  if (!config) {
    return noConfigError();
  }

  try {
    const result = await executePull(config);

    if (result.wordings === 0) {
      return text("No translations found in this project. Add translations in the dashboard first, then pull again.");
    }

    const native = config.format === "android-xml" || config.format === "apple-strings";
    return text(
      [
        `Pull complete: ${result.wordings} keys across ${result.languages} languages written.${native ? "" : " TypeScript types generated."}`,
        ...result.notices,
        ...nativeNotices(config.format, config.localesDir),
      ].join("\n"),
    );
  } catch (err) {
    return error(err instanceof Error ? err.message : "Pull failed");
  }
}
