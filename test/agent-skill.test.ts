import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import marketplace from "../.claude-plugin/marketplace.json";
import plugin from "../.claude-plugin/plugin.json";
import { readProjectConfig } from "../src/shared/config";

const skill = readFileSync(
  join(import.meta.dir, "../skills/i1n-localization/SKILL.md"),
  "utf8",
);

describe("agent skill", () => {
  test("frontmatter follows the Agent Skills spec", () => {
    const front = skill.match(/^---\n([\s\S]*?)\n---\n/)![1];
    expect(front).toContain("name: i1n-localization\n");
    const description = front.match(/^description: (.*)$/m)![1];
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(skill.split("\n").length).toBeLessThan(500);
  });

  // The config we tell agents to write by hand must keep loading.
  test("the placeholder config in the skill passes the schema", () => {
    const dir = mkdtempSync(join(tmpdir(), "i1n-skill-"));
    writeFileSync(
      join(dir, "i1n.config.json"),
      skill.match(/<<'EOF'\n([\s\S]*?)\nEOF/)![1],
    );
    expect(readProjectConfig(dir)).not.toBeNull();
    rmSync(dir, { recursive: true });
  });

  test("plugin and marketplace name the same plugin", () => {
    expect(marketplace.plugins.map((p) => p.name)).toEqual([plugin.name]);
  });
});
