import * as p from "@clack/prompts";
import { describe, expect, spyOn, test } from "bun:test";

import { printReport } from "../src/cli/commands/check";
import { runCheck } from "../src/shared/check";

const check = (source: string, value: string) =>
  runCheck({ sourceLocale: "en_us" }, [
    { key: "k", namespace: "n", value_json: { en_us: source, es_ar: value } },
  ]);

describe("runCheck with printf placeholders", () => {
  test.each([
    ["Hi %s", "Hola"],
    ["%d items", "%s elementos"],
    ["%s sent %s", "%s envió"],
    ["%s has %d", "%d tiene %s"],
    ["%1$s of %2$s", "%1$s de"],
    ["100%% of %s", "100% de %s"],
    ["{n, plural, one {%s: # file} other {%s: # files}}", "{n, plural, one {# archivo} other {# archivos}}"],
  ])("warns, without failing, on %s -> %s", (source, value) => {
    const report = check(source, value);
    expect(report.counts.errors).toBe(0);
    expect(report.counts.warnings).toBe(1);
    expect(report.issues[0].type).toBe("placeholder_mismatch");
  });

  test.each([
    ["Hi %s", "Hola %s"],
    ["%1$s sent %2$s", "%2$s recibió de %1$s"],
    ["%dh left", "Quedan %d h"],
    ["50% off", "50% de descuento"],
    ["20%off", "20%de descuento"],
    ["Hello", "Hola %s"],
    ["{n, plural, one {%s: # file} other {%s: # files}}", "{n, plural, one {%s: # archivo} other {%s: # archivos}}"],
    ["%1$s: %2$dmin left", "%1$s: quedan %2$d min"],
    ["%s: %.1fkm", "%s: %.1f km"],
    ["%s: %dmin", "%s: %d min"],
  ])("says nothing on %s -> %s", (source, value) => {
    expect(check(source, value).issues).toHaveLength(0);
  });
});

describe("printReport with printf warnings next to real errors", () => {
  const print = (wordings: Parameters<typeof runCheck>[1]) => {
    const lines: string[] = [];
    const spies = (["error", "warn", "info"] as const).map(level =>
      spyOn(p.log, level).mockImplementation((message: string) => {
        lines.push(`${level}:${message}`);
      }),
    );
    try {
      printReport(runCheck({ sourceLocale: "en_us" }, wordings));
    } finally {
      spies.forEach(spy => spy.mockRestore());
    }
    return lines;
  };
  const row = (key: string, source: string) => ({
    key,
    namespace: "n",
    value_json: { en_us: source, es_ar: "Hola" },
  });
  const warned = Array.from({ length: 20 }, (_, i) => row(`w${i}`, "Hi %s"));

  test("errors come first, past the limit of 20, under an error header", () => {
    const lines = print([...warned, row("broken", "Hi {name}")]);
    expect(lines[0]).toBe("error:Placeholder mismatches (21)");
    expect(lines[1]).toContain("n.broken");
  });

  test("a group with only warnings stays a warning", () => {
    expect(print(warned.slice(0, 1))[0]).toBe("warn:Placeholder mismatches (1)");
  });
});
