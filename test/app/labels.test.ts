import { describe, expect, it } from "vitest";
import {
  TASK_TYPE_COLORS,
  TASK_TYPE_LABELS,
  TRIGGER_TASK_TYPE_COLORS,
  TRIGGER_TASK_TYPE_LABELS,
} from "../../app/labels";

describe("TASK_TYPE_LABELS", () => {
  it("maps pr_review to PR Review", () => {
    expect(TASK_TYPE_LABELS.pr_review).toBe("PR Review");
  });

  it("maps documentation to Documentation", () => {
    expect(TASK_TYPE_LABELS.documentation).toBe("Documentation");
  });
});

describe("TASK_TYPE_COLORS", () => {
  it("maps bug to its red color", () => {
    expect(TASK_TYPE_COLORS.bug).toBe("#ef4444");
  });
});

describe("TRIGGER_TASK_TYPE_LABELS", () => {
  it("labels Any task type", () => {
    expect(TRIGGER_TASK_TYPE_LABELS.any).toBe("Any task type");
  });

  it("keeps concrete trigger labels", () => {
    expect(TRIGGER_TASK_TYPE_LABELS.bug).toBe("Bug");
  });
});

describe("TRIGGER_TASK_TYPE_COLORS", () => {
  it("gives Any task type a neutral color", () => {
    expect(TRIGGER_TASK_TYPE_COLORS.any).toBe("#94a3b8");
  });
});
