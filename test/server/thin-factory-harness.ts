import { vi } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createCore } from "../../server/core";
import type { TaskStatus, ThinFactoryConfig } from "../../shared/model";
import type { TasksProject, TasksTask } from "../../server/tasks";
import {
  makeBbProject,
  makeProject,
  makeTask,
  type FakeBbProject,
} from "../fixtures";

const TASKS_ATTACHMENT_UPLOAD_PATH = "/api/v1/plugins/tasks/http/attachments/upload";

let hosts: FakePluginHost[] = [];

export function trackHost(host: FakePluginHost): void {
  hosts.push(host);
}

export async function cleanupHosts(): Promise<void> {
  for (const host of hosts) await host.harness.lifecycle.dispose();
  hosts = [];
  vi.unstubAllGlobals();
}

interface Control {
  failSpawn: ((args: unknown) => Error | null) | null;
  spawnHandler: ((args: unknown, callNumber: number) => Promise<{ id: string }>) | null;
  failAttach: boolean;
  listProjectsHandler: (() => Promise<TasksProject[]>) | null;
  listAllTasksHandler: (() => Promise<TasksTask[]>) | null;
  failUpdateAfterCommit: Error | null;
  failListProjects: unknown;
  failListAll: unknown;
  failUpload: ((fileName: string) => Error | null) | null;
}

export interface ProjectAttachmentFixture {
  projectId: string;
  path: string;
  bytes: Uint8Array;
  mimeType: string;
}

interface UploadCall {
  taskId: string;
  fileName: string;
  mime: string;
  token: string | null;
  bytes: Uint8Array;
}

export interface SetupOptions {
  config?: ThinFactoryConfig;
  bbProjects?: FakeBbProject[];
  projects?: TasksProject[];
  tasks?: TasksTask[];
  attachments?: ProjectAttachmentFixture[];
  planProviders?: string[];
  planSessionProviders?: string[];
  now?: () => number;
  operationTimeoutMs?: number;
  maxRunAttempts?: number;
  retryBaseDelayMs?: number;
  maxRetryDelayMs?: number;
}

interface TasksTestState {
  control: Control;
  projects: TasksProject[];
  tasks: TasksTask[];
  rpcCalls: Array<{ method: string; input: Record<string, unknown> }>;
  createProjectInputs: Array<Record<string, unknown>>;
  createInputs: Array<Record<string, unknown>>;
  updateInputs: Array<Record<string, unknown>>;
  attachCalls: Array<{ taskId: string; threadId: string }>;
}

function makePlanProvider(id: string, supportsPlan: boolean) {
  return {
    id,
    composerActions: supportsPlan
      ? [{ kind: "plan", command: { trigger: "/", name: "plan", trailingText: " " } }]
      : [],
  };
}

function makeProvidersSdk(
  planProviders: ReadonlySet<string>,
  planSessionProviders: ReadonlySet<string>,
) {
  return {
    list: async () => [
      makePlanProvider("codex", planProviders.has("codex")),
      makePlanProvider("opencode", planProviders.has("opencode")),
    ],
    models: async (args?: { providerId?: unknown; selectedModel?: unknown }) => {
      const providerId = String(args?.providerId ?? "");
      const model = String(args?.selectedModel ?? "gpt-5");
      return {
        models: [
          {
            id: model,
            model,
            sessionOptions: planSessionProviders.has(providerId)
              ? [
                  {
                    id: "mode",
                    label: "Session Mode",
                    category: "mode",
                    type: "select",
                    value: "build",
                    values: [
                      { id: "build", label: "build" },
                      { id: "plan", label: "plan" },
                    ],
                  },
                ]
              : [],
          },
        ],
        selectedOnlyModels: [],
      };
    },
  };
}

function makeAttachmentReader(files: readonly ProjectAttachmentFixture[]) {
  return async (args: { projectId: string; path: string }) => {
    const found = files.find(
      (entry) => entry.projectId === args.projectId && entry.path === args.path,
    );
    if (found === undefined) throw new Error("attachment not found");
    return {
      bytes: found.bytes,
      mimeType: found.mimeType,
      sizeBytes: found.bytes.byteLength,
    };
  };
}

function createFakeProject(state: TasksTestState, input: Record<string, unknown>) {
  state.createProjectInputs.push(input);
  const project = makeProject({
    id: `tp_auto_${state.createProjectInputs.length}`,
    name: String(input.name),
    prefix: String(input.prefix),
    color: String(input.color),
    folderId: input.folderId as string | null,
    linkedBbProjectId: input.linkedBbProjectId as string | null,
  });
  state.projects.push(project);
  return { project };
}

function createFakeTask(state: TasksTestState, input: Record<string, unknown>) {
  state.createInputs.push(input);
  const project = state.projects.find((entry) => entry.id === input.projectId);
  if (project === undefined) {
    return {
      ok: false,
      error: { code: "project_not_found", message: "Project not found" },
    };
  }
  const number = project.nextTaskNumber;
  project.nextTaskNumber += 1;
  const stamp = `2026-01-01T00:00:${String(number).padStart(2, "0")}.000Z`;
  const task = makeTask({
    id: `task_${number}`,
    projectId: project.id,
    number,
    key: `${project.prefix}-${number}`,
    title: String(input.title),
    description: String(input.description ?? ""),
    status: input.status as TaskStatus,
    position: number,
    createdAt: stamp,
    updatedAt: stamp,
  });
  state.tasks.push(task);
  return { ok: true, task };
}

function updateFakeTask(state: TasksTestState, input: Record<string, unknown>) {
  state.updateInputs.push(input);
  const existing = state.tasks.find((task) => task.id === input.taskId);
  if (existing === undefined) {
    return {
      ok: false,
      error: { code: "task_not_found", message: "Task not found" },
    };
  }
  const updated: TasksTask = {
    ...existing,
    ...(input.title === undefined ? {} : { title: String(input.title) }),
    ...(input.description === undefined ? {} : { description: String(input.description) }),
    ...(input.status === undefined ? {} : { status: input.status as TaskStatus }),
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
  state.tasks = state.tasks.map((task) => (task.id === updated.id ? updated : task));
  return { ok: true, task: updated };
}

function createTasksRpcHandler(state: TasksTestState) {
  return async (method: string, input: Record<string, unknown>): Promise<unknown> => {
    state.rpcCalls.push({ method, input });
    if (method === "listProjects") {
      if (state.control.listProjectsHandler !== null) {
        return { projects: await state.control.listProjectsHandler() };
      }
      if (state.control.failListProjects !== null) throw state.control.failListProjects;
      return { projects: state.projects };
    }
    if (method === "createProject") return createFakeProject(state, input);
    if (method === "listAllTasks") {
      if (state.control.failListAll !== null) throw state.control.failListAll;
      const projectId = input.projectId;
      const tasks =
        state.control.listAllTasksHandler === null
          ? state.tasks
          : await state.control.listAllTasksHandler();
      return {
        tasks:
          projectId === undefined
            ? tasks
            : tasks.filter((task) => task.projectId === projectId),
      };
    }
    if (method === "getTask") {
      return { task: state.tasks.find((task) => task.id === input.taskId) ?? null };
    }
    if (method === "createTask") return createFakeTask(state, input);
    if (method === "updateTask") {
      const result = updateFakeTask(state, input);
      if (state.control.failUpdateAfterCommit !== null) {
        const failure = state.control.failUpdateAfterCommit;
        state.control.failUpdateAfterCommit = null;
        throw failure;
      }
      return result;
    }
    if (method === "taskThreadsAttach") {
      if (state.control.failAttach) throw new Error("attach failed");
      state.attachCalls.push({
        taskId: String(input.taskId),
        threadId: String(input.threadId),
      });
      return { threadId: String(input.threadId) };
    }
    throw new Error(`unexpected tasks rpc method: ${method}`);
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function requestBodyBytes(body: RequestInit["body"]): Uint8Array {
  if (body instanceof Uint8Array) return new Uint8Array(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return new Uint8Array();
}

function makeUploadFetch(
  uploadCalls: UploadCall[],
  events: string[],
  control: Pick<Control, "failUpload">,
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (init?.method !== "POST" || url.pathname !== TASKS_ATTACHMENT_UPLOAD_PATH) {
      throw new Error(`unexpected fetch: ${init?.method ?? "GET"} ${url.pathname}`);
    }
    const fileName = url.searchParams.get("fileName") ?? "";
    const failure = control.failUpload?.(fileName);
    if (failure) return jsonResponse({ error: failure.message }, 400);
    const headers = new Headers(init?.headers);
    uploadCalls.push({
      taskId: url.searchParams.get("taskId") ?? "",
      fileName,
      mime: url.searchParams.get("mime") ?? "",
      token: headers.get("x-bb-plugin-token"),
      bytes: requestBodyBytes(init?.body),
    });
    events.push(`upload:${fileName}`);
    const attachmentId = `att_${uploadCalls.length}`;
    return jsonResponse(
      {
        attachmentId,
        url: `/api/v1/plugins/tasks/http/attachments/download?attachmentId=${attachmentId}`,
      },
      201,
    );
  });
}

function createTestSdk(args: {
  bbProjects: FakeBbProject[];
  attachmentFiles: ProjectAttachmentFixture[];
  planProviders: ReadonlySet<string>;
  planSessionProviders: ReadonlySet<string>;
  control: Control;
  handleTasksRpc: ReturnType<typeof createTasksRpcHandler>;
  spawnCalls: Array<Record<string, unknown>>;
  events: string[];
}) {
  return {
    projects: {
      list: async () => args.bbProjects,
      attachments: { read: makeAttachmentReader(args.attachmentFiles) },
    },
    providers: makeProvidersSdk(args.planProviders, args.planSessionProviders),
    plugins: {
      token: async (tokenArgs: { pluginId: string }) => ({
        ok: true as const,
        token: `token-${String(tokenArgs.pluginId)}`,
      }),
      callRpc: async (rpcArgs: { method: string; input?: unknown }) => {
        const input = (rpcArgs.input ?? {}) as Record<string, unknown>;
        return (await args.handleTasksRpc(rpcArgs.method, input)) as never;
      },
    },
    threads: {
      list: async () => [],
      experimental_listPluginMetadata: async () => ({ threads: [] }),
      spawn: async (spawnArgs: unknown) => {
        args.spawnCalls.push(spawnArgs as Record<string, unknown>);
        args.events.push("spawn");
        const failure = args.control.failSpawn?.(spawnArgs);
        if (failure) throw failure;
        if (args.control.spawnHandler !== null) {
          return args.control.spawnHandler(spawnArgs, args.spawnCalls.length);
        }
        return { id: `thr_${args.spawnCalls.length}` };
      },
    },
  };
}

export async function setup(options: SetupOptions = {}) {
  const bbProjects = options.bbProjects ? [...options.bbProjects] : [makeBbProject()];
  const attachmentFiles = options.attachments ? [...options.attachments] : [];
  const spawnCalls: Array<Record<string, unknown>> = [];
  const uploadCalls: UploadCall[] = [];
  const events: string[] = [];
  const control: Control = {
    failSpawn: null,
    spawnHandler: null,
    failAttach: false,
    listProjectsHandler: null,
    listAllTasksHandler: null,
    failUpdateAfterCommit: null,
    failListProjects: null,
    failListAll: null,
    failUpload: null,
  };
  const tasksState: TasksTestState = {
    control,
    projects: options.projects ? [...options.projects] : [makeProject()],
    tasks: options.tasks ? [...options.tasks] : [],
    rpcCalls: [],
    createProjectInputs: [],
    createInputs: [],
    updateInputs: [],
    attachCalls: [],
  };
  const {
    projects,
    attachCalls,
    createProjectInputs,
    createInputs,
    updateInputs,
    rpcCalls,
  } = tasksState;
  const handleTasksRpc = createTasksRpcHandler(tasksState);
  const planProviders = new Set(options.planProviders ?? ["codex"]);
  const planSessionProviders = new Set(options.planSessionProviders ?? []);

  const sdk = createTestSdk({
    bbProjects,
    attachmentFiles,
    planProviders,
    planSessionProviders,
    control,
    handleTasksRpc,
    spawnCalls,
    events,
  });
  const host = createFakePluginHost({ pluginId: "thin-factory", sdk });
  vi.stubGlobal("fetch", makeUploadFetch(uploadCalls, events, control));
  hosts.push(host);
  const core = createCore(host.bb, {
    now: options.now,
    operationTimeoutMs: options.operationTimeoutMs,
    maxRunAttempts: options.maxRunAttempts,
    retryBaseDelayMs: options.retryBaseDelayMs,
    maxRetryDelayMs: options.maxRetryDelayMs,
  });
  if (options.config !== undefined) await core.saveConfig(options.config);

  return {
    host,
    core,
    control,
    projects,
    attachCalls,
    createProjectInputs,
    createInputs,
    updateInputs,
    spawnCalls,
    uploadCalls,
    events,
    rpcCalls,
    get tasks() {
      return tasksState.tasks;
    },
    pushTask(task: TasksTask) {
      tasksState.tasks.push(task);
    },
    setTaskStatus(taskId: string, status: TaskStatus) {
      tasksState.tasks = tasksState.tasks.map((task) =>
        task.id === taskId ? { ...task, status } : task,
      );
    },
    editTask(taskId: string, overrides: Partial<TasksTask>) {
      tasksState.tasks = tasksState.tasks.map((task) =>
        task.id === taskId ? { ...task, ...overrides } : task,
      );
    },
    removeTask(taskId: string) {
      tasksState.tasks = tasksState.tasks.filter((task) => task.id !== taskId);
    },
  };
}

export type CoreTestContext = Awaited<ReturnType<typeof setup>>;
