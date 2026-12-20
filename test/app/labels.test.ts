import { describe, expect, it } from "vitest";
import { TASK_TYPE_COLORS, TASK_TYPE_LABELS } from "../../app/labels";

describe("TASK_TYPE_LABELS", () => {
  it("maps pr_review to PR Review", () => {
    expect(TASK_TYPE_LABELS.pr_review).toBe("PR Review");
  });
});

describe("TASK_TYPE_COLORS", () => {
  it("maps bug to its red color", () => {
    expect(TASK_TYPE_COLORS.bug).toBe("#ef4444");
  });
});
