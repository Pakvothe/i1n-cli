import { describe, expect, test } from "bun:test";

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
  ])("says nothing on %s -> %s", (source, value) => {
    expect(check(source, value).issues).toHaveLength(0);
  });
});
