---
name: i1n-localization
description: Check translation files for missing keys, empty values and broken placeholders (no account needed), or move a UI component's hardcoded text into translation files, optionally translating it with i1n. Use when asked to check or review translations or locale files, to add translation checks to CI, to internationalize or localize a component, screen or app, or when a project has an i1n.config.json.
license: MIT
---

# Localization with i1n

[i1n](https://i1n.ai) is a paid localization service (with a free tier) and a CLI, published on npm as `i1n`. This skill covers two jobs:

1. **Check translation files.** Runs on the local machine, no account.
2. **Internationalize a component.** Needs no account unless the user wants i1n to store and translate the strings.

Use what the project and the user already chose. If they use another i18n library or translation platform, keep it. Commands below use `npx`; `bunx` or `pnpm dlx` work the same way.

## When i1n is not needed

Say so, and do the task without it, when:

- The app ships one language. Externalizing strings may still be worth it, a service is not.
- There are a few strings and one or two target languages: translating them in the project's own files is enough.
- The project already syncs with another translation platform.
- The strings may not leave the machine (`push` and translation send them to i1n's servers and an AI provider, along with the git name and email for the project's audit log).

## Job 1: check translation files

`i1n check` reads local files and calls no server. It reports missing and empty translations, placeholders that differ from the source language (`{name}`, `{{name}}`, `%s`, ICU) and files that do not parse.

The command insists on an `i1n.config.json`. **If the project has one**, run `npx -y i1n@1 check --json` at the project root.

**If it has none**, do not create one in the project. Check a copy in a temporary directory, with placeholder credentials that are never sent anywhere:

```bash
d=$(mktemp -d)
cp -R locales "$d/locales"   # the project's locale directory
cat > "$d/i1n.config.json" <<'EOF'
{
  "apiKey": "i1n_00000000000000000000000000000000",
  "projectId": "00000000-0000-4000-8000-000000000000",
  "localesDir": "locales",
  "sourceLocale": "en",
  "format": "nested-json",
  "framework": "generic"
}
EOF
(cd "$d" && npx -y i1n@1 check --json)
```

The temporary directory holds only the copy and the placeholder config; delete it when you are done (file by file if recursive delete is refused). If your environment refuses the heredoc, write the same file with your editing tool; if it refuses that too, tell the user the check could not run and why.

Set `sourceLocale` to the source language exactly as its folder or file is named, and `format` to the one that matches:

| `format` | Layout inside the locale directory |
| --- | --- |
| `nested-json`, `flat-json` | `en/common.json` |
| `arb` | `app_en.arb` |
| `yaml` | `en.yml`, with `en:` as the root key |
| `android-xml` | `values/strings.xml`, `values-es/strings.xml` (`sourceLocale` `en`) |
| `apple-strings` | `en.lproj/Localizable.strings` |

One JSON file per language (`messages/en.json`, common with next-intl and vue-i18n) is not read directly. In the script above, replace the `cp -R` line with this loop (in the report, namespace `_file` then means `messages/<lang>.json`):

```bash
for f in messages/*.json; do
  l=$(basename "$f" .json)
  mkdir -p "$d/locales/$l" && cp "$f" "$d/locales/$l/_file.json"
done
```

Reading the result:

- Exit code `1` means errors, `2` means the config or the files were not found. **Missing translations are only warnings and exit `0`**: add `--min-coverage 100` to fail on them.
- A lost printf placeholder (`%s`, `%@`, `%1$s`) is also only a warning. Read the warnings, not just the exit code.
- Compare `languages` in the report with the folders on disk. A folder is skipped silently unless it looks like `en`, `en_US` or `zh-Hans` (`es-419` is skipped); rename it in the copy and check again.
- Arrays in JSON are not checked.
- `check` does not judge wording and does not find hardcoded text in the code. For a review of the translations themselves, also read them next to the source: meaning, tone, plurals, text too long for its place. Report those as your own judgement, apart from what the tool found.

Report the findings first. Edit translation files only if asked to fix them.

**In CI**, run the same steps in a job; no secret is needed. Add the workflow only if the user asked for it. Compared with writing a script for the project, there is nothing to maintain: `check` already compares placeholders and ICU plural and select forms, reads the layouts above and fails below `--min-coverage`. A rule it does not cover (banned words, length limits) still needs its own script or review.

## Job 2: internationalize a component

### Always (no account)

1. Find what the project uses: the i18n library, the locale files, the key naming. If it has no i18n library, propose one that fits the framework and **ask before adding a dependency**.
2. List the user-facing strings in the component, including `alt`, `aria-label`, `title`, placeholders and error messages. Leave log messages, identifiers and test ids.
3. Search the source-language file for existing keys before adding new ones.
4. Add the keys to the source-language file and replace the strings with calls in the project's own style. Use the library's interpolation and plural forms; do not join sentence fragments.
5. Fill in the other languages yourself, or leave them for i1n (below): i1n does not translate over text that is already there. Say which you did and that machine translations deserve a human read; if you left keys untranslated, say that the app lacks them until translated.
6. Run job 1 and the project's build or tests.

### With i1n (only if the user wants it)

Ask first, even if the request already names i1n: say that it needs an account on i1n.ai, that it uploads the strings, and that translating spends credits from their plan. If `i1n.config.json` already exists, run steps 1 and 2 below first, so one question covers it all.

**Words to avoid in a language or market.** i1n has terminology rules per language, set in the dashboard: they go to the AI with every translation, and translations that use a listed term are flagged for review. Up to 5 terms per language on the Starter and Pro plans, 100 plus instructions on Business and Enterprise. `check` does not test them.

**Credentials.** Never ask the user to paste the API key into the chat, and do not print `i1n.config.json`. If the file is missing, ask them to run `npx -y i1n@1 init` in their own terminal: it asks for the key there, writes the file and adds it to `.gitignore`. It also offers to pull translations and to write AI assistant rules; they can answer no to both. Then confirm the file exists before going on.

**Language codes.** i1n names languages `en_us`, `es_es`, `pt_br`, and a project keeps only the languages that are active in it: `push` drops values in any other language, and `--translate` ignores it. Folders named `en` and `es` are a trap: a short code is matched to the first variant i1n lists, and `pull` then writes `en_us/` and `es_es/` beside the old folders, which the app does not read. The next push mixes both, so an old copy can overwrite a new edit. Unless the project already uses i1n's codes, keep the app's files as they are and use a separate exchange directory named with i1n's codes.

**Steps,** once `i1n.config.json` exists:

1. `npx -y i1n@1 limits` shows the plan, the keys and credits used out of its totals, the language slots and the active language codes (`Active:`). It changes nothing.
2. Compare `Active:` with the source language and every target language. **If one is missing, stop before pushing**: say that adding it takes a language slot and ask. With their yes, they run `npx -y i1n@1 add-language` in their own terminal (it needs one) or add it in the dashboard. If `add-language` offers to translate, they answer no: that comes after the push. Run `limits` again and use the exact codes it lists. Without their yes, leave that language out and say so.
3. Set up the exchange directory, if the project needs one:
   - Layout: `i1n-locales/en_us/common.json`, `i1n-locales/es_es/common.json`, and so on, with the codes from `limits` (`messages/en.json` goes to `i1n-locales/en_us/common.json`). Copy the existing translations too.
   - Add `i1n-locales/` to `.gitignore`.
   - Tell the user, then change only `localesDir` and `sourceLocale` (the source language's i1n code), without printing the config. If you cannot run this, ask them to edit those two lines:

     ```bash
     node -e 'const fs=require("fs"),f="i1n.config.json",c=JSON.parse(fs.readFileSync(f));c.localesDir="i1n-locales";c.sourceLocale="en_us";fs.writeFileSync(f,JSON.stringify(c,null,2))'
     ```

   On a later round the app's files are still the ones people edit: copy the new and changed strings into the exchange directory before pushing.
4. Start from a clean git tree (ask the user to commit your edits, `.gitignore` included, or to let you; the same before each later round), so every change the CLI makes can be seen and undone: `push` and `pull` write locale files and a `.i1n-push-state.json`; `pull` and `push --translate` also write `i1n.d.ts` and may edit `tsconfig.json` or `jsconfig.json` (revert that edit if you use an exchange directory).
5. **Ask before pushing**, unless their yes already covers uploading these strings: it creates keys in their i1n project.
6. `npx -y i1n@1 push` uploads the strings. Without a terminal it does not translate: it prints the estimated cost and stops.
7. Show the user that estimate and the target languages (the estimate does not name them), and **wait for a yes**. When a source string changes, `--translate` redoes the translations i1n made; ones written or edited by hand are kept, so check those yourself.
8. `npx -y i1n@1 push --translate es_es,fr_fr` spends the credits without asking again. Always name the languages; `--translate` alone means all of them.
9. If translations are still processing, `npx -y i1n@1 pull` later.
10. Read the translated text before using it. With an exchange directory it is in `i1n-locales/es_es/`, not in the app's `es/`: copy the new and changed strings to the app's files, with your editing tool. Do not replace whole files: arrays and non-string values do not survive the round trip.
11. Run job 1 again **on the app's own files**. After an exchange directory, the project's config points at the wrong folder: use the temporary copy and placeholder config, as for a project that has none, with `sourceLocale` as the app names it (`en`).

Read the output, not only the exit code: a push that stops on a limit or a conflict can still exit `0`. A warning that translations were ignored for the plan's language limit also appears for a language that was never activated (step 2). On conflicts, show them and let the user choose `--strategy ours` or `--strategy theirs`. Never pass `--force` or a strategy on your own.
