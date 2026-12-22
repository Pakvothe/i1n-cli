import { describe, expect, test } from "bun:test";
import { waitMessage } from "../src/mcp/tools/wait-for-translation.js";

const result = { done: true, completed: 0, total: 0, failed: 0 };

describe("MCP translation result", () => {
  test("says complete only when nothing failed", () => {
    expect(waitMessage(result, 4)).toBe("AI translation complete.");
  });

  test("says how many failed and how to retry them", () => {
    const message = waitMessage({ ...result, failed: 3 }, 4);
    expect(message).toContain("3 of 4 AI translations failed");
    expect(message).toContain("i1n_translate");
    expect(message).not.toContain("complete");
  });

  test("keeps the failures when it stops waiting before the end", () => {
    const message = waitMessage({ ...result, done: false, completed: 1, failed: 1 }, 4);
    expect(message).toContain("still processing");
    expect(message).toContain("1 of 4 AI translations failed");
  });
});
