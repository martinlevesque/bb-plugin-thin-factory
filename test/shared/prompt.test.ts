import { beforeEach, describe, expect, it } from "vitest";
import {
  addSkillMention,
  promptPreview,
  reconcilePromptMentions,
  removeSkillMention,
  taskTitleFromPrompt,
  triggerDisplayName,
} from "../../shared/prompt";
import { makeSkill, makeTrigger } from "../fixtures";

function makeTwoMentionPrompt() {
  const first = addSkillMention(
    { text: "", mentions: [] },
    makeSkill("plan-the-work", "project"),
  );
  return addSkillMention(first, makeSkill("review", "user"));
}

describe("taskTitleFromPrompt", () => {
  it("uses the first non-empty trimmed line", () => {
    expect(taskTitleFromPrompt("\n  First line  \nSecond line")).toBe("First line");
  });

  it("returns null when the prompt is blank", () => {
    expect(taskTitleFromPrompt("   \n  ")).toBeNull();
  });

  it("clips long titles to at most 120 characters with an ellipsis", () => {
    const long = taskTitleFromPrompt(`${"a".repeat(200)}\nrest`);
    expect(long).not.toBeNull();
    expect(long!.length).toBeLessThanOrEqual(120);
    expect(long!.endsWith("…")).toBe(true);
  });
});

describe("skill mentions", () => {
  describe("adding a skill mention", () => {
    let prompt: ReturnType<typeof addSkillMention>;

    beforeEach(() => {
      prompt = addSkillMention(
        { text: "", mentions: [] },
        makeSkill("plan-the-work", "project"),
      );
    });

    it("inserts the skill token with a trailing space", () => {
      expect(prompt.text).toBe("/plan-the-work ");
    });

    it("records the mention range and resource", () => {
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
    });

    describe("when adding a second skill", () => {
      let secondPrompt: ReturnType<typeof addSkillMention>;

      beforeEach(() => {
        secondPrompt = addSkillMention(prompt, makeSkill("review", "user"));
      });

      it("appends the second skill token", () => {
        expect(secondPrompt.text).toBe("/plan-the-work /review ");
      });

      it("tracks both mentions in order", () => {
        expect(secondPrompt.mentions.map((mention) => mention.resource.name)).toEqual([
          "plan-the-work",
          "review",
        ]);
      });
    });
  });

  describe("reconciling mentions after text edits", () => {
    let twoMentions: ReturnType<typeof addSkillMention>;

    beforeEach(() => {
      twoMentions = makeTwoMentionPrompt();
    });

    describe("when text is inserted before the tokens", () => {
      let shiftedText: string;
      let shifted: ReturnType<typeof reconcilePromptMentions>;

      beforeEach(() => {
        shiftedText = `Please ${twoMentions.text}`;
        shifted = reconcilePromptMentions(shiftedText, twoMentions.mentions);
      });

      it("keeps each mention range on its token", () => {
        expect(shifted.map((mention) => shiftedText.slice(mention.start, mention.end))).toEqual([
          "/plan-the-work",
          "/review",
        ]);
      });
    });

    describe("when removing the first mention", () => {
      let shiftedText: string;
      let shifted: ReturnType<typeof reconcilePromptMentions>;
      let removed: ReturnType<typeof removeSkillMention>;

      beforeEach(() => {
        shiftedText = `Please ${twoMentions.text}`;
        shifted = reconcilePromptMentions(shiftedText, twoMentions.mentions);
        removed = removeSkillMention({ text: shiftedText, mentions: shifted }, shifted[0]!);
      });

      it("removes the token from the text", () => {
        expect(removed.text).toBe("Please  /review ");
      });

      it("keeps the remaining mention", () => {
        expect(removed.mentions.map((mention) => mention.resource.name)).toEqual(["review"]);
      });
    });

    describe("when the tokens are deleted from the text", () => {
      let deleted: ReturnType<typeof reconcilePromptMentions>;

      beforeEach(() => {
        deleted = reconcilePromptMentions("Please do it", twoMentions.mentions);
      });

      it("drops the deleted mentions", () => {
        expect(deleted).toEqual([]);
      });
    });
  });
});

describe("promptPreview", () => {
  it("trims and collapses whitespace in the first line", () => {
    expect(promptPreview("\n  Hello   world  ")).toBe("Hello world");
  });
});

describe("triggerDisplayName", () => {
  it("uses the trimmed trigger name", () => {
    expect(triggerDisplayName(makeTrigger({ id: "s1", name: "  Plan  " }))).toBe("Plan");
  });

  it("falls back to the prompt preview when the name is empty", () => {
    expect(
      triggerDisplayName(
        makeTrigger({ id: "s2", name: "", prompt: { text: "Build the feature", mentions: [] } }),
      ),
    ).toBe("Build the feature");
  });
});
