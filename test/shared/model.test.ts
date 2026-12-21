import { describe, expect, it } from "vitest";
import {
  DEFAULT_TASK_TYPE,
  TASK_TYPES,
  enabledStatusesInOrder,
  isDefaultsReady,
  taskTypeOrDefault,
} from "../../shared/model";
import { makeConfig } from "../fixtures";

describe("task type constants", () => {
  it("defines the supported task types with documentation first", () => {
    expect(TASK_TYPES).toEqual([
      "documentation",
      "task",
      "bug",
      "pr_review",
      "research",
      "investigation",
    ]);
  });

  it("defines the default task type", () => {
    expect(DEFAULT_TASK_TYPE).toBe("task");
  });
});

describe("taskTypeOrDefault", () => {
  it("returns a known task type unchanged", () => {
    expect(taskTypeOrDefault("research")).toBe("research");
  });

  it("accepts documentation as a known task type", () => {
    expect(taskTypeOrDefault("documentation")).toBe("documentation");
  });

  it("falls back to the default task type for an unknown value", () => {
    expect(taskTypeOrDefault("unknown")).toBe("task");
  });
});

describe("enabledStatusesInOrder", () => {
  it("orders enabled statuses canonically", () => {
    expect(
      enabledStatusesInOrder(makeConfig({ enabledStatuses: ["done", "backlog", "todo"] })),
    ).toEqual(["backlog", "todo", "done"]);
  });
});

describe("isDefaultsReady", () => {
  it("returns true when provider and model are configured", () => {
    expect(isDefaultsReady({ providerId: "codex", model: "gpt-5" })).toBe(true);
  });

  it("returns false when the provider is only whitespace", () => {
    expect(isDefaultsReady({ providerId: " ", model: "gpt-5" })).toBe(false);
  });
});
