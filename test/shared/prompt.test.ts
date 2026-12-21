import { beforeEach, describe, expect, it } from "vitest";
import {
  addSkillMention,
  addThreadMention,
  buildThreadTitle,
  findSkillQuery,
  findThreadQuery,
  promptPreview,
  reconcilePromptMentions,
  removeSkillMention,
  removeThreadMention,
  taskTitleFromPrompt,
  triggerDisplayName,
} from "../../shared/prompt";
import { makeSkill, makeThread, makeTrigger } from "../fixtures";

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
        expect(
          secondPrompt.mentions.map((mention) =>
            mention.resource.kind === "command" ? mention.resource.name : mention.resource.label,
          ),
        ).toEqual(["plan-the-work", "review"]);
      });
    });
  });

  describe("finding a skill query", () => {
    it("returns the query and token range at the caret", () => {
      const text = "Check /pla next";
      const caret = text.indexOf("/pla") + "/pla".length;

      expect(findSkillQuery(text, caret)).toEqual({ start: 6, end: 10, query: "pla" });
    });

    it("includes the token remainder in the replacement range", () => {
      const text = "Check /plan next";
      const caret = text.indexOf("/plan") + "/pl".length;

      expect(findSkillQuery(text, caret)).toEqual({ start: 6, end: 11, query: "pl" });
    });

    it("ignores a slash within a word", () => {
      expect(findSkillQuery("src/app", "src/app".length)).toBeNull();
    });
  });

  describe("replacing a skill query", () => {
    let result: ReturnType<typeof addSkillMention>;

    beforeEach(() => {
      const draft = { text: "Please /pla next", mentions: [] };
      const caret = draft.text.indexOf("/pla") + "/pla".length;
      const query = findSkillQuery(draft.text, caret)!;
      result = addSkillMention(draft, makeSkill("plan-the-work", "project"), query);
    });

    it("replaces the query without adding duplicate whitespace", () => {
      expect(result.text).toBe("Please /plan-the-work next");
    });

    it("anchors the mention to the inserted token", () => {
      const mention = result.mentions[0]!;
      expect(result.text.slice(mention.start, mention.end)).toBe("/plan-the-work");
    });
  });

  describe("with same-named skills from different origins", () => {
    let existing: ReturnType<typeof addSkillMention>;

    beforeEach(() => {
      existing = addSkillMention(
        { text: "", mentions: [] },
        makeSkill("review", "user"),
      );
    });

    it("keeps origins aligned when inserting an earlier occurrence", () => {
      const prefix = "Please /rev\n";
      const draft = {
        text: `${prefix}${existing.text}`,
        mentions: existing.mentions.map((mention) => ({
          ...mention,
          start: mention.start + prefix.length,
          end: mention.end + prefix.length,
        })),
      };
      const query = findSkillQuery(draft.text, "Please /rev".length)!;

      const result = addSkillMention(draft, makeSkill("review", "project"), query);

      expect(
        result.mentions.map((mention) =>
          mention.resource.kind === "command" ? mention.resource.origin : undefined,
        ),
      ).toEqual(["project", "user"]);
    });

    it("uses the selected origin when replacing an existing mention", () => {
      const query = findSkillQuery(existing.text, "/review".length)!;

      const result = addSkillMention(existing, makeSkill("review", "project"), query);

      expect(result.mentions).toHaveLength(1);
      expect(result.mentions[0]!.resource).toMatchObject({ origin: "project" });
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
        expect(
          removed.mentions.map((mention) =>
            mention.resource.kind === "command" ? mention.resource.name : mention.resource.label,
          ),
        ).toEqual(["review"]);
      });
    });

    it("keeps a skill mention before colon punctuation", () => {
      const text = "Please /plan-the-work: next";
      const mentions = reconcilePromptMentions(text, twoMentions.mentions.slice(0, 1));

      expect(mentions).toHaveLength(1);
      expect(text.slice(mentions[0]!.start, mentions[0]!.end)).toBe("/plan-the-work");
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

describe("thread mentions", () => {
  describe("adding a thread mention", () => {
    let prompt: ReturnType<typeof addThreadMention>;

    beforeEach(() => {
      prompt = addThreadMention(
        { text: "", mentions: [] },
        makeThread("thr_review", "Review thread", "proj_2"),
      );
    });

    it("inserts the serialized thread token with a trailing space", () => {
      expect(prompt.text).toBe("@thread:thr_review ");
    });

    it("records the thread resource and range", () => {
      expect(prompt.mentions).toEqual([
        {
          start: 0,
          end: "@thread:thr_review".length,
          resource: {
            kind: "thread",
            threadId: "thr_review",
            projectId: "proj_2",
            label: "Review thread",
          },
        },
      ]);
    });
  });

  describe("finding a thread query", () => {
    it("returns the query and replacement range at the caret", () => {
      const text = "Check @rev next";
      const caret = text.indexOf("@rev") + "@rev".length;

      expect(findThreadQuery(text, caret)).toEqual({ start: 6, end: 10, query: "rev" });
    });

    it("ignores an at sign within an email address", () => {
      expect(findThreadQuery("mail@example.com", "mail@example.com".length)).toBeNull();
    });
  });

  describe("replacing a thread query", () => {
    let result: ReturnType<typeof addThreadMention>;

    beforeEach(() => {
      const draft = { text: "Please @rev next", mentions: [] };
      const query = findThreadQuery(draft.text, "Please @rev".length)!;
      result = addThreadMention(draft, makeThread("thr_review", "Review thread"), query);
    });

    it("replaces the query with the serialized thread token", () => {
      expect(result.text).toBe("Please @thread:thr_review next");
    });

    it("anchors the mention to the inserted token", () => {
      const mention = result.mentions[0]!;
      expect(result.text.slice(mention.start, mention.end)).toBe("@thread:thr_review");
    });
  });

  describe("with a skill mention", () => {
    let combined: ReturnType<typeof addThreadMention>;

    beforeEach(() => {
      const withSkill = addSkillMention(
        { text: "", mentions: [] },
        makeSkill("plan-the-work", "project"),
      );
      combined = addThreadMention(withSkill, makeThread("thr_review", "Review thread"));
    });

    it("reconciles both mention kinds after surrounding text changes", () => {
      const text = `Please ${combined.text}`;
      const mentions = reconcilePromptMentions(text, combined.mentions);

      expect(mentions.map((mention) => text.slice(mention.start, mention.end))).toEqual([
        "/plan-the-work",
        "@thread:thr_review",
      ]);
    });

    it("removes only the thread mention", () => {
      const text = `Please ${combined.text}`;
      const mentions = reconcilePromptMentions(text, combined.mentions);
      const threadMention = mentions.find((mention) => mention.resource.kind === "thread")!;
      const removed = removeThreadMention({ text, mentions }, threadMention);

      expect(removed.text).toBe("Please /plan-the-work  ");
      expect(removed.mentions).toHaveLength(1);
      expect(removed.mentions[0]!.resource.kind).toBe("command");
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

describe("buildThreadTitle", () => {
  describe("when all parts fit", () => {
    it("combines the task key, task title and trigger name", () => {
      expect(buildThreadTitle("TFT-2", "Fix login", "Plan it")).toBe(
        "TFT-2 · Fix login · Plan it",
      );
    });

    it("trims components and collapses whitespace", () => {
      expect(buildThreadTitle("  TFT-2 ", " Fix\n login ", " Plan\tit ")).toBe(
        "TFT-2 · Fix login · Plan it",
      );
    });
  });

  describe("when optional parts are empty", () => {
    it("omits an empty task title", () => {
      expect(buildThreadTitle("TFT-2", "  ", "Plan it")).toBe("TFT-2 · Plan it");
    });

    it("omits an empty trigger name", () => {
      expect(buildThreadTitle("TFT-2", "Fix login", "  ")).toBe("TFT-2 · Fix login");
    });

    it("omits an empty task key", () => {
      expect(buildThreadTitle("  ", "Fix login", "Plan it")).toBe(
        "Fix login · Plan it",
      );
    });
  });

  describe("when the task key is empty and the task title is too long", () => {
    let title: string;

    beforeEach(() => {
      title = buildThreadTitle("  ", "a".repeat(200), "Plan it");
    });

    it("clips the task title while keeping the trigger name", () => {
      expect(title).toBe(`${"a".repeat(109)}… · Plan it`);
    });
  });

  describe("when the task title is too long", () => {
    let title: string;

    beforeEach(() => {
      title = buildThreadTitle("TFT-2", "a".repeat(200), "Plan it");
    });

    it("clips the task title to the limit", () => {
      expect(title.length).toBeLessThanOrEqual(120);
      expect(title).toContain("…");
    });

    it("keeps the task key and trigger name", () => {
      expect(title.startsWith("TFT-2 · ")).toBe(true);
      expect(title.endsWith(" · Plan it")).toBe(true);
    });
  });

  describe("when the trigger name is too long", () => {
    describe("and leaves no room for the task title", () => {
      let title: string;
      const trigger = "x".repeat(110);

      beforeEach(() => {
        title = buildThreadTitle("TFT-2", "Fix login", trigger);
      });

      it("keeps the task key and trigger name", () => {
        expect(title).toBe(`TFT-2 · ${trigger}`);
      });
    });

    it("clips the trigger name to the limit", () => {
      const title = buildThreadTitle("TFT-2", "Fix login", "x".repeat(200));
      expect(title.length).toBeLessThanOrEqual(120);
      expect(title.startsWith("TFT-2 · ")).toBe(true);
      expect(title.endsWith("…")).toBe(true);
    });

    describe("and the task title is also too long", () => {
      let title: string;

      beforeEach(() => {
        title = buildThreadTitle(
          "TFT-2",
          `Fix login ${"a".repeat(200)}`,
          "x".repeat(200),
        );
      });

      it("trims the task title first", () => {
        expect(title).not.toContain("Fix login");
      });

      it("fits the task key and clipped trigger within the limit", () => {
        expect(title.length).toBeLessThanOrEqual(120);
        expect(title.startsWith("TFT-2 · ")).toBe(true);
        expect(title.endsWith("…")).toBe(true);
      });
    });
  });

  describe("when the task key is too long", () => {
    it("clips the key without a dangling separator", () => {
      expect(buildThreadTitle("K".repeat(200), "Fix login", "Plan it")).toBe(
        `${"K".repeat(119)}…`,
      );
    });

    it("omits parts that cannot fit beside a nearly full key", () => {
      expect(buildThreadTitle("K".repeat(117), "Fix login", "Plan it")).toBe(
        "K".repeat(117),
      );
    });
  });

  describe("with multi-code-unit characters near the limit", () => {
    it("clips the task title without splitting an emoji", () => {
      expect(
        buildThreadTitle("TFT-1", `${"a".repeat(100)}😀 tail`, "Plan it"),
      ).toBe(`TFT-1 · ${"a".repeat(100)}… · Plan it`);
    });

    it("clips the trigger name without splitting an emoji", () => {
      expect(buildThreadTitle("TFT-1", "", "😀".repeat(10), 20)).toBe(
        "TFT-1 · 😀😀😀😀😀…",
      );
    });

    it("keeps grapheme clusters intact", () => {
      expect(buildThreadTitle("TFT-1", "", "e\u0301".repeat(20), 14)).toBe(
        `TFT-1 · ${"e\u0301".repeat(2)}…`,
      );
    });
  });

  describe("with a custom length limit", () => {
    it("fits the key, clipped task title and trigger within the limit", () => {
      expect(buildThreadTitle("TFT-2", "Fix login", "Plan it", 20)).toBe(
        "TFT-2 · F… · Plan it",
      );
    });
  });
});
