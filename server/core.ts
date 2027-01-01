import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { configSchema } from "./contract";
import { createTriggerRunner } from "./spawn";
import {
  DEFAULT_TASK_TYPE,
  DEFAULT_THREAD_MODE,
  DEFAULT_TRIGGER_ENVIRONMENT,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_LIMIT_LABEL,
  defaultConfig,
  multipleLinkedTasksProjectsMessage,
  isDefaultsReady,
  isTaskType,
  resolveThreadDefaults,
  triggersForTaskType,
  type AttachmentFailure,
  type BoardData,
  type BoardProject,
  type BoardRun,
  type BoardTask,
  type ModelSelection,
  type MutationResult,
  type PromptDraft,
  type PromptMention,
  type QuickAddAttachment,
  type SkillOption,
  type TaskStatus,
  type TaskSummary,
  type TaskType,
  type ThinFactoryConfig,
  type ThreadDefaults,
  type Trigger,
  type TriggerEnvironment,
} from "../shared/model";
import {
  createTriggerId,
  promptDraftsEqual,
  reconcilePromptMentions,
  taskTitleFromPrompt,
} from "../shared/prompt";
import { errorMessage } from "../shared/util";
import {
  openStore,
  toBoardRun,
  type StoredRun,
  type TaskStateInput,
  type TaskStateRow,
  type TaskStateSyncResult,
  type TaskStore,
} from "./store";
import {
  allocateTasksProjectPrefix,
  createTasksClient,
  type TasksClient,
  type TasksProject,
  type TasksTask,
} from "./tasks";

const DAY_MS = 24 * 60 * 60 * 1000;
const ARCHIVE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const BOARD_RUNS_PER_TASK_LIMIT = 20;
const MIME_PATTERN = /^(application|audio|font|image|message|model|multipart|text|video)\/[!#$&^_.+\-A-Za-z0-9]+$/;

interface StagedAttachment {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

function attachmentDisplayName(attachment: QuickAddAttachment): string {
  const pathName = attachment.path.replaceAll("\\", "/").split("/").at(-1)?.trim() ?? "";
  return (attachment.name.trim() || pathName || "attachment").slice(0, 255);
}

function normalizeAttachmentMime(...candidates: Array<string | undefined>): string {
  for (const candidate of candidates) {
    const mime = candidate?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    if (MIME_PATTERN.test(mime)) return mime;
  }
  return "application/octet-stream";
}

async function stageAttachments(
  bb: BbPluginApi,
  projectId: string,
  attachments: readonly QuickAddAttachment[],
): Promise<StagedAttachment[]> {
  const staged: StagedAttachment[] = [];
  for (const attachment of attachments) {
    const name = attachmentDisplayName(attachment);
    if (attachment.sizeBytes !== undefined && attachment.sizeBytes > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment "${name}" exceeds the ${MAX_ATTACHMENT_LIMIT_LABEL} limit.`);
    }
    let read: Awaited<ReturnType<typeof bb.sdk.projects.attachments.read>>;
    try {
      read = await bb.sdk.projects.attachments.read({
        projectId,
        path: attachment.path,
      });
    } catch (cause) {
      throw new Error(`Could not read attachment "${name}": ${errorMessage(cause)}`);
    }
    if (read.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment "${name}" exceeds the ${MAX_ATTACHMENT_LIMIT_LABEL} limit.`);
    }
    staged.push({
      name,
      mimeType: normalizeAttachmentMime(read.mimeType, attachment.mimeType),
      bytes: read.bytes,
    });
  }
  return staged;
}

async function createQuickAddRecord(args: {
  tasks: TasksClient;
  project: TasksProject | null;
  projectList: readonly TasksProject[];
  bbProject: BbProjectSummary;
  title: string;
  description: string;
  status: TaskStatus;
}): Promise<TasksTask> {
  const project =
    args.project ??
    (await args.tasks.createProject({
      name: args.bbProject.name,
      prefix: allocateTasksProjectPrefix(args.bbProject.name, args.projectList),
      linkedBbProjectId: args.bbProject.id,
    }));
  return args.tasks.createTask({
    projectId: project.id,
    title: args.title,
    description: args.description,
    status: args.status,
  });
}

async function uploadStagedAttachments(args: {
  bb: BbPluginApi;
  tasks: TasksClient;
  task: TasksTask;
  attachments: readonly StagedAttachment[];
}): Promise<AttachmentFailure[]> {
  const errors: AttachmentFailure[] = [];
  for (const attachment of args.attachments) {
    try {
      await args.tasks.uploadAttachment(args.task.id, attachment);
    } catch (cause) {
      const message = errorMessage(cause).slice(0, 500);
      errors.push({ name: attachment.name, error: message });
      args.bb.log.warn(`could not attach ${attachment.name} to ${args.task.key}: ${message}`);
    }
  }
  return errors;
}

export interface BoardGetArgs {
  projectId: string | null;
  preferredBbProjectId?: string | null;
  showArchived?: boolean;
}

export interface QuickAddArgs {
  projectId: string;
  prompt: PromptDraft | string;
  status: TaskStatus;
  taskType?: TaskType;
  triggerIds: string[];
  attachments?: QuickAddAttachment[];
  model?: ModelSelection;
}

export interface RunTaskArgs {
  taskId: string;
  name?: string;
  environment?: TriggerEnvironment;
  prompt: PromptDraft;
  model?: ModelSelection;
}

export interface RetryRunArgs {
  runId: string;
}

export interface MoveTaskArgs {
  taskId: string;
  status: TaskStatus;
}

export interface EditTaskArgs {
  taskId: string;
  prompt: PromptDraft;
}

export interface SetTaskTypeArgs {
  taskId: string;
  taskType: TaskType;
}

export interface UnarchiveTaskArgs {
  taskId: string;
}

export interface ReconcileResult {
  seeded: boolean;
  transitions: number;
  runs: BoardRun[];
}

interface ReconcileTaskChanges {
  transitions: number;
  runs: BoardRun[];
  statusSince?: Map<string, number>;
  archivedTaskIds?: Set<string>;
}

export interface ThinFactoryCore {
  reconcile(): Promise<ReconcileResult>;
  quickAdd(input: QuickAddArgs): Promise<MutationResult>;
  runTask(input: RunTaskArgs): Promise<MutationResult>;
  retryRun(input: RetryRunArgs): Promise<BoardRun>;
  recoverRuns(): Promise<BoardRun[]>;
  moveTask(input: MoveTaskArgs): Promise<MutationResult>;
  editTask(input: EditTaskArgs): Promise<TaskSummary>;
  setTaskType(input: SetTaskTypeArgs): Promise<TaskSummary>;
  unarchiveTask(input: UnarchiveTaskArgs): Promise<TaskSummary>;
  getBoard(input: BoardGetArgs): Promise<BoardData>;
  getConfig(): Promise<ThinFactoryConfig>;
  saveConfig(config: ThinFactoryConfig): Promise<ThinFactoryConfig>;
  listSkills(): Promise<{ skills: SkillOption[] }>;
  startWatcher(signal: AbortSignal): Promise<void>;
}

export interface CoreOptions {
  pollMs?: number;
  now?: () => number;
  operationTimeoutMs?: number;
  maxRunAttempts?: number;
  retryBaseDelayMs?: number;
  maxRetryDelayMs?: number;
}

function createMutex() {
  let tail: Promise<void> = Promise.resolve();
  return function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = tail.then(fn, fn);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const finish = () => {
      signal.removeEventListener("abort", finish);
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function normalizeQuickAddPrompt(prompt: PromptDraft | string): PromptDraft {
  return typeof prompt === "string" ? { text: prompt, mentions: [] } : prompt;
}

function summarizeTask(
  task: Pick<TasksTask, "id" | "key" | "title" | "status">,
  taskType: TaskType,
): TaskSummary {
  return { id: task.id, key: task.key, title: task.title, status: task.status, taskType };
}

function requireTaskType(value: unknown): TaskType {
  if (!isTaskType(value)) throw new Error("Task type must be a concrete task type.");
  return value;
}

interface BbProjectSummary {
  id: string;
  name: string;
}

async function listActiveBbProjects(bb: BbPluginApi): Promise<BbProjectSummary[]> {
  const projectList = await bb.sdk.projects.list();
  return projectList
    .map((project) => ({
      id: project.id,
      name: project.name,
      kind: (project as { kind?: string }).kind,
    }))
    .filter((project) => project.kind !== "personal")
    .map(({ id, name }) => ({ id, name }));
}

function groupTrackersByBbProject(
  projectList: readonly TasksProject[],
): Map<string, TasksProject[]> {
  const grouped = new Map<string, TasksProject[]>();
  for (const project of projectList) {
    if (project.linkedBbProjectId === null) continue;
    const existing = grouped.get(project.linkedBbProjectId);
    if (existing === undefined) grouped.set(project.linkedBbProjectId, [project]);
    else existing.push(project);
  }
  return grouped;
}

function trackerDisplayName(project: TasksProject): string {
  return `${project.name} (${project.prefix})`;
}

function duplicateTrackerMessage(trackers: readonly TasksProject[]): string {
  return multipleLinkedTasksProjectsMessage(trackers.map(trackerDisplayName));
}

function buildBoardProjects(
  bbProjectList: readonly BbProjectSummary[],
  projectList: readonly TasksProject[],
): BoardProject[] {
  const trackersByBbProject = groupTrackersByBbProject(projectList);
  return bbProjectList.map((bbProject) => {
    const linkedTrackers = trackersByBbProject.get(bbProject.id) ?? [];
    const tracker = linkedTrackers.length === 1 ? linkedTrackers[0] : null;
    return {
      id: bbProject.id,
      name: bbProject.name,
      prefix: tracker?.prefix ?? null,
      tasksProjectId: tracker?.id ?? null,
      conflictingTasksProjects:
        linkedTrackers.length > 1 ? linkedTrackers.map(trackerDisplayName) : [],
    };
  });
}

async function selectBoardProjectId(args: {
  input: BoardGetArgs;
  projects: readonly BoardProject[];
  readLastUsedProjectId: () => Promise<string | null>;
  rememberUsedProject: (projectId: string) => Promise<void>;
}): Promise<string | null> {
  if (args.input.projectId !== null) {
    if (!args.projects.some((project) => project.id === args.input.projectId)) {
      throw new Error(`Project not found: ${args.input.projectId}`);
    }
    await args.rememberUsedProject(args.input.projectId);
    return args.input.projectId;
  }
  const lastUsed = await args.readLastUsedProjectId();
  if (lastUsed !== null && args.projects.some((project) => project.id === lastUsed)) {
    return lastUsed;
  }
  const preferred = args.input.preferredBbProjectId ?? null;
  if (preferred !== null && args.projects.some((project) => project.id === preferred)) {
    return preferred;
  }
  return args.projects[0]?.id ?? null;
}

function groupRunsByTask(runs: readonly BoardRun[]): Map<string, BoardRun[]> {
  const runsByTask = new Map<string, BoardRun[]>();
  for (const run of runs) {
    const existing = runsByTask.get(run.taskId);
    if (existing === undefined) runsByTask.set(run.taskId, [run]);
    else existing.push(run);
  }
  return runsByTask;
}

function toBoardTask(args: {
  task: TasksTask;
  projectId: string;
  taskType: TaskType;
  mentions: readonly PromptMention[];
  runs: BoardRun[];
}): BoardTask {
  const promptText = args.task.description.trim() || args.task.title;
  return {
    id: args.task.id,
    projectId: args.projectId,
    key: args.task.key,
    title: args.task.title,
    prompt: {
      text: promptText,
      mentions: reconcilePromptMentions(promptText, args.mentions),
    },
    status: args.task.status,
    taskType: args.taskType,
    createdAt: args.task.createdAt,
    updatedAt: args.task.updatedAt,
    runs: args.runs,
  };
}

function linkedBbProjectForTask(
  task: TasksTask,
  projectList: readonly TasksProject[],
  trackersByBbProject: ReadonlyMap<string, TasksProject[]>,
): string | null {
  const project = projectList.find((entry) => entry.id === task.projectId);
  const linkedBbProjectId = project?.linkedBbProjectId ?? null;
  if (
    linkedBbProjectId === null ||
    (trackersByBbProject.get(linkedBbProjectId)?.length ?? 0) !== 1
  ) {
    return null;
  }
  return linkedBbProjectId;
}

async function requireRunProject(
  bb: BbPluginApi,
  tasks: TasksClient,
  task: TasksTask,
): Promise<BbProjectSummary> {
  const [bbProjectList, projectList] = await Promise.all([
    listActiveBbProjects(bb),
    tasks.listProjects(),
  ]);
  const project = projectList.find((entry) => entry.id === task.projectId);
  const linkedBbProjectId = project?.linkedBbProjectId ?? null;
  if (linkedBbProjectId === null) {
    throw new Error("The task's Tasks project is not linked to a BB project.");
  }
  const bbProject = bbProjectList.find((entry) => entry.id === linkedBbProjectId);
  if (bbProject === undefined) throw new Error(`Project not found: ${linkedBbProjectId}`);
  const linkedTrackers = groupTrackersByBbProject(projectList).get(bbProject.id) ?? [];
  if (linkedTrackers.length > 1) throw new Error(duplicateTrackerMessage(linkedTrackers));
  return bbProject;
}

function automaticTransitionTriggers(args: {
  config: ThinFactoryConfig;
  status: TaskStatus;
  taskType: TaskType;
  archived: boolean;
  firstEntry: boolean;
}): Trigger[] {
  const { config, status, taskType, archived, firstEntry } = args;
  if (archived || !config.enabledStatuses.includes(status)) return [];
  return triggersForTaskType(config.triggers[status], taskType).filter(
    (trigger) =>
      (!trigger.firstEntryOnly || firstEntry) &&
      isDefaultsReady(resolveThreadDefaults(config.defaults, trigger.model)),
  );
}

function queueTriggerRuns(args: {
  store: TaskStore;
  bbProjectId: string;
  task: TasksTask;
  taskMentions: readonly PromptMention[];
  triggers: readonly Trigger[];
  defaults: ThreadDefaults;
  modelOverride?: ModelSelection;
  statusEntryId: string;
  now: number;
}): StoredRun[] {
  return args.triggers.map((trigger) => {
    const effectiveTrigger =
      args.modelOverride === undefined ? trigger : { ...trigger, model: args.modelOverride };
    return args.store.createPendingRun({
      bbProjectId: args.bbProjectId,
      task: args.task,
      taskMentions: args.taskMentions,
      trigger: effectiveTrigger,
      defaults: resolveThreadDefaults(args.defaults, effectiveTrigger.model),
      statusEntryId: args.statusEntryId,
      now: args.now,
    });
  });
}

function seedInitialTaskStates(args: {
  store: TaskStore;
  previousStates: ReadonlyMap<string, TaskStateRow>;
  stateRows: readonly TaskStateInput[];
  taskList: readonly TasksTask[];
  signature: string;
  timestamp: number;
}): void {
  args.store.inTransaction(() => {
    args.store.syncTaskStates(args.stateRows, args.previousStates, args.timestamp);
    for (const task of args.taskList) {
      args.store.recordStatusEntry(task.id, task.status, args.timestamp);
    }
    args.store.markSeeded();
    args.store.setSignature(args.signature);
  });
}

function syncReconciledTaskStates(args: {
  store: TaskStore;
  taskList: readonly TasksTask[];
  previousStates: ReadonlyMap<string, TaskStateRow>;
  timestamp: number;
}): TaskStateSyncResult {
  return args.store.syncTaskStates(
    args.taskList.map((task) => ({
      id: task.id,
      projectId: task.projectId,
      status: task.status,
    })),
    args.previousStates,
    args.timestamp,
  );
}

function queueTransitionRuns(args: {
  store: TaskStore;
  task: TasksTask;
  taskType: TaskType;
  statusEntryId: string;
  config: ThinFactoryConfig;
  projectList: readonly TasksProject[];
  trackersByBbProject: ReadonlyMap<string, TasksProject[]>;
  archivedTaskIds: ReadonlySet<string>;
  timestamp: number;
}): StoredRun[] {
  const firstEntry = args.store.recordStatusEntry(
    args.task.id,
    args.task.status,
    args.timestamp,
  );
  const triggers = automaticTransitionTriggers({
    config: args.config,
    status: args.task.status,
    taskType: args.taskType,
    archived: args.archivedTaskIds.has(args.task.id),
    firstEntry,
  });
  if (triggers.length === 0) return [];
  const linkedBbProjectId = linkedBbProjectForTask(
    args.task,
    args.projectList,
    args.trackersByBbProject,
  );
  if (linkedBbProjectId === null) return [];
  return queueTriggerRuns({
    store: args.store,
    bbProjectId: linkedBbProjectId,
    task: args.task,
    taskMentions: args.store.getTaskPromptMentions(args.task.id),
    triggers,
    defaults: args.config.defaults,
    statusEntryId: args.statusEntryId,
    now: args.timestamp,
  });
}

function queueReconcileRuns(args: {
  store: TaskStore;
  taskList: readonly TasksTask[];
  previousStates: ReadonlyMap<string, TaskStateRow>;
  transitions: readonly TasksTask[];
  config: ThinFactoryConfig;
  projectList: readonly TasksProject[];
  trackersByBbProject: ReadonlyMap<string, TasksProject[]>;
  archivedTaskIds: ReadonlySet<string>;
  taskTypes: ReadonlyMap<string, TaskType>;
  signature: string;
  timestamp: number;
}): { pendingRuns: StoredRun[]; statusSince: Map<string, number> } {
  return args.store.inTransaction(() => {
    const syncResult = syncReconciledTaskStates({
      store: args.store,
      taskList: args.taskList,
      previousStates: args.previousStates,
      timestamp: args.timestamp,
    });
    const pendingRuns = args.transitions.flatMap((task) => {
      const statusEntryId = syncResult.entryIds.get(task.id);
      if (statusEntryId === undefined) throw new Error(`Missing status entry for ${task.key}.`);
      return queueTransitionRuns({
        store: args.store,
        task,
        taskType: args.taskTypes.get(task.id) ?? DEFAULT_TASK_TYPE,
        statusEntryId,
        config: args.config,
        projectList: args.projectList,
        trackersByBbProject: args.trackersByBbProject,
        archivedTaskIds: args.archivedTaskIds,
        timestamp: args.timestamp,
      });
    });
    args.store.setSignature(args.signature);
    return { pendingRuns, statusSince: syncResult.statusSince };
  });
}

function shouldCheckAutoArchive(
  config: ThinFactoryConfig,
  timestamp: number,
  lastCheck: number | null,
): boolean {
  if (config.autoArchiveDays <= 0) return false;
  if (lastCheck !== null && timestamp - lastCheck < ARCHIVE_CHECK_INTERVAL_MS) return false;
  return true;
}

function archiveExpiredTasks(args: {
  store: TaskStore;
  config: ThinFactoryConfig;
  taskList: readonly TasksTask[];
  currentStates: ReadonlyMap<string, number>;
  archivedTaskIds: Set<string>;
  timestamp: number;
}): boolean {
  const { config, timestamp } = args;
  if (config.autoArchiveDays <= 0) return false;
  let changed = false;
  const archiveAfterMs = config.autoArchiveDays * DAY_MS;
  for (const task of args.taskList) {
    if (
      args.archivedTaskIds.has(task.id) ||
      (task.status !== "done" && task.status !== "canceled")
    ) {
      continue;
    }
    const statusSince = args.currentStates.get(task.id) ?? timestamp;
    if (timestamp - statusSince < archiveAfterMs) continue;
    if (args.store.archiveTask(task.id, timestamp)) {
      args.archivedTaskIds.add(task.id);
      changed = true;
    }
  }
  return changed;
}

function createManualTrigger(input: RunTaskArgs, taskType: TaskType): Trigger {
  return {
    id: createTriggerId(),
    name: input.name?.trim() ?? "",
    taskType,
    environment: input.environment ?? DEFAULT_TRIGGER_ENVIRONMENT,
    mode: DEFAULT_THREAD_MODE,
    prompt: {
      text: input.prompt.text,
      mentions: reconcilePromptMentions(input.prompt.text, input.prompt.mentions),
    },
    firstEntryOnly: false,
    ...(input.model === undefined ? {} : { model: input.model }),
  };
}

function prepareQuickAdd(
  input: QuickAddArgs,
  prompt: PromptDraft,
  config: ThinFactoryConfig,
): { taskType: TaskType; selected: Trigger[]; title: string } {
  if (!config.enabledStatuses.includes(input.status)) {
    throw new Error("That status is not enabled in Thin Factory settings.");
  }
  const taskType = requireTaskType(input.taskType ?? DEFAULT_TASK_TYPE);
  const triggers = triggersForTaskType(config.triggers[input.status], taskType);
  const requestedIds = new Set(input.triggerIds);
  for (const triggerId of requestedIds) {
    if (!triggers.some((trigger) => trigger.id === triggerId)) {
      throw new Error("One of the selected triggers is no longer configured. Refresh and try again.");
    }
  }
  const selected = triggers.filter((trigger) => requestedIds.has(trigger.id));
  const title = taskTitleFromPrompt(prompt.text);
  if (title === null) throw new Error("Write a task prompt first.");
  if (
    selected.length > 0 &&
    !selected.every((trigger) =>
      isDefaultsReady(
        resolveThreadDefaults(config.defaults, input.model ?? trigger.model),
      ),
    )
  ) {
    throw new Error("Choose a default provider and model in Settings before starting threads.");
  }
  return { taskType, selected, title };
}

function persistQuickAddRunState(args: {
  store: TaskStore;
  task: TasksTask;
  taskType: TaskType;
  prompt: PromptDraft;
  selected: readonly Trigger[];
  config: ThinFactoryConfig;
  bbProjectId: string;
  modelOverride?: ModelSelection;
  timestamp: number;
}): StoredRun[] {
  return args.store.inTransaction(() => {
    const statusEntryId = args.store.upsertTaskState(args.task, args.timestamp);
    args.store.recordStatusEntry(args.task.id, args.task.status, args.timestamp);
    args.store.setTaskType(args.task.id, args.taskType);
    args.store.setTaskPromptMentions(args.task.id, args.prompt.mentions);
    return queueTriggerRuns({
      store: args.store,
      bbProjectId: args.bbProjectId,
      task: args.task,
      taskMentions: args.prompt.mentions,
      triggers: args.selected,
      defaults: args.config.defaults,
      modelOverride: args.modelOverride,
      statusEntryId,
      now: args.timestamp,
    });
  });
}

async function resolveMoveRunProject(
  tasks: TasksClient,
  task: TasksTask,
  potentialTriggers: readonly Trigger[],
): Promise<string | null> {
  if (potentialTriggers.length === 0) return null;
  const projectList = await tasks.listProjects();
  return linkedBbProjectForTask(task, projectList, groupTrackersByBbProject(projectList));
}

function queueMovedTaskRuns(args: {
  store: TaskStore;
  task: TasksTask;
  config: ThinFactoryConfig;
  taskType: TaskType;
  archived: boolean;
  linkedBbProjectId: string | null;
  timestamp: number;
}): StoredRun[] {
  return args.store.inTransaction(() => {
    const statusEntryId = args.store.upsertTaskState(args.task, args.timestamp);
    const firstEntry = args.store.recordStatusEntry(args.task.id, args.task.status, args.timestamp);
    const triggers = automaticTransitionTriggers({
      config: args.config,
      status: args.task.status,
      taskType: args.taskType,
      archived: args.archived,
      firstEntry,
    });
    if (args.linkedBbProjectId === null || triggers.length === 0) return [];
    return queueTriggerRuns({
      store: args.store,
      bbProjectId: args.linkedBbProjectId,
      task: args.task,
      taskMentions: args.store.getTaskPromptMentions(args.task.id),
      triggers,
      defaults: args.config.defaults,
      statusEntryId,
      now: args.timestamp,
    });
  });
}

function tasksSignature(tasks: readonly TasksTask[]): string {
  const snapshot = [...tasks]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((task) => ({
      id: task.id,
      projectId: task.projectId,
      key: task.key,
      title: task.title,
      description: task.description,
      status: task.status,
      priority: task.priority,
      dueDate: task.dueDate,
      parentTaskId: task.parentTaskId,
      position: task.position,
      updatedAt: task.updatedAt,
      labelIds: task.labelIds,
    }));
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

function stripLegacyThreadMode(stored: unknown): unknown {
  if (typeof stored !== "object" || stored === null) return stored;
  const record = stored as Record<string, unknown>;
  const defaults = record.defaults;
  if (typeof defaults !== "object" || defaults === null || !("mode" in defaults)) {
    return stored;
  }
  const { mode: _legacyMode, ...cleanDefaults } = defaults as Record<string, unknown>;
  return { ...record, defaults: cleanDefaults };
}

function parseStoredConfig(stored: unknown): ThinFactoryConfig | null {
  const parsed = configSchema.safeParse(stripLegacyThreadMode(stored));
  return parsed.success ? parsed.data : null;
}

export function createCore(bb: BbPluginApi, options: CoreOptions = {}): ThinFactoryCore {
  const pollMs = options.pollMs ?? 5000;
  const now = options.now ?? (() => Date.now());
  const store = openStore(bb);
  const tasks = createTasksClient(bb);
  const runner = createTriggerRunner({
    bb,
    tasks,
    store,
    now,
    operationTimeoutMs: options.operationTimeoutMs,
    maxAttempts: options.maxRunAttempts,
    retryBaseDelayMs: options.retryBaseDelayMs,
    maxRetryDelayMs: options.maxRetryDelayMs,
  });
  const runExclusive = createMutex();
  let lastAutoArchiveCheck: number | null = null;

  async function executeRuns(pendingRuns: readonly StoredRun[]): Promise<BoardRun[]> {
    const runs: BoardRun[] = [];
    for (const pending of pendingRuns) {
      runs.push(toBoardRun(await runner.execute(pending)));
    }
    return runs;
  }

  async function readConfig(): Promise<ThinFactoryConfig> {
    const stored = await bb.storage.kv.get<unknown>("config");
    if (stored === undefined) return defaultConfig();
    const parsed = parseStoredConfig(stored);
    if (parsed === null) {
      bb.log.warn("stored Thin Factory config is invalid; using defaults");
      return defaultConfig();
    }
    return parsed;
  }

  async function readLastUsedProjectId(): Promise<string | null> {
    const stored = await bb.storage.kv.get<unknown>("last-used-bb-project-id");
    return typeof stored === "string" ? stored : null;
  }

  async function rememberUsedProject(projectId: string): Promise<void> {
    await bb.storage.kv.set("last-used-bb-project-id", projectId);
  }

  async function getConfig(): Promise<ThinFactoryConfig> {
    return readConfig();
  }

  async function saveConfig(config: ThinFactoryConfig): Promise<ThinFactoryConfig> {
    const parsed = configSchema.parse(config);
    const stored = await bb.storage.kv.get<unknown>("config");
    const current = stored === undefined ? null : parseStoredConfig(stored);
    if (current !== null && isDeepStrictEqual(current, parsed)) return parsed;
    await bb.storage.kv.set("config", parsed);
    bb.realtime.publish("config-changed", { savedAt: now() });
    bb.realtime.publish("board-changed", { reason: "config" });
    return parsed;
  }

  function seedReconcile(args: {
    taskList: readonly TasksTask[];
    signature: string;
    timestamp: number;
  }): ReconcileResult {
    seedInitialTaskStates({
      store,
      previousStates: store.loadTaskStates(),
      stateRows: args.taskList.map((task) => ({
        id: task.id,
        projectId: task.projectId,
        status: task.status,
      })),
      taskList: args.taskList,
      signature: args.signature,
      timestamp: args.timestamp,
    });
    bb.realtime.publish("board-changed", { reason: "tasks" });
    return { seeded: true, transitions: 0, runs: [] };
  }

  function loadArchiveSnapshot(): {
    statusSince: Map<string, number>;
    archivedTaskIds: Set<string>;
  } {
    const statusSince = new Map<string, number>();
    for (const [taskId, state] of store.loadTaskStates()) {
      statusSince.set(taskId, state.statusSince);
    }
    return { statusSince, archivedTaskIds: store.listArchivedTaskIds() };
  }

  async function reconcileTaskChanges(args: {
    taskList: readonly TasksTask[];
    config: ThinFactoryConfig;
    archiveDue: boolean;
    signature: string;
    timestamp: number;
  }): Promise<ReconcileTaskChanges> {
    const previousStates = store.loadTaskStates();
    const transitions = args.taskList.filter((task) => {
      const previous = previousStates.get(task.id);
      return previous === undefined || previous.status !== task.status;
    });
    const archivedTaskIds =
      transitions.length > 0 || args.archiveDue
        ? store.listArchivedTaskIds()
        : undefined;
    const projectList = transitions.length === 0 ? [] : await tasks.listProjects();
    const taskTypes =
      transitions.length === 0
        ? new Map<string, TaskType>()
        : store.loadTaskTypes(transitions.map((task) => task.id));
    const queued = queueReconcileRuns({
      store,
      taskList: args.taskList,
      previousStates,
      transitions,
      config: args.config,
      projectList,
      trackersByBbProject: groupTrackersByBbProject(projectList),
      archivedTaskIds: archivedTaskIds ?? new Set<string>(),
      taskTypes,
      signature: args.signature,
      timestamp: args.timestamp,
    });
    return {
      transitions: transitions.length,
      runs: await executeRuns(queued.pendingRuns),
      statusSince: queued.statusSince,
      archivedTaskIds,
    };
  }

  const reconcile = () =>
    runExclusive(async (): Promise<ReconcileResult> => {
      const taskList = await tasks.listAllTasks();
      const previousSignature = store.getSignature();
      const timestamp = now();
      const signature = tasksSignature(taskList);

      if (!store.isSeeded()) {
        return seedReconcile({ taskList, signature, timestamp });
      }

      const config = await readConfig();
      const signatureChanged =
        previousSignature === null || signature !== previousSignature;
      const archiveDue = shouldCheckAutoArchive(config, timestamp, lastAutoArchiveCheck);
      const changes: ReconcileTaskChanges = signatureChanged
        ? await reconcileTaskChanges({
            taskList,
            config,
            archiveDue,
            signature,
            timestamp,
          })
        : {
            transitions: 0,
            runs: [],
            ...(archiveDue ? loadArchiveSnapshot() : {}),
          };

      let archiveChanged = false;
      if (archiveDue) {
        archiveChanged = archiveExpiredTasks({
          store,
          config,
          taskList,
          currentStates: changes.statusSince ?? new Map<string, number>(),
          archivedTaskIds: changes.archivedTaskIds ?? new Set<string>(),
          timestamp,
        });
        lastAutoArchiveCheck = timestamp;
      }

      if (signatureChanged || archiveChanged) {
        bb.realtime.publish("board-changed", { reason: "tasks" });
      }
      return { seeded: false, transitions: changes.transitions, runs: changes.runs };
    });

  const quickAdd = (input: QuickAddArgs) =>
    runExclusive(async (): Promise<MutationResult> => {
      const prompt = normalizeQuickAddPrompt(input.prompt);
      const bbProjectList = await listActiveBbProjects(bb);
      const bbProject = bbProjectList.find((entry) => entry.id === input.projectId);
      if (bbProject === undefined) {
        throw new Error(`Project not found: ${input.projectId}`);
      }
      const projectList = await tasks.listProjects();
      const linkedTrackers = groupTrackersByBbProject(projectList).get(bbProject.id) ?? [];
      if (linkedTrackers.length > 1) {
        throw new Error(duplicateTrackerMessage(linkedTrackers));
      }
      const project = linkedTrackers[0] ?? null;
      const config = await readConfig();
      const { taskType, selected, title } = prepareQuickAdd(input, prompt, config);
      const stagedAttachments = await stageAttachments(
        bb,
        bbProject.id,
        input.attachments ?? [],
      );
      const task = await createQuickAddRecord({
        tasks,
        project,
        projectList,
        bbProject,
        title,
        description: prompt.text.trim(),
        status: input.status,
      });
      await rememberUsedProject(bbProject.id);
      const pendingRuns = persistQuickAddRunState({
        store,
        task,
        taskType,
        prompt,
        selected,
        config,
        bbProjectId: bbProject.id,
        ...(input.model === undefined ? {} : { modelOverride: input.model }),
        timestamp: now(),
      });
      const attachmentErrors = await uploadStagedAttachments({
        bb,
        tasks,
        task,
        attachments: stagedAttachments,
      });
      const runs = await executeRuns(pendingRuns);
      bb.realtime.publish("board-changed", { projectId: bbProject.id });
      return {
        task: summarizeTask(task, taskType),
        runs,
        ...(attachmentErrors.length === 0 ? {} : { attachmentErrors }),
      };
    });

  const runTask = (input: RunTaskArgs) =>
    runExclusive(async (): Promise<MutationResult> => {
      if (input.prompt.text.trim() === "") throw new Error("Write a run prompt first.");
      const current = await tasks.getTask(input.taskId);
      if (current === null) throw new Error(`Task not found: ${input.taskId}`);
      if (store.listArchivedTaskIds().has(current.id)) {
        throw new Error("Unarchive the task before starting a run.");
      }

      const config = await readConfig();
      const defaults = resolveThreadDefaults(config.defaults, input.model);
      if (!isDefaultsReady(defaults)) {
        throw new Error(
          "Choose a default provider and model in Settings before starting threads.",
        );
      }
      const bbProject = await requireRunProject(bb, tasks, current);
      const taskType = store.getTaskType(current.id) ?? DEFAULT_TASK_TYPE;
      const trigger = createManualTrigger(input, taskType);
      const pending = store.createPendingRun({
        bbProjectId: bbProject.id,
        task: current,
        taskMentions: store.getTaskPromptMentions(current.id),
        trigger,
        defaults,
        now: now(),
      });
      const [run] = await executeRuns([pending]);
      if (run === undefined) throw new Error("The manual run could not be started.");
      bb.realtime.publish("board-changed", { projectId: bbProject.id });
      return { task: summarizeTask(current, taskType), runs: [run] };
    });

  const retryRun = (input: RetryRunArgs) =>
    runExclusive(async (): Promise<BoardRun> => {
      const stored = store.getRun(input.runId);
      if (stored === null) throw new Error(`Run not found: ${input.runId}`);
      if (stored.state === "done") return toBoardRun(stored);
      if (store.listArchivedTaskIds().has(stored.taskId)) {
        throw new Error("Unarchive the task before retrying a run.");
      }
      if (stored.launch === null) {
        throw new Error(
          "This run cannot be retried because its launch details were not saved. Start a new run instead.",
        );
      }
      const pending = stored.state === "failed" ? store.resetRunForRetry(stored.id, now()) : stored;
      const run = toBoardRun(await runner.execute(pending));
      bb.realtime.publish("board-changed", { projectId: stored.launch.bbProjectId });
      return run;
    });

  const recoverRuns = () =>
    runExclusive(async (): Promise<BoardRun[]> => {
      const pending = store
        .listRecoverableRuns(now())
        .filter((run) => run.launch !== null);
      const runs = await executeRuns(pending);
      if (runs.length > 0) bb.realtime.publish("board-changed", { reason: "run-recovery" });
      return runs;
    });

  const moveTask = (input: MoveTaskArgs) =>
    runExclusive(async (): Promise<MutationResult> => {
      const config = await readConfig();
      const current = await tasks.getTask(input.taskId);
      if (current === null) throw new Error(`Task not found: ${input.taskId}`);
      const archived = store.listArchivedTaskIds().has(current.id);
      const taskType = store.getTaskType(current.id) ?? DEFAULT_TASK_TYPE;
      const previousState = store.loadTaskStates().get(current.id);
      const recoverCurrentTransition =
        current.status === input.status &&
        store.isSeeded() &&
        previousState?.status !== current.status;
      if (current.status === input.status && !recoverCurrentTransition) {
        store.upsertTaskState(current, now());
        return { task: summarizeTask(current, taskType), runs: [] };
      }

      const updated =
        current.status === input.status
          ? current
          : await tasks.updateTask({
              taskId: input.taskId,
              status: input.status,
              authorName: "Thin Factory",
            });
      const entryTimestamp = now();
      const potentialTriggers = automaticTransitionTriggers({
        config,
        status: input.status,
        taskType,
        archived,
        firstEntry: true,
      });
      const linkedBbProjectId = await resolveMoveRunProject(tasks, updated, potentialTriggers);
      const pendingRuns = queueMovedTaskRuns({
        store,
        task: updated,
        config,
        taskType,
        archived,
        linkedBbProjectId,
        timestamp: entryTimestamp,
      });
      const runs = await executeRuns(pendingRuns);
      bb.realtime.publish("board-changed", { projectId: updated.projectId });
      return { task: summarizeTask(updated, taskType), runs };
    });

  const editTask = (input: EditTaskArgs) =>
    runExclusive(async (): Promise<TaskSummary> => {
      const text = input.prompt.text.trim();
      const title = taskTitleFromPrompt(text);
      if (title === null) throw new Error("Write a task prompt first.");
      const prompt = {
        text,
        mentions: reconcilePromptMentions(text, input.prompt.mentions),
      };
      const current = await tasks.getTask(input.taskId);
      if (current === null) throw new Error(`Task not found: ${input.taskId}`);
      const taskType = store.getTaskType(current.id) ?? DEFAULT_TASK_TYPE;
      const currentText = current.description.trim() || current.title;
      const currentPrompt = {
        text: currentText,
        mentions: reconcilePromptMentions(
          currentText,
          store.getTaskPromptMentions(current.id),
        ),
      };
      const taskFieldsChanged = current.title !== title || current.description.trim() !== text;
      if (!taskFieldsChanged && promptDraftsEqual(currentPrompt, prompt)) {
        store.upsertTaskState(current, now());
        return summarizeTask(current, taskType);
      }

      const updated = taskFieldsChanged
        ? await tasks.updateTask({
            taskId: input.taskId,
            title,
            description: text,
            authorName: "Thin Factory",
          })
        : current;
      store.setTaskPromptMentions(updated.id, prompt.mentions);
      store.upsertTaskState(updated, now());
      bb.realtime.publish("board-changed", { projectId: updated.projectId });
      return summarizeTask(updated, taskType);
    });

  const setTaskType = (input: SetTaskTypeArgs) =>
    runExclusive(async (): Promise<TaskSummary> => {
      const taskType = requireTaskType(input.taskType);
      const current = await tasks.getTask(input.taskId);
      if (current === null) throw new Error(`Task not found: ${input.taskId}`);
      const previousTaskType = store.getTaskType(current.id) ?? DEFAULT_TASK_TYPE;
      if (previousTaskType === taskType) {
        return summarizeTask(current, taskType);
      }

      store.setTaskType(current.id, taskType);
      bb.realtime.publish("board-changed", { projectId: current.projectId });
      return summarizeTask(current, taskType);
    });

  const unarchiveTask = (input: UnarchiveTaskArgs) =>
    runExclusive(async (): Promise<TaskSummary> => {
      const current = await tasks.getTask(input.taskId);
      if (current === null) throw new Error(`Task not found: ${input.taskId}`);
      const taskType = store.getTaskType(current.id) ?? DEFAULT_TASK_TYPE;
      if (!store.listArchivedTaskIds().has(current.id)) {
        return summarizeTask(current, taskType);
      }

      const timestamp = now();
      store.upsertTaskState(current, timestamp);
      store.resetStatusSince(current.id, timestamp);
      store.recordStatusEntry(current.id, current.status, timestamp);
      store.unarchiveTask(current.id);
      bb.realtime.publish("board-changed", { projectId: current.projectId });
      return summarizeTask(current, taskType);
    });

  async function loadVisibleBoardTasks(args: {
    selectedProjectId: string | null;
    selectedTrackerId: string | null;
    showArchived: boolean;
  }): Promise<TasksTask[]> {
    if (args.selectedProjectId === null || args.selectedTrackerId === null) return [];
    const taskList = await tasks.listAllTasks(args.selectedTrackerId);
    const archivedTaskIds = store.listArchivedTaskIds();
    return taskList.filter((task) => {
      const archived = archivedTaskIds.has(task.id);
      return args.showArchived ? archived : !archived;
    });
  }

  function buildBoardTasks(
    visibleTasks: readonly TasksTask[],
    projectId: string,
  ): BoardTask[] {
    if (visibleTasks.length === 0) return [];
    const visibleTaskIds = visibleTasks.map((task) => task.id);
    const taskTypes = store.loadTaskTypes(visibleTaskIds);
    const mentionsByTask = store.loadTaskPromptMentions(visibleTaskIds);
    const runsByTask = groupRunsByTask(
      store.listRunsForTasks(visibleTaskIds, BOARD_RUNS_PER_TASK_LIMIT),
    );
    return visibleTasks.map((task) =>
      toBoardTask({
        task,
        projectId,
        taskType: taskTypes.get(task.id) ?? DEFAULT_TASK_TYPE,
        mentions: mentionsByTask.get(task.id) ?? [],
        runs: runsByTask.get(task.id) ?? [],
      }),
    );
  }

  const getBoard = (input: BoardGetArgs) =>
    runExclusive(async (): Promise<BoardData> => {
      const [bbProjectList, projectList] = await Promise.all([
        listActiveBbProjects(bb),
        tasks.listProjects(),
      ]);
      const projects = buildBoardProjects(bbProjectList, projectList);
      const selectedProjectId = await selectBoardProjectId({
        input,
        projects,
        readLastUsedProjectId,
        rememberUsedProject,
      });
      const selectedProject =
        selectedProjectId === null
          ? null
          : (projects.find((project) => project.id === selectedProjectId) ?? null);
      const visibleTasks = await loadVisibleBoardTasks({
        selectedProjectId,
        selectedTrackerId: selectedProject?.tasksProjectId ?? null,
        showArchived: input.showArchived === true,
      });
      const boardTasks =
        selectedProjectId === null ? [] : buildBoardTasks(visibleTasks, selectedProjectId);
      return { projects, selectedProjectId, tasks: boardTasks };
    });

  const listSkills = async (): Promise<{ skills: SkillOption[] }> => {
    let projectId: string | null = null;
    try {
      const projectList = await tasks.listProjects();
      projectId =
        projectList.find((project) => project.linkedBbProjectId !== null)?.linkedBbProjectId ??
        null;
    } catch {
      projectId = null;
    }
    if (projectId === null) {
      const projects = await bb.sdk.projects.list({ includePersonal: true });
      const personal = projects.find(
        (project) => (project as { kind?: string }).kind === "personal",
      );
      projectId = (personal ?? projects[0])?.id ?? null;
    }
    if (projectId === null) return { skills: [] };

    const { skills: rawSkills } = await bb.sdk.skills.list({
      projectId,
      environmentId: null,
    });
    const seen = new Set<string>();
    const skills: SkillOption[] = [];
    for (const skill of rawSkills) {
      const origin: SkillOption["origin"] = skill.scope.endsWith("-project")
        ? "project"
        : "user";
      const key = `${origin}:${skill.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      skills.push({ name: skill.name, description: skill.description, origin });
    }
    skills.sort(
      (left, right) =>
        left.name.localeCompare(right.name) || left.origin.localeCompare(right.origin),
    );
    return { skills };
  };

  async function startWatcher(signal: AbortSignal): Promise<void> {
    let lastWarning: string | null = null;
    let lastRecoveryWarning: string | null = null;
    while (!signal.aborted) {
      try {
        await reconcile();
        lastWarning = null;
      } catch (cause) {
        const message = errorMessage(cause);
        if (message !== lastWarning) {
          bb.log.warn(`task watch failed: ${message}`);
          lastWarning = message;
        }
      }
      if (signal.aborted) break;
      try {
        await recoverRuns();
        lastRecoveryWarning = null;
      } catch (cause) {
        const message = errorMessage(cause);
        if (message !== lastRecoveryWarning) {
          bb.log.warn(`run recovery failed: ${message}`);
          lastRecoveryWarning = message;
        }
      }
      if (signal.aborted) break;
      await abortableSleep(pollMs, signal);
    }
  }

  return {
    reconcile,
    quickAdd,
    runTask,
    retryRun,
    recoverRuns,
    moveTask,
    editTask,
    setTaskType,
    unarchiveTask,
    getBoard,
    getConfig,
    saveConfig,
    listSkills,
    startWatcher,
  };
}
