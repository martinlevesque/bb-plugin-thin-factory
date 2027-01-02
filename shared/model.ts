export const TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export const PERMISSION_MODES = ["accept-edits", "auto", "full"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const THREAD_MODES = ["plan", "build"] as const;
export type ThreadMode = (typeof THREAD_MODES)[number];

export const DEFAULT_THREAD_MODE: ThreadMode = "plan";

export const TRIGGER_ENVIRONMENTS = ["project-checkout", "worktree"] as const;
export type TriggerEnvironment = (typeof TRIGGER_ENVIRONMENTS)[number];

export const DEFAULT_TRIGGER_ENVIRONMENT: TriggerEnvironment = "worktree";

export const RUN_STATES = ["pending", "started", "done", "failed"] as const;
export type RunState = (typeof RUN_STATES)[number];

export const TASK_TYPES = [
  "documentation",
  "task",
  "bug",
  "pr_review",
  "research",
  "investigation",
] as const;

export type TaskType = (typeof TASK_TYPES)[number];

export const ANY_TASK_TYPE = "any" as const;

export const TRIGGER_TASK_TYPES = [ANY_TASK_TYPE, ...TASK_TYPES] as const;

export type TriggerTaskType = TaskType | typeof ANY_TASK_TYPE;

export const DEFAULT_TASK_TYPE: TaskType = "task";

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENT_LIMIT_LABEL = "25 MB";

export function multipleLinkedTasksProjectsMessage(tasksProjects: readonly string[]): string {
  return `This BB project has multiple linked Tasks projects: ${tasksProjects.join(", ")}. Unlink all but one in Tasks.`;
}

export function isTaskType(value: unknown): value is TaskType {
  return typeof value === "string" && (TASK_TYPES as readonly string[]).includes(value);
}

export function taskTypeOrDefault(value: unknown): TaskType {
  return isTaskType(value) ? value : DEFAULT_TASK_TYPE;
}

export function isTriggerTaskType(value: unknown): value is TriggerTaskType {
  return (
    typeof value === "string" && (TRIGGER_TASK_TYPES as readonly string[]).includes(value)
  );
}

export function triggerMatchesTaskType(
  triggerType: TriggerTaskType,
  taskType: TaskType,
): boolean {
  return triggerType === ANY_TASK_TYPE || triggerType === taskType;
}

export function triggersForTaskType(
  triggers: readonly Trigger[],
  taskType: TaskType,
): Trigger[] {
  return triggers.filter((trigger) => triggerMatchesTaskType(trigger.taskType, taskType));
}

export type SkillOrigin = "project" | "user";

export interface SkillOption {
  name: string;
  description: string | null;
  origin: SkillOrigin;
}

export interface ThreadOption {
  id: string;
  projectId: string;
  label: string;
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

export interface PromptThreadMentionResource {
  kind: "thread";
  threadId: string;
  projectId?: string;
  label: string;
}

export type PromptMentionResource = PromptSkillMentionResource | PromptThreadMentionResource;

export interface PromptMention {
  start: number;
  end: number;
  resource: PromptMentionResource;
}

export interface PromptDraft {
  text: string;
  mentions: PromptMention[];
}

export interface ModelSelection {
  providerId: string;
  model: string;
  reasoningLevel: string;
  serviceTier?: string;
}

export interface Trigger {
  id: string;
  name: string;
  taskType: TriggerTaskType;
  environment: TriggerEnvironment;
  mode: ThreadMode;
  prompt: PromptDraft;
  firstEntryOnly: boolean;
  model?: ModelSelection;
}

export interface ThreadDefaults extends ModelSelection {
  permissionMode: PermissionMode;
}

export interface ThinFactoryConfig {
  defaults: ThreadDefaults;
  enabledStatuses: TaskStatus[];
  autoArchiveDays: number;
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
  state: RunState;
  error: string | null;
  createdAt: number;
}

export interface BoardTask {
  id: string;
  projectId: string;
  key: string;
  title: string;
  prompt: PromptDraft;
  status: TaskStatus;
  taskType: TaskType;
  createdAt: string;
  updatedAt: string;
  runs: BoardRun[];
}

export interface BoardProject {
  id: string;
  name: string;
  prefix: string | null;
  tasksProjectId: string | null;
  conflictingTasksProjects: string[];
}

export interface BoardData {
  projects: BoardProject[];
  selectedProjectId: string | null;
  tasks: BoardTask[];
}

export interface TaskDetail {
  id: string;
  projectId: string | null;
  tasksProjectId: string;
  key: string;
  title: string;
  prompt: PromptDraft;
  status: TaskStatus;
  taskType: TaskType;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  runs: BoardRun[];
}

export interface TaskSummary {
  id: string;
  key: string;
  title: string;
  status: TaskStatus;
  taskType: TaskType;
}

export interface QuickAddAttachment {
  path: string;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
}

export interface AttachmentFailure {
  name: string;
  error: string;
}

export interface MutationResult {
  task: TaskSummary;
  runs: BoardRun[];
  attachmentErrors?: AttachmentFailure[];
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
    autoArchiveDays: 0,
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

export function isModelReady(
  model: Pick<ModelSelection, "providerId" | "model"> | null | undefined,
): boolean {
  return (
    model !== null &&
    model !== undefined &&
    model.providerId.trim() !== "" &&
    model.model.trim() !== ""
  );
}

export function isDefaultsReady(defaults: Pick<ThreadDefaults, "providerId" | "model">): boolean {
  return isModelReady(defaults);
}

export function modelSelectionFromDefaults(
  defaults: Pick<ThreadDefaults, "providerId" | "model" | "reasoningLevel" | "serviceTier">,
): ModelSelection {
  return {
    providerId: defaults.providerId,
    model: defaults.model,
    reasoningLevel: defaults.reasoningLevel,
    ...(defaults.serviceTier !== undefined ? { serviceTier: defaults.serviceTier } : {}),
  };
}

export function resolveThreadDefaults(
  defaults: ThreadDefaults,
  override?: ModelSelection | null,
): ThreadDefaults {
  if (override === undefined || override === null) return defaults;
  return {
    providerId: override.providerId,
    model: override.model,
    reasoningLevel: override.reasoningLevel,
    ...(override.serviceTier !== undefined && override.serviceTier !== ""
      ? { serviceTier: override.serviceTier }
      : {}),
    permissionMode: defaults.permissionMode,
  };
}

export function enabledStatusesInOrder(config: Pick<ThinFactoryConfig, "enabledStatuses">): TaskStatus[] {
  const enabled = new Set(config.enabledStatuses);
  return TASK_STATUSES.filter((status) => enabled.has(status));
}
