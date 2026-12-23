import path from "node:path";
import type { ParseWarning } from "../shared/types.js";

const MAX_DEPTH = 50;
export const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Sanitize a path segment (namespace, lang code) to prevent path traversal.
 * Strips directory separators, "..", and ensures it's a simple filename.
 */
export function safePathSegment(segment: string): string {
  const base = path.basename(segment);
  if (!base || base === "." || base === "..") {
    throw new Error(`Invalid path segment: "${segment}"`);
  }
  return base;
}

/**
 * One warning per list with something in it. i1n doesn't sync lists, so a
 * rewrite of the file would erase them.
 */
export function listWarnings(
  file: string,
  obj: Record<string, unknown>,
  prefix = "",
  depth = 0,
): ParseWarning[] {
  if (depth > MAX_DEPTH) return [];
  return Object.entries(obj).flatMap(([key, value]) => {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (Array.isArray(value)) {
      if (value.length === 0) return [];
      const message = `"${fullKey}" is a list, which i1n doesn't sync: \`i1n pull\` removes it from this file`;
      return [{ file, message, severity: "warning" as const }];
    }
    if (typeof value !== "object" || value === null) return [];
    return listWarnings(file, value as Record<string, unknown>, fullKey, depth + 1);
  });
}

export function flattenObject(
  obj: Record<string, unknown>,
  prefix = "",
  depth = 0,
): Record<string, string> {
  if (depth > MAX_DEPTH) return {};
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (!key || UNSAFE_KEYS.has(key)) continue;
    const fullKey = prefix ? `${prefix}.${key}` : key;

    if (typeof value === "string") {
      result[fullKey] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      result[fullKey] = String(value);
    } else if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      Object.assign(result, flattenObject(value as Record<string, unknown>, fullKey, depth + 1));
    }
  }

  return result;
}

export function unflattenObject(flat: Record<string, string>): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  const keys = Object.keys(flat).sort((a, b) => {
    const aParts = a.split(".").length;
    const bParts = b.split(".").length;
    return aParts - bParts || a.localeCompare(b);
  });

  for (const key of keys) {
    const parts = key.split(".");
    if (parts.length > MAX_DEPTH) continue;

    let current = result;
    let conflict = false;

    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (UNSAFE_KEYS.has(part)) { conflict = true; break; }
      const existing = current[part];

      if (existing === undefined) {
        current[part] = {};
      } else if (typeof existing !== "object" || existing === null) {
        conflict = true;
        break;
      }

      current = current[part] as Record<string, unknown>;
    }

    if (!conflict) {
      const lastPart = parts[parts.length - 1];
      if (UNSAFE_KEYS.has(lastPart)) {
        // Unsafe as a bare property name — route to the literal-key
        // fallback below (a dotted own-property assignment is inert),
        // so multi-segment keys like "a.constructor" aren't dropped.
        conflict = true;
      } else if (typeof current[lastPart] !== "object" || current[lastPart] === null) {
        current[lastPart] = flat[key];
      } else {
        conflict = true;
      }
    }

    // Parent/child collision (e.g. both "errors" and "errors.notFound"
    // exist): nested JSON can't represent both, and dropping the value
    // silently loses data that only exists on the server — the user sees
    // it in the dashboard but it never lands in their local files. Keep
    // it as a literal dotted key instead: flattenObject reads it back to
    // the exact same flat key, so the round trip is lossless.
    if (conflict && !UNSAFE_KEYS.has(key)) {
      result[key] = flat[key];
    }
  }

  return result;
}
