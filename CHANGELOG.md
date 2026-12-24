# Changelog

## After the next release

- Fixed: with `nested-json` (one folder per language), "ok" and "common.ok" in `common.json` were read as one key, so one text overwrote the other. When the same file has both, they are now two keys. If your project already has both on the server, the next pull writes both.
- With `nested-json` and `typescript`, rewriting a file keeps its lists and nulls. They still aren't translated, and they no longer stop the automatic pull or the write-back of `push`.
- Fixed: with locale folders named `en/` or `en-US/`, a pull created `en_us/` beside them. It now writes into the existing folder. A project that already has both keeps writing `en_us/`: merge your edits into it and delete `en_us/` to go back to one.
- A pull leaves `en/` or `en-US/` as it was if rewriting a file there would lose content (a file that can't be read, anything but texts in `flat-json`, code around the export in `typescript`). It writes `en_us/`, as before, and says so.

## Unreleased

- GitHub Action: run `i1n check` on pull requests with annotations and a job summary, without an account or API key.
- Fixed: with `typescript`, a text with an apostrophe (`Don't`), written by `i1n pull` or by hand, made the file unreadable, so `push` skipped it. Texts with `word:` or `, }` inside are no longer altered when read. The file is still read as data, never run.
- With `nested-json` (one folder per language) and `typescript`, lists aren't synced, and a rewrite of the file removed them without a word. Now each one is named in a warning, and while a file has one, the automatic pull and the write-back of `push` leave your local files alone. `i1n pull` still removes them, and the messages about skipped files say to copy the lists first. `check` counts them as warnings, so its exit code doesn't change.
- MCP: without `i1n.config.json`, the tools and the `i1n://project` resource now say what the person has to do (with a sign-up link) and what works without an account. An invalid config names the field. `i1n_setup_bridge` adds `signupUrl` and `nextSteps`.
- MCP: every tool declares `title`, `readOnlyHint` and `openWorldHint` (plus `destructiveHint` when it writes), and its description says whether it writes files or spends credits. Names, parameters and existing response fields don't change.
- A rejected request now shows the server's reason (for example `Invalid API key` or a plan limit). The CLI shows it instead of "Edge Function returned a non-2xx status code", and the MCP tools after that message. Without a readable reason, the message is the same as before.
- MCP: the server reports the package version instead of `1.0.0`. `setup-ai` and the README install it with `npx -y i1n mcp`.
- Fixed: pushing over a plan limit could erase texts from your local files. The MCP `i1n_push` dropped the keys over the wording limit and then rewrote the files without them. The pull that runs on its own after `push --translate`, `add-language`, `i1n_translate` and `i1n_extract_and_translate` now keeps local texts and edits the server never received. If a local file can't be fully read, that automatic pull now writes nothing and names the file, instead of erasing what it couldn't read. Texts deleted in i1n are still removed, and `i1n pull` and `i1n_pull` work as before (for `arb`, see below).
- Fixed: with `yaml` and `arb`, a `push` that brought a change from the server could rewrite the file with only that namespace.
- `i1n_push` no longer rewrites local files when one of them can't be read, as `i1n push` already did.
- `i1n push --translate` and the MCP tools `i1n_translate` and `i1n_extract_and_translate` now warn about each requested language that won't be translated because the project doesn't have it (or it's over the plan's limit), and suggest the closest code. Before, it was skipped without a word. Valid codes and exit codes don't change.
- The CLI runs on Node.js 18 and 20 again. Every command that talks to the server failed there with "native WebSocket not found", and `init` reported it as "Invalid API key". It no longer depends on `@supabase/supabase-js`.
- `i1n init` says "Invalid API key" only when the server rejects the request; if it can't be reached, it says so.
- `i1n init` without a terminal explains that it needs one instead of printing a stack trace. It still exits 1.
- next-intl with one file per language (`messages/en.json`): `push` and `check` read the keys and `pull` writes them back. Before, `init` detected it and `push` answered "No translation keys found".
- With `sourceLocale` set to `en` (or `en-US`), the generated `i1n.d.ts` includes the variables of each text. Before, `t()` rejected them.
- `i1n init`: choosing "I don't have an API key" now shows the sign-up link and the steps to get one, and lets you paste the key right there. Before, it ended and you had to run `init` again. With a key or an existing config, nothing changes.
- README: links to i1n.ai and sign-up carry `utm_source=github_npm`, and the Enterprise row matches the pricing page.
- `i1n check` runs in CI without `i1n.config.json`: pass `--locales-dir`, `--format` and `--source`. Before, it failed on a clean checkout, because `i1n init` gitignores that file.
- `check` no longer needs `apiKey` or `projectId`, except with `--terminology`.
- When `i1n.config.json` is invalid, `check` names the field instead of saying the file doesn't exist. It never prints the file's values.
- With a valid config, output and exit codes are unchanged.
- `i1n check --terminology` fails when i1n has texts flagged for breaking a terminology rule, and lists key, language and term. It exits 2 if the server can't be asked. It needs your complete `i1n.config.json`, API key included: the three options above don't replace it. It only reads existing flags: saving a rule doesn't re-check saved texts. Off by default: without it, `check` stays offline and behaves as before.

### `i1n push --strategy fail`

Like `abort`, but exits with code 1 on a conflict, so a CI job fails. `abort` and `push` without a strategy still exit 0.

### Flutter: ARB files that `flutter gen-l10n` can build

Only `arb` projects are affected. The keys stored on the server don't change.

- New files are named as Flutter expects: `app_es.arb`, plus `app_es_AR.arb` for a second variant of a language. Earlier versions wrote `app_es_ar.arb`, which `gen-l10n` rejects. `app_es.arb` holds your source locale's variant, else the only variant, else the default one (`es_es`). An `app_es.arb` that already holds another variant keeps it, and the new one gets its own file, such as `app_es_ES.arb`.
- Existing files keep their names and are updated in place, so placeholders and other metadata in your `app_en.arb` stay. A project with only 1.x names keeps that convention.
- `pull` no longer drops keys you haven't pushed yet from ARB files. It removes a key only when it was deleted on the server.
- `pull` now writes server values into your existing Flutter-named files, including `app_en.arb`. Earlier versions wrote a separate `app_en_us.arb`. As with any pull, push your edits first.
- If you have both `app_en.arb` and a file that 1.x added, such as `app_en_us.arb`, the 1.x file still wins for that language: `push` reads it first, and `pull` doesn't write values into `app_en.arb` (it only removes keys deleted on the server). `push` and `pull` tell you how to switch: copy any edit you made in `app_en.arb` into the 1.x file, run `i1n push`, delete it, then run `i1n pull`.
- `pull` lists the files `gen-l10n` rejects. If nothing else reads them: run `i1n push`, delete them, then run `i1n pull`.

## 1.7.1

- `i1n push` no longer crashes without a terminal (CI, `</dev/null`) when translations are missing. It pushes, tells you to run `i1n push --translate`, and exits 0 without translating or spending credits. In a terminal it still asks.
- `push`, `add-language` and the MCP translation tools now warn when AI translations fail, say how many, and how to retry. Exit codes don't change.
- Without a terminal, nothing else is asked or decided for you either:
  - `i1n push` with conflicts and no `--strategy` pushes nothing and tells you to pass `--strategy ours|theirs|abort`. With stdin redirected it used to crash, or take piped input as the answer.
  - `i1n add-language` with piped answers still adds the languages, but no longer translates them or spends credits. It tells you to run `i1n push --translate`.
  - `i1n add-language </dev/null` explains that it needs a terminal instead of printing a stack trace. It still exits 1.

## 1.7.0

If you use `pull` on Android or iOS, read the Android and iOS section before upgrading.

### `i1n check` warns about broken printf placeholders

A translation whose `%s`, `%d`, `%@` or `%1$s` don't match your source language is now reported, in every format. It's a warning: it doesn't change the exit code, so a passing CI keeps passing. Errors are now listed before warnings.

### Android and iOS: `i1n pull` writes to different folders

Only `android-xml` and `apple-strings` projects are affected. Other formats and the keys stored on the server don't change.

**Folder names.** Earlier versions wrote `res/values-es_es/` and `es_es.lproj/`. Android refuses to build with those names, and apps don't use them. `pull` now writes:

| i1n code | Android | iOS |
| --- | --- | --- |
| source language | `values/` | `en.lproj/` (or your existing one) |
| `es_ar` | `values-es-rAR/` | `es-AR.lproj/` |
| `zh_cn` / `zh_tw` | `values-zh-rCN/` / `values-zh-rTW/` | `zh-Hans.lproj/` / `zh-Hant.lproj/` |
| `he_il`, `id_id` | `values-iw-rIL/`, `values-in-rID/` | `he-IL.lproj/`, `id-ID.lproj/` |

A folder you already have for a language (`values-es/`, `fr.lproj/`) is reused.

**What to do.** Run `i1n pull` once, before your next `push`. Check the new folders, then delete the old `values-xx_yy/` or `xx_yy.lproj/` ones. i1n never deletes them; it lists them after each pull. Until you pull, `push` still reads them. If a script of yours renames the old folders, update or remove it.

**Android apostrophes and quotes.** Earlier versions stored `\'` and `\"` on the server with the backslash. Your next `push` sends those values once more without it, and translations among them may be marked as manual edits. Strings entirely in quotes (`\"Hello\"`) keep their backslashes, so the quotes stay visible. The text your app shows doesn't change.

**Your files are edited, not rewritten.** Only the values that changed are replaced and new keys are added at the end. Comments, `translatable="false"`, arrays, colors and attributes stay. Keys deleted on the server are removed by `pull`, unless you edited them since the last sync; entries i1n never synced stay.

**Also fixed**

- Apostrophes and quotes are escaped the way Android expects.
- `push` reads `values/` as your source language instead of always as English, and reads `values-es-rAR/` as `es_ar`.
- Android and iOS projects no longer get an `i1n.d.ts`, and the push state is kept next to `res/`, not inside it.
