/**
 * ICU MessageFormat plural / selectordinal / select support.
 *
 * The parser is the one the i1n dashboard and its AI translation use
 * (supabase/functions/_shared/icu.ts). Anything that isn't a well-formed ICU
 * message parses to null and callers keep their plain `{variable}` handling.
 */

import { PERCENT_VARIABLE } from "./variables.js";

type IcuType = "plural" | "selectordinal" | "select";

interface IcuArg {
  /** Position just past the closing brace. */
  end: number;
  name: string;
  type: IcuType;
  /** How the argument is written, without branches: `{n, plural, offset:1}`. */
  id: string;
  branches: IcuBranch[];
}

interface IcuBranch {
  key: string;
  message: IcuMessage;
}

interface IcuMessage {
  /** Position of the brace that closes this message, or the end of the text. */
  end: number;
  /** Plain variables at this level without delimiters: `x`, `x, number`. */
  vars: string[];
  /** `#` appears at this level. */
  hash: boolean;
  args: IcuArg[];
}

const ARG_HEAD =
  /\{\s*([^\s{},]+)\s*,\s*(plural|selectordinal|select)\s*,\s*(?:offset:\s*(\d+)\s*)?/y;
const BRANCH_HEAD = /\s*([^\s{}]+)\s*\{/y;
const ARG_CLOSE = /\s*\}/y;
const PLAIN_VARIABLE = new RegExp(
  `\\{\\{([^}]+)\\}\\}|${PERCENT_VARIABLE.source}|\\{([^{}]+)\\}`,
  "y",
);
const PERCENT_VARIABLE_HERE = new RegExp(PERCENT_VARIABLE.source, "y");
/** '{ and '} open a quoted literal ('' inside it is an apostrophe); '#' is a literal #. */
const QUOTED = /'[{}](?:[^']|'')*'|'#+'/y;
const PLURAL_KEY = /^(?:zero|one|two|few|many|other|=\d+)$/;
const MAX_DEPTH = 8;

function matchAt(re: RegExp, text: string, pos: number): RegExpExecArray | null {
  re.lastIndex = pos;
  return re.exec(text);
}

function parseArg(text: string, start: number, depth: number): IcuArg | null {
  const head = matchAt(ARG_HEAD, text, start);
  if (!head) return null;

  const [, name, type, offset] = head;
  const branches: IcuBranch[] = [];
  let pos = start + head[0].length;
  let close = matchAt(ARG_CLOSE, text, pos);

  while (!close) {
    const branch = matchAt(BRANCH_HEAD, text, pos);
    if (!branch) return null;

    const key = branch[1];
    if ((type !== "select" && !PLURAL_KEY.test(key)) || branches.some(b => b.key === key)) {
      return null;
    }
    const message = parseMessage(text, pos + branch[0].length, depth + 1);
    if (!message || text[message.end] !== "}") return null;

    branches.push({ key, message });
    pos = message.end + 1;
    close = matchAt(ARG_CLOSE, text, pos);
  }
  if (!branches.some(b => b.key === "other")) return null;

  return {
    end: pos + close[0].length,
    name,
    type: type as IcuType,
    id: `{${name}, ${type}${offset ? `, offset:${offset}` : ""}}`,
    branches,
  };
}

/** Parses up to the end of the text or the brace that closes this message. */
function parseMessage(text: string, start: number, depth: number): IcuMessage | null {
  if (depth > MAX_DEPTH) return null;

  const message: IcuMessage = { end: start, vars: [], hash: false, args: [] };
  let pos = start;
  while (pos < text.length && text[pos] !== "}") {
    const ch = text[pos];
    if (ch === "'") {
      pos += matchAt(QUOTED, text, pos)?.[0].length ?? 1;
    } else if (ch === "{" || matchAt(PERCENT_VARIABLE_HERE, text, pos)) {
      const arg = parseArg(text, pos, depth);
      if (arg) {
        message.args.push(arg);
        pos = arg.end;
        continue;
      }
      const variable = matchAt(PLAIN_VARIABLE, text, pos);
      if (!variable) return null;

      const name = variable[1] ?? variable[2] ?? variable[3];
      message.vars.push(name.split(",").map(part => part.trim()).join(", "));
      pos += variable[0].length;
    } else {
      if (ch === "#") message.hash = true;
      pos++;
    }
  }
  message.end = pos;
  return message;
}

function parseText(text: string): IcuMessage | null {
  const message = parseMessage(text, 0, 0);
  return message?.end === text.length ? message : null;
}

/** The parsed message, or null when it has no (well-formed) ICU arguments. */
function parseIcu(text: string): IcuMessage | null {
  // Cheap exit: nearly every string takes it.
  if (!/,\s*(?:plural|select)/.test(text)) return null;

  const message = parseText(text);
  return message && message.args.length > 0 ? message : null;
}

/** Every argument of the message, including the ones nested in branches. */
function allArgs(message: IcuMessage): IcuArg[] {
  return message.args.flatMap(arg => [arg, ...arg.branches.flatMap(b => allArgs(b.message))]);
}

// ─── Types ───────────────────────────────────────────────────────────

const FORMAT_TYPES: Record<string, string> = {
  number: "number",
  date: "Date | number",
  time: "Date | number",
};

/**
 * TypeScript type of each argument an ICU message takes, by name. Null when
 * the text isn't an ICU message.
 */
export function icuArgumentTypes(text: string): Map<string, string> | null {
  const root = parseIcu(text);
  if (!root) return null;

  const types = new Map<string, string>();
  const add = (name: string, type: string) => {
    // The same argument can also appear as plain {n}: the specific type wins.
    if (!types.has(name) || types.get(name) === "string") types.set(name, type);
  };
  const walk = (message: IcuMessage) => {
    for (const variable of message.vars) {
      const [name, format] = variable.split(", ");
      add(name, FORMAT_TYPES[format] ?? "string");
    }
    for (const arg of message.args) {
      add(arg.name, arg.type === "select" ? "string" : "number");
      for (const branch of arg.branches) walk(branch.message);
    }
  };
  walk(root);
  return types;
}

// ─── Comparison ──────────────────────────────────────────────────────

/** Which branch each argument takes, by argument id. */
type Choice = Map<string, string>;

/** Keeps messages with many arguments from exploding; real ones have a few. */
const MAX_CHOICES = 256;

function allChoices(options: Map<string, string[]>): Choice[] {
  let choices: Choice[] = [new Map()];
  for (const [id, keys] of options) {
    choices = choices
      .flatMap(choice => keys.map(key => new Map(choice).set(id, key)))
      .slice(0, MAX_CHOICES);
  }
  return choices;
}

/** Variables the reader sees for a choice; `#` counts as its plural argument. */
function shownVars(
  message: IcuMessage,
  choice: Choice,
  number?: string,
  shown = new Set<string>(),
): Set<string> {
  for (const variable of message.vars) shown.add(variable);
  if (message.hash && number !== undefined) shown.add(number);
  for (const arg of message.args) {
    const branch =
      arg.branches.find(b => b.key === choice.get(arg.id)) ??
      arg.branches.find(b => b.key === "other")!;
    shownVars(branch.message, choice, arg.type === "select" ? number : arg.name, shown);
  }
  return shown;
}

/**
 * Whether a plural category stands for more than one number in a language:
 * Russian `one` is also 21 and 31, so it has to print the number. Zero doesn't
 * count (French `one` covers 0 and 1 and "un compte" is fine for both).
 */
function coversSeveralNumbers(lang: string, type: IcuType, category: string): boolean {
  try {
    const locale = lang.replace(/_/g, "-");
    // An unknown locale would silently use the rules of the machine's language.
    if (Intl.PluralRules.supportedLocalesOf(locale).length === 0) return false;

    const rules = new Intl.PluralRules(locale, {
      type: type === "selectordinal" ? "ordinal" : "cardinal",
    });
    let count = 0;
    for (let n = 1; n <= 200 && count < 2; n++) {
      if (rules.select(n) === category) count++;
    }
    return count > 1;
  } catch {
    return false;
  }
}

/** Arguments and the keys every language must keep: select keys and =N. */
function fixedSyntax(args: IcuArg[], otherIds: Set<string>): string[] {
  const syntax = new Set<string>();
  for (const { id, type, branches } of args) {
    syntax.add(id);
    if (!otherIds.has(id)) continue; // the whole argument is reported, not its keys
    for (const { key } of branches) {
      if (type === "select" || key.startsWith("=")) syntax.add(`${id} ${key}`);
    }
  }
  return [...syntax];
}

export interface IcuDifferences {
  missing: string[];
  unexpected: string[];
}

/**
 * What a translation lost or added compared to its ICU source. Plural
 * categories may differ, since each language has its own; what must match is
 * the arguments, select keys, =N values and the variables shown whichever
 * branch is taken (so they can move in or out of the branches).
 *
 * Null when the source isn't an ICU message, "invalid" when the translation
 * can't be parsed.
 */
export function compareIcu(
  source: string,
  translated: string,
  lang: string,
): IcuDifferences | "invalid" | null {
  const from = parseIcu(source);
  if (!from) return null;
  const to = parseText(translated);
  if (!to) return "invalid";

  const fromArgs = allArgs(from);
  const toArgs = allArgs(to);
  const fromSyntax = fixedSyntax(fromArgs, new Set(toArgs.map(a => a.id)));
  const toSyntax = fixedSyntax(toArgs, new Set(fromArgs.map(a => a.id)));

  // Every combination of branches the translation can take.
  const keys = new Map<string, string[]>();
  for (const arg of toArgs) {
    const known = keys.get(arg.id) ?? [];
    keys.set(arg.id, [...new Set([...known, ...arg.branches.map(b => b.key)])]);
  }
  const plurals = new Map(toArgs.filter(a => a.type !== "select").map(a => [a.id, a]));
  const pluralNames = new Set([...plurals.values()].map(a => a.name));

  const several = new Map<string, boolean>();
  const mustShowNumber = ({ id, type }: IcuArg, key: string): boolean => {
    if (key === "other") return true;
    const cacheKey = `${id} ${key}`;
    if (!several.has(cacheKey)) several.set(cacheKey, coversSeveralNumbers(lang, type, key));
    return several.get(cacheKey)!;
  };

  const choices = allChoices(keys);
  const missingIn = new Map<string, Choice[]>();
  const unexpectedIn = new Map<string, Choice[]>();

  for (const choice of choices) {
    const shown = shownVars(to, choice);
    // "one {an account}" is fine when the category stands for a single number.
    const optional = new Set(
      [...plurals.values()]
        .filter(arg => !mustShowNumber(arg, choice.get(arg.id)!))
        .map(arg => arg.name),
    );

    // A plural branch may follow the source's same category or its `other`,
    // the only one that covers the categories the source doesn't have.
    const sourceKeys = new Map(
      [...choice].map(([id, key]) => [id, plurals.has(id) ? [...new Set([key, "other"])] : [key]]),
    );
    const candidates = allChoices(sourceKeys).map(sourceChoice => {
      const expected = shownVars(from, sourceChoice);
      return {
        missing: [...expected].filter(v => !shown.has(v) && !optional.has(v)),
        unexpected: [...shown].filter(v => !expected.has(v) && !pluralNames.has(v)),
      };
    });
    if (candidates.some(c => c.missing.length === 0 && c.unexpected.length === 0)) continue;

    for (const v of candidates[0].missing) {
      missingIn.set(v, [...(missingIn.get(v) ?? []), choice]);
    }
    for (const v of candidates[0].unexpected) {
      unexpectedIn.set(v, [...(unexpectedIn.get(v) ?? []), choice]);
    }
  }

  // Say where, unless it happens in every branch: "who (n: other)".
  const describe = (found: Map<string, Choice[]>): string[] =>
    [...found].map(([variable, where]) => {
      if (where.length === choices.length) return variable;
      const branch = [...where[0]].map(([id, key]) => `${id.slice(1, id.indexOf(","))}: ${key}`);
      return `${variable} (${branch.join(", ")})`;
    });

  return {
    missing: [...fromSyntax.filter(s => !toSyntax.includes(s)), ...describe(missingIn)],
    unexpected: [...toSyntax.filter(s => !fromSyntax.includes(s)), ...describe(unexpectedIn)],
  };
}
