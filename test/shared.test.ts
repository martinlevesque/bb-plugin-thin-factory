import { describe, expect, it } from "vitest";
import {
  addSkillMention,
  enabledStatusesInOrder,
  isDefaultsReady,
  promptPreview,
  reconcilePromptMentions,
  removeSkillMention,
  starterDisplayName,
  taskTitleFromPrompt,
} from "../shared";
import { makeConfig, makeSkill, makeStarter } from "./fixtures";

describe("prompt helpers", () => {
  it("derives task titles from the first non-empty line and clips long text", () => {
    expect(taskTitleFromPrompt("\n  First line  \nSecond line")).toBe("First line");
    expect(taskTitleFromPrompt("   \n  ")).toBeNull();
    const long = taskTitleFromPrompt(`${"a".repeat(200)}\nrest`);
    expect(long).not.toBeNull();
    expect(long!.length).toBeLessThanOrEqual(120);
    expect(long!.endsWith("…")).toBe(true);
  });

  it("adds skill mentions with valid ranges and reconciles them after edits", () => {
    let prompt = { text: "", mentions: [] as ReturnType<typeof reconcilePromptMentions> };
    prompt = addSkillMention(prompt, makeSkill("plan-the-work", "project"));
    expect(prompt.text).toBe("/plan-the-work ");
    expect(prompt.mentions).toEqual([
      {
        start: 0,
        end: "/plan-the-work".length,
        resource: {
          kind: "command",
          source: "skill",
          trigger: "/",
          name: "plan-the-work",
          origin: "project",
          label: "plan-the-work",
          argumentHint: null,
        },
      },
    ]);

    prompt = addSkillMention(prompt, makeSkill("review", "user"));
    expect(prompt.text).toBe("/plan-the-work /review ");
    expect(prompt.mentions.map((mention) => mention.resource.name)).toEqual([
      "plan-the-work",
      "review",
    ]);

    const shiftedText = `Please ${prompt.text}`;
    const shifted = reconcilePromptMentions(shiftedText, prompt.mentions);
    expect(shifted.map((mention) => shiftedText.slice(mention.start, mention.end))).toEqual([
      "/plan-the-work",
      "/review",
    ]);

    const first = shifted[0]!;
    const removed = removeSkillMention({ text: shiftedText, mentions: shifted }, first);
    expect(removed.text).toBe("Please  /review ");
    expect(removed.mentions.map((mention) => mention.resource.name)).toEqual(["review"]);

    const deleted = reconcilePromptMentions("Please do it", prompt.mentions);
    expect(deleted).toEqual([]);
  });

  it("formats starter labels and previews", () => {
    expect(promptPreview("\n  Hello   world  ")).toBe("Hello world");
    expect(starterDisplayName(makeStarter({ id: "s1", name: "  Plan  " }))).toBe("Plan");
    expect(
      starterDisplayName(
        makeStarter({ id: "s2", name: "", prompt: { text: "Build the feature", mentions: [] } }),
      ),
    ).toBe("Build the feature");
  });
});

describe("config helpers", () => {
  it("orders enabled statuses canonically and detects defaults", () => {
    expect(
      enabledStatusesInOrder(makeConfig({ enabledStatuses: ["done", "backlog", "todo"] })),
    ).toEqual(["backlog", "todo", "done"]);
    expect(isDefaultsReady({ providerId: "codex", model: "gpt-5" })).toBe(true);
    expect(isDefaultsReady({ providerId: " ", model: "gpt-5" })).toBe(false);
  });
});
