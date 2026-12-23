import type {
  PromptDraft,
  PromptMention,
  PromptMentionResource,
  SkillOption,
  ThreadOption,
  Trigger,
} from "./model";
import { clipText } from "./util";

const MAX_TITLE_LENGTH = 120;
const THREAD_TITLE_SEPARATOR = " · ";

export function taskTitleFromPrompt(prompt: string): string | null {
  const line = prompt
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line === undefined ? null : clipText(line, MAX_TITLE_LENGTH);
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

function singleLineText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function buildThreadTitle(
  taskKey: string,
  taskTitle: string,
  triggerName: string,
  max = MAX_TITLE_LENGTH,
): string {
  const key = singleLineText(taskKey);
  const title = singleLineText(taskTitle);
  const trigger = singleLineText(triggerName);
  const full = [key, title, trigger]
    .filter((part) => part !== "")
    .join(THREAD_TITLE_SEPARATOR);
  if (full.length <= max) return full;

  const keyPrefix = key === "" ? "" : `${key}${THREAD_TITLE_SEPARATOR}`;
  const triggerSuffix =
    trigger === "" ? "" : `${THREAD_TITLE_SEPARATOR}${trigger}`;
  const titleBudget = max - keyPrefix.length - triggerSuffix.length;
  if (title !== "" && titleBudget >= 2) {
    return `${keyPrefix}${clipText(title, titleBudget)}${triggerSuffix}`;
  }
  if (trigger !== "") {
    const triggerBudget = max - keyPrefix.length;
    if (trigger.length <= triggerBudget) return `${keyPrefix}${trigger}`;
    if (triggerBudget >= 2) {
      return `${keyPrefix}${clipText(trigger, triggerBudget)}`;
    }
  }
  return clipText(key || trigger || title, max);
}

export function createTriggerId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `trigger-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isTokenBoundary(
  text: string,
  start: number,
  end: number,
  kind: PromptMentionResource["kind"],
): boolean {
  const before = start === 0 ? undefined : text[start - 1];
  const after = text[end];
  const beforePattern = kind === "thread" ? /[A-Za-z0-9_/@\\]/ : /[A-Za-z0-9_/\\]/;
  const afterPattern = kind === "thread" ? /[A-Za-z0-9_:-]/ : /[A-Za-z0-9_-]/;
  return (
    (before === undefined || !beforePattern.test(before)) &&
    (after === undefined || !afterPattern.test(after))
  );
}

export function promptMentionToken(resource: PromptMentionResource): string {
  return resource.kind === "thread"
    ? `@thread:${resource.threadId}`
    : `${resource.trigger}${resource.name}`;
}

export function promptMentionDisplayText(resource: PromptMentionResource): string {
  return resource.kind === "thread" ? `@${resource.label}` : promptMentionToken(resource);
}

/**
 * Re-anchor stored mentions to the current prompt text. Mentions created by
 * the picker are stored as resource metadata; when the person edits text
 * before a token, the saved range must move with it, and deleting the token
 * drops the mention.
 */
export function reconcilePromptMentions(
  text: string,
  mentions: readonly PromptMention[],
): PromptMention[] {
  const result: PromptMention[] = [];
  for (const mention of mentions) {
    const token = promptMentionToken(mention.resource);
    let searchFrom = 0;
    while (searchFrom <= text.length) {
      const found = text.indexOf(token, searchFrom);
      if (found === -1) break;
      const end = found + token.length;
      const overlaps = result.some((existing) => found < existing.end && end > existing.start);
      if (!overlaps && isTokenBoundary(text, found, end, mention.resource.kind)) {
        result.push({ start: found, end, resource: mention.resource });
        break;
      }
      searchFrom = found + 1;
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

export function promptDraftsEqual(left: PromptDraft, right: PromptDraft): boolean {
  if (left.text !== right.text) return false;
  const leftMentions = reconcilePromptMentions(left.text, left.mentions);
  const rightMentions = reconcilePromptMentions(right.text, right.mentions);
  return JSON.stringify(leftMentions) === JSON.stringify(rightMentions);
}

export interface MentionQuery {
  start: number;
  end: number;
  query: string;
}

export type SkillQuery = MentionQuery;
export type ThreadQuery = MentionQuery;

function findQuery(
  text: string,
  caret: number,
  pattern: RegExp,
  queryCharacter: RegExp,
): MentionQuery | null {
  if (!Number.isInteger(caret) || caret < 0 || caret > text.length) return null;
  const match = pattern.exec(text.slice(0, caret));
  const token = match?.[1];
  if (token === undefined) return null;
  let end = caret;
  while (end < text.length && queryCharacter.test(text[end]!)) end += 1;
  return { start: caret - token.length, end, query: token.slice(1) };
}

export function findSkillQuery(text: string, caret: number): SkillQuery | null {
  return findQuery(
    text,
    caret,
    /(?:^|[^A-Za-z0-9_/\\])(\/[A-Za-z0-9_-]*)$/,
    /[A-Za-z0-9_-]/,
  );
}

export function findThreadQuery(text: string, caret: number): ThreadQuery | null {
  return findQuery(
    text,
    caret,
    /(?:^|[^A-Za-z0-9_/@\\])(@[A-Za-z0-9_:-]*)$/,
    /[A-Za-z0-9_:-]/,
  );
}

function addMention(
  draft: PromptDraft,
  token: string,
  resource: PromptMentionResource,
  range?: Pick<PromptMention, "start" | "end">,
): PromptDraft {
  const replaceStart = range?.start ?? draft.text.length;
  const replaceEnd = range?.end ?? replaceStart;
  const before = draft.text.slice(0, replaceStart);
  const after = draft.text.slice(replaceEnd);
  const needsLeadingSpace = range === undefined && before.length > 0 && !/\s$/.test(before);
  const leadingSpace = needsLeadingSpace ? " " : "";
  const trailingSpace = /^\s/.test(after) ? "" : " ";
  const start = replaceStart + leadingSpace.length;
  const text = `${before}${leadingSpace}${token}${trailingSpace}${after}`;
  const mention: PromptMention = {
    start,
    end: start + token.length,
    resource,
  };
  const existingMentions = reconcilePromptMentions(draft.text, draft.mentions).filter(
    (entry) => entry.end <= replaceStart || entry.start >= replaceEnd,
  );
  const mentions = [...existingMentions, mention].sort((a, b) => a.start - b.start);
  return { text, mentions: reconcilePromptMentions(text, mentions) };
}

export function addSkillMention(
  draft: PromptDraft,
  skill: SkillOption,
  range?: Pick<PromptMention, "start" | "end">,
): PromptDraft {
  return addMention(
    draft,
    `/${skill.name}`,
    {
      kind: "command",
      source: "skill",
      trigger: "/",
      name: skill.name,
      origin: skill.origin,
      label: skill.name,
      argumentHint: null,
    },
    range,
  );
}

export function addThreadMention(
  draft: PromptDraft,
  thread: ThreadOption,
  range?: Pick<PromptMention, "start" | "end">,
): PromptDraft {
  return addMention(
    draft,
    `@thread:${thread.id}`,
    {
      kind: "thread",
      threadId: thread.id,
      projectId: thread.projectId,
      label: thread.label,
    },
    range,
  );
}

export function removePromptMention(draft: PromptDraft, mention: PromptMention): PromptDraft {
  const text = draft.text.slice(0, mention.start) + draft.text.slice(mention.end);
  const mentions = draft.mentions.filter((entry) => entry.resource !== mention.resource);
  return { text, mentions: reconcilePromptMentions(text, mentions) };
}

export function removeSkillMention(draft: PromptDraft, mention: PromptMention): PromptDraft {
  return removePromptMention(draft, mention);
}

export function removeThreadMention(draft: PromptDraft, mention: PromptMention): PromptDraft {
  return removePromptMention(draft, mention);
}
