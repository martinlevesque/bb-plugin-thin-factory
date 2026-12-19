export const TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  canceled: "Canceled",
};

export const PERMISSION_MODES = ["accept-edits", "auto", "full"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const TASK_TYPES = ["task", "bug", "pr_review", "research"] as const;

export type TaskType = (typeof TASK_TYPES)[number];

export const DEFAULT_TASK_TYPE: TaskType = "task";

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  task: "Task",
  bug: "Bug",
  pr_review: "PR Review",
  research: "Research",
};

export const TASK_TYPE_COLORS: Record<TaskType, string> = {
  task: "#3b82f6",
  bug: "#ef4444",
  pr_review: "#a855f7",
  research: "#f59e0b",
};

export function isTaskType(value: unknown): value is TaskType {
  return typeof value === "string" && (TASK_TYPES as readonly string[]).includes(value);
}

export function taskTypeOrDefault(value: unknown): TaskType {
  return isTaskType(value) ? value : DEFAULT_TASK_TYPE;
}

export type SkillOrigin = "project" | "user";

export interface SkillOption {
  name: string;
  description: string | null;
  origin: SkillOrigin;
}

export interface PromptSkillMentionResource {
  kind: "command";
  source: "skill";
  trigger: "/" | "$";
  name: string;
  origin: "builtin" | "project" | "user";
  label: string;
  argumentHint: string | null;
}

export interface PromptMention {
  start: number;
  end: number;
  resource: PromptSkillMentionResource;
}

export interface PromptDraft {
  text: string;
  mentions: PromptMention[];
}

export interface Trigger {
  id: string;
  name: string;
  taskType: TaskType;
  prompt: PromptDraft;
  firstEntryOnly: boolean;
}

export interface ThreadDefaults {
  providerId: string;
  model: string;
  reasoningLevel: string;
  serviceTier?: string;
  permissionMode: PermissionMode;
}

export interface ThinFactoryConfig {
  defaults: ThreadDefaults;
  enabledStatuses: TaskStatus[];
  triggers: Record<TaskStatus, Trigger[]>;
}

export interface BoardRun {
  id: string;
  taskId: string;
  taskKey: string;
  taskTitle: string;
  taskStatus: TaskStatus;
  triggerId: string;
  triggerName: string;
  threadId: string | null;
  state: "started" | "failed";
  error: string | null;
  createdAt: number;
}

export interface BoardTask {
  id: string;
  projectId: string;
  key: string;
  title: string;
  status: TaskStatus;
  taskType: TaskType;
  createdAt: string;
  updatedAt: string;
  runs: BoardRun[];
}

export interface BoardProject {
  id: string;
  name: string;
  prefix: string;
  linkedBbProjectId: string | null;
}

export interface BoardData {
  projects: BoardProject[];
  selectedProjectId: string | null;
  tasks: BoardTask[];
}

export interface TaskSummary {
  id: string;
  key: string;
  title: string;
  status: TaskStatus;
  taskType: TaskType;
}

export interface MutationResult {
  task: TaskSummary;
  runs: BoardRun[];
}

export function defaultConfig(): ThinFactoryConfig {
  return {
    defaults: {
      providerId: "",
      model: "",
      reasoningLevel: "medium",
      permissionMode: "auto",
    },
    enabledStatuses: [...TASK_STATUSES],
    triggers: {
      backlog: [],
      todo: [],
      in_progress: [],
      in_review: [],
      done: [],
      canceled: [],
    },
  };
}

export function isDefaultsReady(defaults: Pick<ThreadDefaults, "providerId" | "model">): boolean {
  return defaults.providerId.trim() !== "" && defaults.model.trim() !== "";
}

export function enabledStatusesInOrder(config: Pick<ThinFactoryConfig, "enabledStatuses">): TaskStatus[] {
  const enabled = new Set(config.enabledStatuses);
  return TASK_STATUSES.filter((status) => enabled.has(status));
}

export function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (typeof cause === "object" && cause !== null) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(cause);
}

export function clipText(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  const limit = Math.max(1, max - 1);
  return `${trimmed.slice(0, limit).trimEnd()}…`;
}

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
