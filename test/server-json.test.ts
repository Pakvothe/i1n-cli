import { describe, expect, test } from "bun:test";
import pkg from "../package.json";
import server from "../server.json";

// server.json is what the MCP registry serves: a stale version there makes
// registry users install an old release.
describe("server.json", () => {
  test("has the same versions as package.json", () => {
    expect(server.version).toBe(pkg.version);
    expect(server.packages.map((p) => p.version)).toEqual([pkg.version]);
  });
});
