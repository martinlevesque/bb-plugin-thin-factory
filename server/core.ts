import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { configSchema } from "./contract";
import { spawnTrigger } from "./spawn";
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
  triggersForTaskType,
  type AttachmentFailure,
  type BoardData,
  type BoardProject,
  type BoardRun,
  type BoardTask,
  type MutationResult,
  type PromptDraft,
  type QuickAddAttachment,
  type SkillOption,
  type TaskStatus,
  type TaskSummary,
  type TaskType,
  type ThinFactoryConfig,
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
import { openStore } from "./store";
import {
  allocateTasksProjectPrefix,
  createTasksClient,
  type TasksProject,
  type TasksTask,
} from "./tasks";

const DAY_MS = 24 * 60 * 60 * 1000;
const ARCHIVE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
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
}

export interface RunTaskArgs {
  taskId: string;
  name?: string;
  environment?: TriggerEnvironment;
  prompt: PromptDraft;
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

export interface ThinFactoryCore {
  reconcile(): Promise<ReconcileResult>;
  quickAdd(input: QuickAddArgs): Promise<MutationResult>;
  runTask(input: RunTaskArgs): Promise<MutationResult>;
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

export function createCore(bb: BbPluginApi, options: CoreOptions = {}): ThinFactoryCore {
  const pollMs = options.pollMs ?? 5000;
  const now = options.now ?? (() => Date.now());
  const store = openStore(bb);
  const tasks = createTasksClient(bb);
  const runExclusive = createMutex();
  let lastAutoArchiveCheck: number | null = null;

  async function readConfig(): Promise<ThinFactoryConfig> {
    const stored = await bb.storage.kv.get<unknown>("config");
    if (stored === undefined) return defaultConfig();
    const normalized = stripLegacyThreadMode(stored);
    const parsed = configSchema.safeParse(normalized);
    if (!parsed.success) {
      bb.log.warn("stored Thin Factory config is invalid; using defaults");
      return defaultConfig();
    }
    return parsed.data;
  }

  async function readLastUsedProjectId(): Promise<string | null> {
    const stored = await bb.storage.kv.get<unknown>("last-used-bb-project-id");
    return typeof stored === "string" ? stored : null;
  }

  async function rememberUsedProject(projectId: string): Promise<void> {
    await bb.storage.kv.set("last-used-bb-project-id", projectId);
  }

  async function listActiveBbProjects(): Promise<Array<{ id: string; name: string }>> {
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

  async function getConfig(): Promise<ThinFactoryConfig> {
    return readConfig();
  }

  async function saveConfig(config: ThinFactoryConfig): Promise<ThinFactoryConfig> {
    const parsed = configSchema.parse(config);
    await bb.storage.kv.set("config", parsed);
    bb.realtime.publish("config-changed", { savedAt: now() });
    bb.realtime.publish("board-changed", { reason: "config" });
    return parsed;
  }

  const reconcile = () =>
    runExclusive(async (): Promise<ReconcileResult> => {
      const projectList = await tasks.listProjects();
      const trackersByBbProject = groupTrackersByBbProject(projectList);
      const taskList = await tasks.listAllTasks();
      const config = await readConfig();
      const seeded = store.isSeeded();
      const previousStates = store.loadTaskStates();
      const archivedTaskIds = store.listArchivedTaskIds();
      const previousSignature = store.getSignature();
      const timestamp = now();
      const signature = tasksSignature(taskList);
      const stateRows = taskList.map((task) => ({
        id: task.id,
        projectId: task.projectId,
        status: task.status,
      }));

      if (!seeded) {
        store.replaceTaskStates(stateRows, timestamp);
        for (const task of taskList) {
          store.recordStatusEntry(task.id, task.status, timestamp);
        }
        store.markSeeded();
        store.setSignature(signature);
        bb.realtime.publish("board-changed", { reason: "tasks" });
        return { seeded: true, transitions: 0, runs: [] };
      }

      const transitions = taskList.filter((task) => {
        const previous = previousStates.get(task.id);
        return previous === undefined || previous.status !== task.status;
      });
      store.replaceTaskStates(stateRows, timestamp);
      const currentStates = store.loadTaskStates();

      const runs: BoardRun[] = [];
      const projectById = new Map(projectList.map((project) => [project.id, project]));
      const enabled = new Set(config.enabledStatuses);
      const defaultsReady = isDefaultsReady(config.defaults);
      const taskTypes = store.loadTaskTypes();

      for (const task of transitions) {
        const firstEntry = store.recordStatusEntry(task.id, task.status, timestamp);
        if (archivedTaskIds.has(task.id)) continue;
        if (!enabled.has(task.status)) continue;
        const taskType = taskTypes.get(task.id) ?? DEFAULT_TASK_TYPE;
        const triggers = triggersForTaskType(config.triggers[task.status], taskType);
        if (triggers.length === 0 || !defaultsReady) continue;
        const project = projectById.get(task.projectId);
        const linkedBbProjectId = project?.linkedBbProjectId ?? null;
        if (
          linkedBbProjectId === null ||
          (trackersByBbProject.get(linkedBbProjectId)?.length ?? 0) !== 1
        ) {
          continue;
        }
        for (const trigger of triggers) {
          if (trigger.firstEntryOnly && !firstEntry) continue;
          runs.push(
            await spawnTrigger({
              bb,
              tasks,
              store,
              config,
              bbProjectId: linkedBbProjectId,
              task,
              taskMentions: store.getTaskPromptMentions(task.id),
              trigger,
              now,
            }),
          );
        }
      }

      let archivesChanged = false;
      if (
        config.autoArchiveDays > 0 &&
        (lastAutoArchiveCheck === null ||
          timestamp - lastAutoArchiveCheck >= ARCHIVE_CHECK_INTERVAL_MS)
      ) {
        const archiveAfterMs = config.autoArchiveDays * DAY_MS;
        for (const task of taskList) {
          if (
            archivedTaskIds.has(task.id) ||
            (task.status !== "done" && task.status !== "canceled")
          ) {
            continue;
          }
          const statusSince = currentStates.get(task.id)?.statusSince ?? timestamp;
          if (timestamp - statusSince < archiveAfterMs) continue;
          if (store.archiveTask(task.id, timestamp)) {
            archivedTaskIds.add(task.id);
            archivesChanged = true;
          }
        }
        lastAutoArchiveCheck = timestamp;
      }

      store.setSignature(signature);
      if (signature !== previousSignature || transitions.length > 0 || archivesChanged) {
        bb.realtime.publish("board-changed", { reason: "tasks" });
      }
      return { seeded: false, transitions: transitions.length, runs };
    });

  const quickAdd = (input: QuickAddArgs) =>
    runExclusive(async (): Promise<MutationResult> => {
      const prompt = normalizeQuickAddPrompt(input.prompt);
      const bbProjectList = await listActiveBbProjects();
      const bbProject = bbProjectList.find((entry) => entry.id === input.projectId);
      if (bbProject === undefined) {
        throw new Error(`Project not found: ${input.projectId}`);
      }
      const projectList = await tasks.listProjects();
      const linkedTrackers = groupTrackersByBbProject(projectList).get(bbProject.id) ?? [];
      if (linkedTrackers.length > 1) {
        throw new Error(duplicateTrackerMessage(linkedTrackers));
      }
      let project = linkedTrackers[0] ?? null;
      const config = await readConfig();
      if (!config.enabledStatuses.includes(input.status)) {
        throw new Error("That status is not enabled in Thin Factory settings.");
      }
      const taskType = requireTaskType(input.taskType ?? DEFAULT_TASK_TYPE);
      const triggers = triggersForTaskType(config.triggers[input.status], taskType);
      const requestedIds = new Set(input.triggerIds);
      for (const triggerId of requestedIds) {
        if (!triggers.some((trigger) => trigger.id === triggerId)) {
          throw new Error(
            "One of the selected triggers is no longer configured. Refresh and try again.",
          );
        }
      }
      const selected = triggers.filter((trigger) => requestedIds.has(trigger.id));
      const title = taskTitleFromPrompt(prompt.text);
      if (title === null) throw new Error("Write a task prompt first.");
      if (selected.length > 0 && !isDefaultsReady(config.defaults)) {
        throw new Error(
          "Choose a default provider and model in Settings before starting threads.",
        );
      }
      const stagedAttachments = await stageAttachments(
        bb,
        bbProject.id,
        input.attachments ?? [],
      );
      if (project === null) {
        project = await tasks.createProject({
          name: bbProject.name,
          prefix: allocateTasksProjectPrefix(bbProject.name, projectList),
          linkedBbProjectId: bbProject.id,
        });
      }

      const task = await tasks.createTask({
        projectId: project.id,
        title,
        description: prompt.text.trim(),
        status: input.status,
      });
      await rememberUsedProject(bbProject.id);
      store.upsertTaskState(task, now());
      store.recordStatusEntry(task.id, task.status, now());
      store.setTaskType(task.id, taskType);
      store.setTaskPromptMentions(task.id, prompt.mentions);

      const attachmentErrors: AttachmentFailure[] = [];
      for (const attachment of stagedAttachments) {
        try {
          await tasks.uploadAttachment(task.id, attachment);
        } catch (cause) {
          const message = errorMessage(cause).slice(0, 500);
          attachmentErrors.push({ name: attachment.name, error: message });
          bb.log.warn(
            `could not attach ${attachment.name} to ${task.key}: ${message}`,
          );
        }
      }

      const runs: BoardRun[] = [];
      if (selected.length > 0) {
        for (const trigger of selected) {
          runs.push(
            await spawnTrigger({
              bb,
              tasks,
              store,
              config,
              bbProjectId: bbProject.id,
              task,
              taskMentions: prompt.mentions,
              trigger,
              now,
            }),
          );
        }
      }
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
      if (!isDefaultsReady(config.defaults)) {
        throw new Error(
          "Choose a default provider and model in Settings before starting threads.",
        );
      }
      const [bbProjectList, projectList] = await Promise.all([
        listActiveBbProjects(),
        tasks.listProjects(),
      ]);
      const project = projectList.find((entry) => entry.id === current.projectId);
      const linkedBbProjectId = project?.linkedBbProjectId ?? null;
      if (linkedBbProjectId === null) {
        throw new Error("The task's Tasks project is not linked to a BB project.");
      }
      const bbProject = bbProjectList.find((entry) => entry.id === linkedBbProjectId);
      if (bbProject === undefined) {
        throw new Error(`Project not found: ${linkedBbProjectId}`);
      }
      const linkedTrackers = groupTrackersByBbProject(projectList).get(bbProject.id) ?? [];
      if (linkedTrackers.length > 1) {
        throw new Error(duplicateTrackerMessage(linkedTrackers));
      }

      const taskType = store.getTaskType(current.id) ?? DEFAULT_TASK_TYPE;
      const trigger: Trigger = {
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
      };
      const run = await spawnTrigger({
        bb,
        tasks,
        store,
        config,
        bbProjectId: bbProject.id,
        task: current,
        taskMentions: store.getTaskPromptMentions(current.id),
        trigger,
        now,
      });
      bb.realtime.publish("board-changed", { projectId: bbProject.id });
      return { task: summarizeTask(current, taskType), runs: [run] };
    });

  const moveTask = (input: MoveTaskArgs) =>
    runExclusive(async (): Promise<MutationResult> => {
      const config = await readConfig();
      const current = await tasks.getTask(input.taskId);
      if (current === null) throw new Error(`Task not found: ${input.taskId}`);
      const archived = store.listArchivedTaskIds().has(current.id);
      const taskType = store.getTaskType(current.id) ?? DEFAULT_TASK_TYPE;
      if (current.status === input.status) {
        store.upsertTaskState(current, now());
        return { task: summarizeTask(current, taskType), runs: [] };
      }

      const updated = await tasks.updateTask({
        taskId: input.taskId,
        status: input.status,
        authorName: "Thin Factory",
      });
      const entryTimestamp = now();
      store.upsertTaskState(updated, entryTimestamp);
      const firstEntry = store.recordStatusEntry(updated.id, updated.status, entryTimestamp);

      const runs: BoardRun[] = [];
      const triggers = triggersForTaskType(config.triggers[input.status], taskType);
      if (
        !archived &&
        config.enabledStatuses.includes(input.status) &&
        triggers.length > 0 &&
        isDefaultsReady(config.defaults)
      ) {
        const projectList = await tasks.listProjects();
        const trackersByBbProject = groupTrackersByBbProject(projectList);
        const project = projectList.find((entry) => entry.id === updated.projectId);
        const linkedBbProjectId = project?.linkedBbProjectId ?? null;
        if (
          linkedBbProjectId !== null &&
          (trackersByBbProject.get(linkedBbProjectId)?.length ?? 0) === 1
        ) {
          for (const trigger of triggers) {
            if (trigger.firstEntryOnly && !firstEntry) continue;
            runs.push(
              await spawnTrigger({
                bb,
                tasks,
                store,
                config,
                bbProjectId: linkedBbProjectId,
                task: updated,
                taskMentions: store.getTaskPromptMentions(updated.id),
                trigger,
                now,
              }),
            );
          }
        }
      }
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

  const getBoard = (input: BoardGetArgs) =>
    runExclusive(async (): Promise<BoardData> => {
      const [bbProjectList, projectList] = await Promise.all([
        listActiveBbProjects(),
        tasks.listProjects(),
      ]);
      const trackersByBbProject = groupTrackersByBbProject(projectList);
      const projects: BoardProject[] = bbProjectList.map((bbProject) => {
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

      let selectedProjectId: string | null = null;
      if (input.projectId !== null) {
        if (!projects.some((project) => project.id === input.projectId)) {
          throw new Error(`Project not found: ${input.projectId}`);
        }
        selectedProjectId = input.projectId;
        await rememberUsedProject(selectedProjectId);
      } else {
        const lastUsed = await readLastUsedProjectId();
        if (lastUsed !== null && projects.some((project) => project.id === lastUsed)) {
          selectedProjectId = lastUsed;
        }
        const preferred = input.preferredBbProjectId ?? null;
        if (
          selectedProjectId === null &&
          preferred !== null &&
          projects.some((project) => project.id === preferred)
        ) {
          selectedProjectId = preferred;
        }
        if (selectedProjectId === null) {
          selectedProjectId = projects[0]?.id ?? null;
        }
      }

      const taskTypes = store.loadTaskTypes();
      const runsByTask = new Map<string, BoardRun[]>();
      for (const run of store.listRuns()) {
        const existing = runsByTask.get(run.taskId);
        if (existing === undefined) runsByTask.set(run.taskId, [run]);
        else existing.push(run);
      }

      const selectedProject =
        selectedProjectId === null
          ? null
          : (projects.find((project) => project.id === selectedProjectId) ?? null);
      const selectedTrackerId = selectedProject?.tasksProjectId ?? null;
      const taskList =
        selectedTrackerId === null ? [] : await tasks.listAllTasks(selectedTrackerId);
      const archivedTaskIds = store.listArchivedTaskIds();
      const boardTasks: BoardTask[] =
        selectedProjectId === null
          ? []
          : taskList
              .filter((task) =>
                input.showArchived === true
                  ? archivedTaskIds.has(task.id)
                  : !archivedTaskIds.has(task.id),
              )
              .map((task) => {
                const promptText = task.description.trim() || task.title;
                return {
                  id: task.id,
                  projectId: selectedProjectId,
                  key: task.key,
                  title: task.title,
                  prompt: {
                    text: promptText,
                    mentions: reconcilePromptMentions(
                      promptText,
                      store.getTaskPromptMentions(task.id),
                    ),
                  },
                  status: task.status,
                  taskType: taskTypes.get(task.id) ?? DEFAULT_TASK_TYPE,
                  createdAt: task.createdAt,
                  updatedAt: task.updatedAt,
                  runs: runsByTask.get(task.id) ?? [],
                };
              });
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
      await abortableSleep(pollMs, signal);
    }
  }

  return {
    reconcile,
    quickAdd,
    runTask,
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
