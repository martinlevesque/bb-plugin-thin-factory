import { describe, expect, it } from "vitest";
import {
  ANY_TASK_TYPE,
  DEFAULT_TASK_TYPE,
  TASK_TYPES,
  TRIGGER_TASK_TYPES,
  enabledStatusesInOrder,
  isDefaultsReady,
  isModelReady,
  isTaskType,
  isTriggerTaskType,
  modelSelectionFromDefaults,
  resolveThreadDefaults,
  taskTypeOrDefault,
  triggerMatchesTaskType,
  triggersForTaskType,
} from "../../shared/model";
import { makeConfig, makeModelSelection, makeTrigger } from "../fixtures";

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

  it("keeps any out of concrete task types", () => {
    expect(isTaskType(ANY_TASK_TYPE)).toBe(false);
  });
});

describe("trigger task types", () => {
  it("includes any alongside every concrete task type", () => {
    expect(TRIGGER_TASK_TYPES).toEqual([ANY_TASK_TYPE, ...TASK_TYPES]);
  });

  it("recognizes any as a trigger task type", () => {
    expect(isTriggerTaskType(ANY_TASK_TYPE)).toBe(true);
  });
});

describe("triggerMatchesTaskType", () => {
  it("matches an Any trigger for every concrete task type", () => {
    for (const taskType of TASK_TYPES) {
      expect(triggerMatchesTaskType(ANY_TASK_TYPE, taskType)).toBe(true);
    }
  });

  it("matches an exact trigger only for its own task type", () => {
    expect(triggerMatchesTaskType("bug", "bug")).toBe(true);
    expect(triggerMatchesTaskType("bug", "task")).toBe(false);
  });
});

describe("triggersForTaskType", () => {
  it("combines Any and exact triggers in configuration order", () => {
    const triggers = [
      makeTrigger({ id: "any-plan", taskType: "any" }),
      makeTrigger({ id: "task-plan", taskType: "task" }),
      makeTrigger({ id: "bug-fix", taskType: "bug" }),
    ];

    expect(triggersForTaskType(triggers, "bug").map((trigger) => trigger.id)).toEqual([
      "any-plan",
      "bug-fix",
    ]);
  });

  it("returns only Any triggers when no exact trigger matches", () => {
    const triggers = [
      makeTrigger({ id: "any-plan", taskType: "any" }),
      makeTrigger({ id: "bug-fix", taskType: "bug" }),
    ];

    expect(triggersForTaskType(triggers, "research").map((trigger) => trigger.id)).toEqual([
      "any-plan",
    ]);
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

describe("isModelReady", () => {
  it("returns true for a complete model selection", () => {
    expect(isModelReady(makeModelSelection())).toBe(true);
  });

  it("returns false for a missing model selection", () => {
    expect(isModelReady(null)).toBe(false);
    expect(isModelReady(undefined)).toBe(false);
  });

  it("returns false when the model is only whitespace", () => {
    expect(isModelReady(makeModelSelection({ model: " " }))).toBe(false);
  });
});

describe("modelSelectionFromDefaults", () => {
  it("extracts the model fields and service tier", () => {
    expect(modelSelectionFromDefaults(makeConfig().defaults)).toEqual({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
    });
  });

  it("omits an absent service tier", () => {
    expect(
      modelSelectionFromDefaults(makeConfig({ defaults: { serviceTier: undefined } }).defaults),
    ).not.toHaveProperty("serviceTier");
  });
});

describe("resolveThreadDefaults", () => {
  it("returns the configured defaults without an override", () => {
    const defaults = makeConfig().defaults;
    expect(resolveThreadDefaults(defaults)).toBe(defaults);
  });

  it("replaces model fields while keeping permission mode", () => {
    const defaults = makeConfig({ defaults: { permissionMode: "full" } }).defaults;
    expect(
      resolveThreadDefaults(
        defaults,
        makeModelSelection({
          providerId: "pi",
          model: "claude-sonnet",
          reasoningLevel: "medium",
          serviceTier: "fast",
        }),
      ),
    ).toEqual({
      providerId: "pi",
      model: "claude-sonnet",
      reasoningLevel: "medium",
      serviceTier: "fast",
      permissionMode: "full",
    });
  });

  it("does not inherit the default service tier for an override without one", () => {
    const resolved = resolveThreadDefaults(
      makeConfig().defaults,
      makeModelSelection({ serviceTier: undefined }),
    );
    expect(resolved).not.toHaveProperty("serviceTier");
  });

  it("replaces an empty default provider and model", () => {
    const resolved = resolveThreadDefaults(
      makeConfig({ defaults: { providerId: "", model: "" } }).defaults,
      makeModelSelection(),
    );
    expect(isDefaultsReady(resolved)).toBe(true);
  });
});

describe("trigger model configuration", () => {
  it("keeps triggers without an explicit model", () => {
    const trigger = makeTrigger({ id: "s1" });
    expect(trigger).not.toHaveProperty("model");
  });

  it("supports a per-trigger model override", () => {
    const trigger = makeTrigger({ id: "s1", model: makeModelSelection() });
    expect(trigger.model).toEqual(makeModelSelection());
  });
});
