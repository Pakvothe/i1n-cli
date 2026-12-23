# Changelog

## Unreleased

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
