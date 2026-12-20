import type { PromptDraft, PromptMention, SkillOption, Trigger } from "./model";
import { clipText } from "./util";

export function taskTitleFromPrompt(prompt: string): string | null {
  const line = prompt
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line === undefined ? null : clipText(line, 120);
}

export function promptPreview(prompt: string | PromptDraft): string {
  const text = typeof prompt === "string" ? prompt : prompt.text;
  const line = text
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  if (line === undefined) return "";
  return clipText(line.replace(/\s+/g, " "), 48);
}

export function triggerDisplayName(trigger: Pick<Trigger, "name" | "prompt">): string {
  return trigger.name.trim() || promptPreview(trigger.prompt) || "Trigger";
}

export function createTriggerId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `trigger-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isTokenBoundary(text: string, start: number, end: number): boolean {
  const before = start === 0 ? undefined : text[start - 1];
  const after = text[end];
  return (
    (before === undefined || !/[A-Za-z0-9_/\\]/.test(before)) &&
    (after === undefined || !/[A-Za-z0-9_-]/.test(after))
  );
}

/**
 * Re-anchor stored skill mentions to the current prompt text. Mentions created
 * by the picker are stored as resource metadata; when the person edits text
 * before a token, the saved range must move with it, and deleting the token
 * drops the mention.
 */
export function reconcilePromptMentions(
  text: string,
  mentions: readonly PromptMention[],
): PromptMention[] {
  const result: PromptMention[] = [];
  for (const mention of mentions) {
    const token = `${mention.resource.trigger}${mention.resource.name}`;
    let searchFrom = 0;
    while (searchFrom <= text.length) {
      const found = text.indexOf(token, searchFrom);
      if (found === -1) break;
      const end = found + token.length;
      const overlaps = result.some((existing) => found < existing.end && end > existing.start);
      if (!overlaps && isTokenBoundary(text, found, end)) {
        result.push({ start: found, end, resource: mention.resource });
        break;
      }
      searchFrom = found + 1;
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

export function addSkillMention(draft: PromptDraft, skill: SkillOption): PromptDraft {
  const token = `/${skill.name}`;
  const needsSpace = draft.text.length > 0 && !/\s$/.test(draft.text);
  const start = draft.text.length + (needsSpace ? 1 : 0);
  const text = `${draft.text}${needsSpace ? " " : ""}${token} `;
  const mention: PromptMention = {
    start,
    end: start + token.length,
    resource: {
      kind: "command",
      source: "skill",
      trigger: "/",
      name: skill.name,
      origin: skill.origin,
      label: skill.name,
      argumentHint: null,
    },
  };
  return { text, mentions: reconcilePromptMentions(text, [...draft.mentions, mention]) };
}

export function removeSkillMention(draft: PromptDraft, mention: PromptMention): PromptDraft {
  const text = draft.text.slice(0, mention.start) + draft.text.slice(mention.end);
  const mentions = draft.mentions.filter((entry) => entry.resource !== mention.resource);
  return { text, mentions: reconcilePromptMentions(text, mentions) };
}
