import { describe, expect, it } from "bun:test";
import { runCheck } from "../src/shared/check.js";
import type { Wording } from "../src/shared/types.js";

/** Placeholder issues `check` reports for one source and its translation. */
function issues(en: string, tr: string) {
  const wordings = [{ namespace: "common", key: "k", value_json: { en, tr } }] as Wording[];
  return runCheck({ sourceLocale: "en" }, wordings)
    .issues.filter(i => i.type === "placeholder_mismatch")
    .map(i => i.detail);
}

const plural = (body: string) => `{n, plural, one {# file, ${body}} other {# files, ${body}}}`;

describe("a literal % before {{variable}}", () => {
  it("accepts the sign moving in front of the variable", () => {
    expect(issues("{{count}}% used", "%{{count}} used")).toEqual([]);
  });

  it("accepts it the other way round", () => {
    expect(issues("%{{count}} used", "{{count}}% used")).toEqual([]);
  });

  it("accepts it inside an ICU plural", () => {
    expect(issues(plural("{{p}}% used"), plural("%{{p}} used"))).toEqual([]);
  });

  it("still reports a renamed variable, by its name", () => {
    expect(issues("{{count}}% used", "%{{total}} used")).toEqual([
      "Placeholders differ from en (missing: count; unexpected: total)",
    ]);
  });

  it("keeps %{x} as a variable", () => {
    expect(issues("Hi %{name}", "Hola %{nombre}")).toEqual([
      "Placeholders differ from en (missing: name; unexpected: nombre)",
    ]);
  });
});

describe("spaces inside the braces", () => {
  it.each([
    ["{{ count }} left", "{{count}} kaldı"],
    ["{{count}} left", "{{ count }} kaldı"],
    ["{ count } left", "{count} kaldı"],
    ["%{ count } left", "%{count} kaldı"],
  ])("%s → %s is the same variable", (en, tr) => {
    expect(issues(en, tr)).toEqual([]);
  });

  it("reports names without the spaces", () => {
    expect(issues("{{ count }} left", "{{ total }} kaldı")).toEqual([
      "Placeholders differ from en (missing: count; unexpected: total)",
    ]);
  });
});

describe("what passed before keeps passing", () => {
  it.each([
    ["%{{x}} used", "%{{x} used"],
    ["%{{x} used", "%{{x} used"],
    [plural("%{{p} used"), plural("%{{p} used")],
  ])("%s → %s", (en, tr) => {
    expect(issues(en, tr)).toEqual([]);
  });
});
