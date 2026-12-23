import { describe, expect, test } from "bun:test";
import { waitMessage } from "../src/mcp/tools/wait-for-translation.js";
import { TranslationWait } from "../src/shared/translation-wait.js";

describe("reasons of failed translations", () => {
  const failed = { done: true, completed: 0, total: 0, failed: 3 };

  test("an older server keeps the previous text", () => {
    expect(waitMessage(failed, 4)).toBe(
      "Warning: 3 of 4 AI translations failed. Use the i1n_translate tool to retry them. " +
        "If you use your own Gemini key, check it in Settings → API Keys.",
    );
  });

  test("mentions the own key only when that is the reason", () => {
    const other = waitMessage(
      {
        ...failed,
        failureReasons: [
          { reason: "provider_error", count: 2 },
          { reason: "new_code", count: 1 },
        ],
      },
      4,
    );
    expect(other).toContain("2: the AI provider returned an error.");
    expect(other).toContain("1: another error.");
    expect(other).not.toContain("Gemini");

    const own = waitMessage(
      { ...failed, failureReasons: [{ reason: "own_key_rejected", count: 3 }] },
      4,
    );
    expect(own).toContain("3: your Gemini API key was rejected");
  });
});

describe("how long to wait for a translation", () => {
  const minute = 60_000;
  const progress = (completed: number, extra = {}) => ({
    total: 100,
    completed,
    remaining: 100 - completed,
    status: "processing" as const,
    ...extra,
  });

  /** Polls every 30 s and returns the minute the wait gives up. */
  function stopsAt(interactive: boolean, completedAt: (min: number) => number) {
    let now = 0;
    const wait = new TranslationWait(interactive, () => now);
    while (!wait.expired()) {
      now += minute / 2;
      wait.update(progress(completedAt(now / minute)));
    }
    return now / minute;
  }

  const slow = (min: number) => Math.floor(min / 2);

  test("CI and MCP stop after 3 minutes even while it advances", () => {
    expect(stopsAt(false, slow)).toBe(3.5);
  });

  test("a terminal keeps waiting while it advances, up to 9 minutes", () => {
    expect(stopsAt(true, slow)).toBe(9.5);
  });

  test("a terminal stops 3 minutes after the last advance", () => {
    expect(stopsAt(true, (min) => Math.min(2, Math.floor(min)))).toBe(5.5);
    expect(stopsAt(true, () => 0)).toBe(3.5);
  });

  test("keeps failures the server has already dropped", () => {
    const wait = new TranslationWait(true);
    const reasons = [{ reason: "provider_error", count: 2 }];
    wait.update(progress(1, { failed: 2, failure_reasons: reasons }));
    wait.update(progress(9, { failed: 0 }));
    expect(wait.failed).toBe(2);
    expect(wait.failureReasons).toEqual(reasons);
  });
});
