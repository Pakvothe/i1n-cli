// Use [^}] instead of .+? to prevent ReDoS on malicious inputs
const VARIABLE_REGEX = /\{\{([^}]+)\}\}|%\{([^}]+)\}|\{([^}]+)\}/g;

export function extractVariables(text: string): string[] {
  const seen = new Set<string>();
  const vars: string[] = [];
  const regex = new RegExp(VARIABLE_REGEX.source, "g");
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const name = match[1] ?? match[2] ?? match[3];
    if (name && !seen.has(name)) {
      seen.add(name);
      vars.push(name);
    }
  }

  return vars;
}

/** `%{...}`, except a literal % in front of a complete `{{...}}`. */
export const PERCENT_VARIABLE = /%(?!\{\{[^{}]+\}\})\{([^}]+)\}/;

const PLACEHOLDER_REGEX = new RegExp(
  `\\{\\{([^}]+)\\}\\}|${PERCENT_VARIABLE.source}|\\{([^}]+)\\}`,
  "g",
);

/**
 * Variable names as `check` compares them: `%{{x}}` is a % followed by `{{x}}`,
 * and spaces next to the braces don't count. The SDK and the generated types
 * still take names as written (see `extractVariables`).
 */
export function placeholderNames(text: string): string[] {
  const names = [...text.matchAll(PLACEHOLDER_REGEX)].map(m => (m[1] ?? m[2] ?? m[3]).trim());
  return [...new Set(names.filter(Boolean))];
}

export function replaceVariables(
  text: string,
  variables: Record<string, string | number>,
): string {
  return text.replace(VARIABLE_REGEX, (original, g1, g2, g3) => {
    const key = g1 ?? g2 ?? g3;
    return Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key]) : original;
  });
}
