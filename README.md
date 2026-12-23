# i1n.ai

**AI localization platform for product and engineering teams.** Alternative to Lokalise, Phrase and Crowdin. Dashboard, CLI and MCP server.

[![npm](https://img.shields.io/npm/v/i1n)](https://www.npmjs.com/package/i1n) [![license](https://img.shields.io/npm/l/i1n)](https://github.com/Pakvothe/i1n-cli/blob/main/LICENSE) [![MCP](https://img.shields.io/badge/MCP-9_tools-amber)](https://i1n.ai) [![Listed on MCP Servers](https://img.shields.io/badge/mcpservers.org-listed-blue)](https://mcpservers.org/servers/pakvothe/i1n-cli) [![Security: DeepSec](https://img.shields.io/badge/security-DeepSec_audited-success)](https://github.com/vercel-labs/deepsec) [![SaaSHub](https://img.shields.io/badge/SaaSHub-approved-blue)](https://www.saashub.com/i1n?utm_source=badge&utm_campaign=badge&utm_content=i1n)

![demo](./demo.gif)

This repo is the open source (MIT) CLI, SDK and MCP server for [i1n.ai](https://i1n.ai/?utm_source=github_npm&utm_medium=readme). Translation files stay in your repo. Your AI agent extracts strings, pushes them, translates them with your terminology rules and pulls typed keys back. Product, ops and content people edit the copy in the dashboard instead of sending you tickets; the next `i1n pull` brings their changes into the repo.

**Free plan** · No credit card · [Sign up](https://dashboard.i1n.ai/login?utm_source=github_npm&utm_medium=readme) · [i1n.ai](https://i1n.ai/?utm_source=github_npm&utm_medium=readme) · [Docs](https://i1n.ai/en/docs/?utm_source=github_npm&utm_medium=readme)

---

## Who it's for

- **Engineers:** keep locale files in git, sync with `i1n push` / `i1n pull`, get typed keys (`i1n.d.ts`) and a CI check that fails on missing keys or broken placeholders.
- **AI agents (Claude Code, Cursor, Windsurf, Codex):** the MCP server exposes the loop as tools, so "internationalize this component" ends with `t('key')` calls and every locale filled in.
- **Product, ops and content teams:** edit copy in every language from the dashboard, with terminology rules, a review queue and roles. A push never silently overwrites their edits (three-way diff).

## The loop

1. **Extract:** the agent finds hardcoded strings and calls `i1n_extract_and_translate`.
2. **Push:** keys go to i1n with a three-way diff, so dashboard edits are preserved.
3. **Translate:** AI translation into 182 languages, with placeholder protection, brand voice and terminology rules.
4. **Pull:** locale files plus generated TypeScript types land back in the repo.
5. **Check:** `i1n check` in [CI](#-i1n-check) catches drift before it ships.

Works with your current library through Bridge Mode (i18next, next-intl, vue-i18n, react-intl). Formats: JSON, ARB, Android XML, iOS .strings, YAML.

In production at [belo](https://belo.app), a LatAm fintech with 3.5M users, where around 30 product and ops people use the dashboard.

---

## 📦 Install

Requires Node.js 18 or later.

```bash
# To use the CLI (global)
npm install -g i1n

# To use the SDK + types (in your app)
npm install i1n

# Local CLI usage (optional)
npm install -D i1n
```

_Supports `npm`, `pnpm`, `yarn`, and `bun`._

---

## 🏁 Quick Start

```bash
# 1. Initialize (auth + auto-detect setup)
i1n init

# 2. Push your translation keys
i1n push

# 3. Pull translations + auto-generated TypeScript types
i1n pull
```

---

## ✨ Key Features & Commands

### 🛠️ `i1n init`

**Interactive setup that prepares your workspace.**

- Authenticates via API key.
- **New?** If you don't have a key yet, the CLI provides clear guidance on how to get started.
- Auto-detects frameworks (Next.js, Vite, Expo, Flutter, Rails, etc.).
- Saves configuration to `i1n.config.json` (automatically ignored via `.gitignore`).
- **AI Orchestration**: Optionally sets up rules for your AI coding tools.

### ⬆️ `i1n push`

**Syncs your local translations to i1n.**

- Detects new keys and source changes.
- **Smart Translate**: Offers to translate missing keys with a cost estimate before proceeding.
- Efficient caching layer — repeated translations cost a fraction of fresh ones.
- **Three-way diff** — push only sends the (key, lang) pairs you actually changed, never overwriting edits made via the dashboard or by other teammates. See [Team workflow](#-team-workflow) for the full conflict model.

**Flags:**

- `--translate [langs]` — trigger AI translation after push (e.g. `--translate es,fr,ja`)
- `--strategy <mode>` — how to handle real conflicts: `interactive` (default in TTY), `ours`, `theirs`, `abort`, `fail`
- `--force` — shorthand for `--strategy ours` (overwrite the server with your local values; destructive)

### ⬇️ `i1n pull`

**Downloads translations and generates type-safe IDs.**

- Updates local locale files in your configured format.
- Generates `i1n.d.ts` for full IDE autocomplete.

### 📊 `i1n limits`

**Real-time usage tracking.**

- View your current plan and credit usage.
- Monitor active language slots and available capacity.

### ✅ `i1n check`

**Catch broken translations before they ship. Built for CI.**

- Detects missing keys per language, **broken interpolation placeholders** (`{{count}}` lost in translation), empty values, and malformed files.
- Understands ICU `plural`, `selectordinal` and `select`: each language can use its own plural categories, while arguments, select keys, `=N` values, `#` and the variables inside each branch must survive translation.
- `--min-coverage 95` fails the build when translation coverage drops below your threshold.
- `--json` for tooling. Exit codes: `0` clean, `1` errors found, `2` config problem.
- Offline by default — no API calls, no API key, no project ID. Only [`--terminology`](#fail-on-terminology-violations) needs them.

`i1n init` adds `i1n.config.json` to `.gitignore` because it holds your API key, so a CI checkout doesn't have it. Pass the three settings `check` needs as options:

```yaml
# .github/workflows/ci.yml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 22
- name: Validate translations
  run: npx i1n check --locales-dir locales --format nested-json --source en --min-coverage 95
```

| Option | What to pass |
| --- | --- |
| `--locales-dir` | The folder with your locale files |
| `--format` | `nested-json`, `flat-json`, `arb`, `yaml`, `android-xml`, `apple-strings` or `typescript` |
| `--source` | Your source language, spelled as your files name it (`en`, `en_us`) |

Where `i1n.config.json` exists, `check` reads it and you need no options. An option you pass wins over the file.

#### GitHub Action

_Available from the next release._ Shows the problems as annotations on the pull request and in the job summary. No account, API key or token.

```yaml
# .github/workflows/translations.yml
name: Translations
on: pull_request
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Pakvothe/i1n-cli@v1.8.0
        with:
          locales-dir: locales
          format: nested-json
          source: en
```

`version` picks the CLI version (default `latest`). `fail-on-error: "false"` reports errors without failing the job; a check that can't run fails either way. Missing translations are warnings, broken placeholders and unreadable files are errors. Linux and macOS runners.

#### Fail on terminology violations

`i1n check --terminology` also asks i1n for the texts it has flagged for breaking a terminology rule, lists each key, language and term, and exits `1` if there are any. It needs network access and your project's complete `i1n.config.json`, **API key included**. `--locales-dir`, `--format` and `--source` don't replace it, so in CI restore that file from a secret before this step. If i1n can't be asked, it exits `2` instead of passing.

It reads existing flags, so know what it doesn't see:

- Saving or changing a rule doesn't re-check texts that are already saved. A text is checked when it's pushed, translated or edited.
- Rules with a "when" condition count only after the term has been judged as a violation.
- It reports what's saved in i1n, not edits in your local files that you haven't pushed.
- A flagged text stops counting once the term is gone from it, or the rule is removed.

### 🧠 `i1n setup-ai`

**Turns your IDE into a localization expert.**

- Generates project-specific rules for **Cursor (`.mdc`)**, **Claude Code (`CLAUDE.md`)**, **Windsurf**, and more.
- Ensures AI agents follow your naming conventions, file structure, and brand voice.

### 🔌 `i1n mcp`

**MCP server for AI coding assistants.**

Starts a [Model Context Protocol](https://modelcontextprotocol.io) server that lets Cursor, Claude Code, Windsurf, and other AI assistants execute i1n commands directly from your IDE.

```bash
# Add to Claude Code
claude mcp add i1n -- npx -y i1n mcp

# Or add to .mcp.json / cursor config
```

```json
{
  "mcpServers": {
    "i1n": {
      "command": "npx",
      "args": ["-y", "i1n", "mcp"]
    }
  }
}
```

**9 tools available:**

| Tool | Description |
| ---- | ----------- |
| `i1n_status` | Get project status, plan, limits, and active languages |
| `i1n_check` | Validate locale files offline: missing keys, broken placeholders, coverage |
| `i1n_push` | Push local translation files with three-way diff (preserves server-side edits, aborts on conflict so the agent can resolve) |
| `i1n_pull` | Pull translations and generate type-safe TypeScript definitions |
| `i1n_translate` | Translate keys to specified languages using AI |
| `i1n_add_language` | Add new languages with optional auto-translation |
| `i1n_extract_and_translate` | Extract strings from code, push as keys, translate to all languages |
| `i1n_search` | Search existing translation keys by name or value |
| `i1n_setup_bridge` | Detect your i18n library (i18next, vue-i18n, next-intl, etc.) and wire up i1n bridge mode end-to-end |

**Example:** tell your AI agent "internationalize this component":

1. The agent reads your file and identifies hardcoded strings
2. It calls `i1n_extract_and_translate` with the extracted strings
3. i1n pushes the keys, translates to all active languages, generates types
4. The agent rewrites your component with `t('key')` calls


---

## 🤝 Agent skill

A skill for coding agents: it checks translation files (no account) and internationalizes a component, asking before anything is uploaded or spends credits.

```bash
npx skills add Pakvothe/i1n-cli
```

As a Claude Code plugin:

```
/plugin marketplace add Pakvothe/i1n-cli
/plugin install i1n@i1n
```

---

## 👥 Team workflow

i1n is designed for teams where multiple people edit translations in parallel — devs in different branches, copywriters in the dashboard, AI agents via MCP. `i1n push` is safe to run without worrying that your local working tree might pulverize someone else's edits.

### How push decides what to send

Before every push, the CLI:

1. Reads your local locale files (`L`).
2. Asks the server which keys exist and when each was last modified (cheap metadata-only call, ~50× smaller than a full pull).
3. If anything moved on the server since your last sync, fetches the full server state (`S`).
4. Computes a three-way diff per `(namespace, key, lang)` against the last baseline you synced (`P`, stored in `locales/.i1n-push-state.json`).

For each `(key, lang)` the diff places it in one of these buckets:

| Local | Server | Baseline | Action |
| --- | --- | --- | --- |
| `==` server | — | — | unchanged, skip |
| `==` baseline | changed | — | **server-only** — auto-pull into your locale files |
| changed | `==` baseline | — | **local edit** — push it |
| changed | changed | both moved | **conflict** — resolve interactively |
| missing | present | present in baseline | warn, don't propagate (no delete verb) |

Only the languages that genuinely changed locally are sent. Languages you didn't touch are not in the payload, so the server's per-language merge preserves them. No more "my push silently overwrote yield_rate that I never even opened".

### When there's a real conflict

A real conflict means **you and someone else both edited the same `(key, lang)` to different values** since the last sync. The CLI shows each one and asks you to pick:

```
Conflict 1/3: common.greeting [en_us]

  › Keep local: "Hello there"
    Accept server: "Hi"
    Abort push
```

- **Local** → push your value, overwrite the server.
- **Server** → discard your local, auto-pull the server's value into your file.
- **Abort** → exit; nothing is pushed.

For batch / CI / non-interactive environments, pass a strategy:

```bash
i1n push --strategy theirs   # accept all server values, push nothing for conflicts
i1n push --strategy ours     # local wins (alias: --force)
i1n push --strategy abort    # stop on any conflict (exit code 0)
i1n push --strategy fail     # stop on any conflict and exit with code 1, so CI fails
```

In non-TTY contexts (e.g. CI without a strategy flag), push aborts with a diff of the conflicts so you can resolve in code.

Without a terminal, `push` doesn't ask to translate missing strings either: it uploads, exits 0 and spends no credits. Pass `--translate` to translate from CI.

### Auto-pulling server-only changes

If a teammate or someone in the dashboard updated a key you never touched, the server's value is automatically written into your local file at push time and your `i1n.d.ts` is regenerated if needed. Your working tree ends up reflecting reality — your `git diff` will show the bring-in so you can commit it alongside your own changes.

### MCP push (AI agents)

The MCP `i1n_push` tool runs the same diff but defaults to **abort on conflict** because an AI agent should not silently pick a winner. Conflicts are reported in the response so the agent can decide to pull, ask you, or resolve manually before retrying.

### Fresh checkouts

`locales/.i1n-push-state.json` is gitignored by design — it's working-tree state, like `.git/index`. On a fresh clone or new branch where the file doesn't exist, the baseline is synthesized from the server. Any local divergence from the server is then treated as a conflict (the CLI can't tell whether you edited locally or have stale data). Run `i1n pull` first if you just cloned and want to bring everything in cleanly.

---

## 📁 Supported Formats

| Format            | Frameworks                   | File Sample           |
| ----------------- | ---------------------------- | --------------------- |
| **Nested JSON**   | i18next, next-intl, vue-i18n | `en/common.json`      |
| **Flat JSON**     | React Native, Generic        | `locales/en.json`     |
| **ARB**           | Flutter / Dart               | `app_en.arb`          |
| **YAML**          | Ruby on Rails                | `en.yml`              |
| **Android XML**   | Native Android               | `strings.xml`         |
| **Apple Strings** | iOS / macOS                  | `Localizable.strings` |
| **TypeScript**    | Type-safe JSON               | `locales/en.ts`       |

Nested JSON also reads one file per language (`messages/en.json`, the next-intl quick start layout) when the folder has no language subfolders. Each top-level object is a namespace; loose strings go under `common`.

**ARB file names:** `i1n pull` updates the files you already have. New ones are named as `flutter gen-l10n` expects: `app_es.arb`, plus `app_es_AR.arb` for a second variant of the same language. A file keeps its variant when you add another one. If a file added by i1n 1.x (`app_en_us.arb`) sits next to `app_en.arb`, the 1.x file wins until you delete it.

**Android plurals and arrays:** each `<plurals>` item is synced as its own key (`msgs_one`, `msgs_other`) and written back as `<plurals>`, as long as one of your local `strings.xml` files declares it. Arrays (`<string-array>`, `<integer-array>`, `<array>`) are not synced or translated: `i1n pull` leaves them as they are in each file.

---

## 🧩 SDK Usage

The `i1n` package includes a runtime SDK for web and mobile JS/TS projects. You can use it in two ways:

### Standalone Mode — Replace your i18n library

Use the i1n native engine directly. No external dependencies needed.

```typescript
import { init, t, setLocale } from "i1n";

// Load your translation resources
init({
  locale: "en_us",
  resources: {
    en_us: {
      auth: { login: "Login", title: "Welcome back, {user}" },
      items_one: "One item",
      items_other: "{count} items",
    },
    es_es: {
      auth: { login: "Entrar", title: "Bienvenido de nuevo, {user}" },
      items_one: "Un elemento",
      items_other: "{count} elementos",
    },
  },
});

// Autocomplete and type-safety work out of the box after 'i1n pull'
t("auth.login"); // "Login"

// Support for default values (useful during development)
t("new.key", { defaultValue: "Coming soon..." }); // "Coming soon..."

// Variables & Plurals
t("auth.title", { user: "Fran" }); // "Welcome back, Fran"
t("items", { count: 5 }); // "5 items"

// Switch language at runtime
setLocale("es_es");
t("auth.login"); // "Entrar"
```

**Key resolution** works with both nested and flat structures automatically — use whatever format your project prefers.

### Bridge Mode — Keep your library, add type safety

Already using i18next, vue-i18n, or react-intl? Connect it to i1n with one line and get full autocompletion.

```typescript
import i18next from "i18next";
import { registerI1n, t } from "i1n";

// Set up i18next as usual
await i18next.init({
  lng: "en",
  resources: {
    /* ... */
  },
});

// Connect to i1n — one line
registerI1n((key, params) => i18next.t(key, params));

// Now t() uses i18next under the hood, but with strict type checking
t("common.greeting", { name: "World" }); // Powered by i18next, typed by i1n
```

Works with any library:

- **vue-i18n**: `registerI1n((key, params) => i18n.global.t(key, params))`
- **react-intl**: `registerI1n((key, params) => intl.formatMessage({ id: key }, params))`
- **Custom**: `registerI1n((key) => myLookup(key))`

### Pluralization

Define plural variants with `_zero`, `_one`, `_other` suffixes:

```typescript
// In your translation files:
// "items_zero": "No items"
// "items_one": "One item"
// "items_other": "{count} items"

t("items", { count: 0 }); // "No items"
t("items", { count: 1 }); // "One item"
t("items", { count: 5 }); // "5 items"
```

ICU messages (`{n, plural, one {# item} other {# items}}`) get typed arguments too, but the built-in `t()` doesn't format them: connect a library that does, such as react-intl, through [bridge mode](#bridge-mode--keep-your-library-add-type-safety).

### Interpolation

Three syntaxes supported universally: `{var}`, `{{var}}`, `%{var}`

### JavaScript (without TypeScript)

The SDK works in plain JS — you just don't get autocompletion:

```javascript
import { init, t } from "i1n";
init({ locale: "en_us", resources: { en_us: { greeting: "Hello {name}" } } });
t("greeting", { name: "World" }); // "Hello World"
```

### ⚛️ React / Preact Integration

For a "plug and play" experience, use this minimalist provider pattern.

```tsx
import { createContext, useContext, useState, useEffect } from "react";
import { init, t, getLocale, setLocale as sdkSetLocale } from "i1n";

// 1. Initialize with wordings
// (In a real app, you'd probably import these from your locales folder)
init({
  locale: "en_us",
  resources: {
    /* ... */
  },
});

const STORAGE_KEY = "i1n-locale";
const I1nContext = createContext({
  locale: "en_us",
  setLocale: (l: string) => {},
});

// 2. Persistent Provider
export function I1nProvider({ children, defaultLocale = "en_us" }) {
  const [locale, setLocaleState] = useState(() => {
    return localStorage.getItem(STORAGE_KEY) || defaultLocale;
  });

  // Keep SDK in sync
  useEffect(() => {
    sdkSetLocale(locale);
  }, [locale]);

  const setLocale = (newLocale: string) => {
    localStorage.setItem(STORAGE_KEY, newLocale);
    setLocaleState(newLocale);
  };

  return (
    <I1nContext.Provider value={{ locale, setLocale }}>
      {children}
    </I1nContext.Provider>
  );
}

// 3. Simple Hook
export const useI1n = () => ({ t, ...useContext(I1nContext) });
```

Usage:

```tsx
const { t, setLocale } = useI1n();

return (
  <div>
    <h1>{t("auth.title", { user: "Fran" })}</h1>
    <button onClick={() => setLocale("es_es")}>Español</button>
  </div>
);
```

### Non-JS Platforms

Flutter, Android, and iOS projects don't use the SDK. They use the translation files (`.arb`, `.xml`, `.strings`) generated by `i1n pull` with their native localization systems.

On Android and iOS, `pull` writes to the platform's folder names (`values-es-rAR/`, `es-AR.lproj/`, the source language in `values/`), reuses the folders you already have, and only changes the values that differ. See the [changelog](CHANGELOG.md) if you are upgrading.

---

## 🛡️ Developer Experience

### 🔒 Privacy & Security

- **Auto-Ignore**: `i1n init` automatically adds sensitive config files to your `.gitignore`.
- **Secret Management**: API keys are only stored locally and never committed to version control.
- **Encrypted Transmission**: All sync operations happen over secure HTTPS channels.

### 🔒 Zero-Config Type Safety (TypeScript)

The CLI generates a lightweight declaration file (`i1n.d.ts`) that automatically augments the `i1n` package with your project's specific keys.

1. **Pull**: Run `i1n pull`. The CLI generates `locales/i1n.d.ts` and **automatically updates** your `tsconfig.json` so your IDE finds them immediately.
2. **Usage**: Import `t` from `i1n` and get full autocomplete + compile-time checking. No manual path mapping required.

```typescript
import { t } from "i1n";

// Full autocomplete & compile-time checking
t("auth.login.title");

// ERROR: Argument of type '"auth.login.titlse"' is not assignable...
t("auth.login.titlse");

// Dynamic strings still pass through — useful for `t(item.name)`,
// runtime-built keys, etc.
declare const dynamicKey: string;
t(dynamicKey);
```

> Strict literal checking landed in `1.3.0`: passing a hard-coded string that
> isn't in `I1nKeys` is now a TypeScript error (no more silent
> `[i1n] Missing translation` warnings at runtime). Variables typed as
> `string` keep working without casts.

---

## 💳 Pricing

| Plan | Price | Keys (shared pool) | Languages | AI translations/mo |
|------|-------|--------------------|-----------|--------------------|
| **Starter** | $0 | 200 | 2 | 2,000 |
| **Pro** | $29/mo | 2,000 | 3 | 10,000 |
| **Business** | $99/mo | 8,000 | 6 | 30,000 |
| **Enterprise** | From $399/mo | Custom | 182 (all) | Custom |

CLI, SDK, and MCP server are free on every plan. No credit card required for Starter.
Priced per organization, not per processed word. Unlimited viewers on every plan.

Pro lifetime from $199, [only for the first 200 users](https://i1n.ai/en/pricing/?utm_source=github_npm&utm_medium=readme).

---

## 📄 License

MIT — © 2026 i1n.ai
