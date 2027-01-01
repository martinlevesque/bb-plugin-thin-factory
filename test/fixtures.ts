import {
  TASK_STATUSES,
  type BoardProject,
  type BoardRun,
  type BoardTask,
  type ModelSelection,
  type PromptDraft,
  type PromptMention,
  type SkillOption,
  type TaskStatus,
  type ThinFactoryConfig,
  type ThreadDefaults,
  type ThreadOption,
  type Trigger,
} from "../shared/model";
import type { TasksProject, TasksTask } from "../server/tasks";

export interface FakeBbProjectSource {
  id: string;
  projectId: string;
  hostId: string;
  path: string;
  type: "local_path";
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FakeBbProject {
  id: string;
  name: string;
  kind?: "standard" | "personal";
  sources: FakeBbProjectSource[];
}

export function makeBbProject(overrides: Partial<FakeBbProject> = {}): FakeBbProject {
  return {
    id: "proj_1",
    name: "Thin Tracker",
    kind: "standard",
    sources: [
      {
        id: "src_1",
        projectId: "proj_1",
        hostId: "host_1",
        path: "/repo",
        type: "local_path",
        isDefault: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    ...overrides,
  };
}

export function makeBoardProject(overrides: Partial<BoardProject> = {}): BoardProject {
  return {
    id: "proj_1",
    name: "Thin Tracker",
    prefix: "TFT",
    tasksProjectId: "tp_1",
    conflictingTasksProjects: [],
    ...overrides,
  };
}

export function makeProject(overrides: Partial<TasksProject> = {}): TasksProject {
  return {
    id: "tp_1",
    name: "Thin Tracker",
    prefix: "TFT",
    linkedBbProjectId: "proj_1",
    color: "violet",
    folderId: null,
    nextTaskNumber: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeTask(overrides: Partial<TasksTask> = {}): TasksTask {
  return {
    id: "task_1",
    projectId: "tp_1",
    number: 1,
    key: "TFT-1",
    title: "Fix login",
    description: "Reproduce and fix it.",
    status: "todo",
    priority: "none",
    dueDate: null,
    parentTaskId: null,
    position: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    labelIds: [],
    ...overrides,
  };
}

export function makeBoardRun(overrides: Partial<BoardRun> = {}): BoardRun {
  return {
    id: "run_1",
    taskId: "task_1",
    taskKey: "TFT-1",
    taskTitle: "Fix login",
    taskStatus: "todo",
    triggerId: "s1",
    triggerName: "Plan it",
    threadId: "thr_1",
    state: "started",
    error: null,
    createdAt: 1,
    ...overrides,
  };
}

export function makeBoardTask(overrides: Partial<BoardTask> = {}): BoardTask {
  return {
    id: "task_1",
    projectId: "proj_1",
    key: "TFT-1",
    title: "Fix login",
    prompt: { text: "Fix login", mentions: [] },
    status: "todo",
    taskType: "task",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    runs: [],
    ...overrides,
  };
}

export function makeSkillMention(
  name: string,
  origin: "builtin" | "project" | "user" = "project",
): PromptDraft {
  const token = `/${name}`;
  const mention: PromptMention = {
    start: 0,
    end: token.length,
    resource: {
      kind: "command",
      source: "skill",
      trigger: "/",
      name,
      origin,
      label: name,
      argumentHint: null,
    },
  };
  return { text: `${token} do the work`, mentions: [mention] };
}

export function makeModelSelection(
  overrides: Partial<ModelSelection> = {},
): ModelSelection {
  return {
    providerId: "opencode",
    model: "gpt-5-mini",
    reasoningLevel: "low",
    serviceTier: "default",
    ...overrides,
  };
}

export function makeTrigger(overrides: Partial<Trigger> & { id: string }): Trigger {
  return {
    name: "Plan it",
    taskType: "task",
    environment: "worktree",
    mode: "plan",
    prompt: makeSkillMention("plan-the-work"),
    firstEntryOnly: true,
    ...overrides,
  };
}

export function makeConfig(
  overrides: {
    defaults?: Partial<ThreadDefaults>;
    enabledStatuses?: TaskStatus[];
    autoArchiveDays?: number;
    triggers?: Partial<Record<TaskStatus, Trigger[]>>;
  } = {},
): ThinFactoryConfig {
  return {
    defaults: {
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
      permissionMode: "auto",
      ...overrides.defaults,
    },
    enabledStatuses: overrides.enabledStatuses ?? [...TASK_STATUSES],
    autoArchiveDays: overrides.autoArchiveDays ?? 0,
    triggers: {
      backlog: [],
      todo: [],
      in_progress: [],
      in_review: [],
      done: [],
      canceled: [],
      ...overrides.triggers,
    },
  };
}

export function makeSkill(
  name: string,
  origin: SkillOption["origin"] = "project",
  description: string | null = null,
): SkillOption {
  return { name, origin, description };
}

export function makeThread(
  id = "thr_1",
  label = "Thread",
  projectId = "proj_1",
): ThreadOption {
  return { id, label, projectId };
}
