import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import { createCore } from "../../server/core";
import { configSchema, rpcContract } from "../../server/contract";
import { openStore, type StoredRun } from "../../server/store";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_LIMIT_LABEL,
  TASK_STATUSES,
  TASK_TYPES,
  type PromptDraft,
  type QuickAddAttachment,
  type SkillOption,
  type TaskStatus,
  type ThinFactoryConfig,
} from "../../shared/model";
import {
  TASKS_UNAVAILABLE_MESSAGE,
  type TasksProject,
  type TasksTask,
} from "../../server/tasks";
import {
  makeBbProject,
  makeConfig,
  makeModelSelection,
  makeProject,
  makeTrigger,
  makeTask,
  type FakeBbProject,
} from "../fixtures";

type Core = ReturnType<typeof createCore>;
type ReconcileResult = Awaited<ReturnType<Core["reconcile"]>>;
type QuickAddResult = Awaited<ReturnType<Core["quickAdd"]>>;
type RunTaskResult = Awaited<ReturnType<Core["runTask"]>>;
type MoveTaskResult = Awaited<ReturnType<Core["moveTask"]>>;
type EditTaskResult = Awaited<ReturnType<Core["editTask"]>>;
type SetTaskTypeResult = Awaited<ReturnType<Core["setTaskType"]>>;
type BoardResult = Awaited<ReturnType<Core["getBoard"]>>;

const DUPLICATE_LINK_ERROR =
  "This BB project has multiple linked Tasks projects: Darkknight (DAR), Default (DEF). Unlink all but one in Tasks.";
const TASKS_ATTACHMENT_UPLOAD_PATH = "/api/v1/plugins/tasks/http/attachments/upload";
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const ARCHIVE_TEST_START = Date.UTC(2026, 0, 1);

function makeDuplicateLinkedProjects(): TasksProject[] {
  return [
    makeProject({ name: "Darkknight", prefix: "DAR" }),
    makeProject({ id: "tp_2", name: "Default", prefix: "DEF" }),
  ];
}

let hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts) await host.harness.lifecycle.dispose();
  hosts = [];
  vi.unstubAllGlobals();
});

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

interface ProjectAttachmentFixture {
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

interface SetupOptions {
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

async function setup(options: SetupOptions = {}) {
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

type CoreTestContext = Awaited<ReturnType<typeof setup>>;

interface StoredTaskStateRow {
  task_id: string;
  project_id: string;
  status: TaskStatus;
  status_since: number;
  status_entry_id: string;
  updated_at: number;
}

function sqliteChangeCount(ctx: CoreTestContext): number {
  const row = ctx.host.bb.storage
    .database()
    .prepare("SELECT total_changes() AS changes")
    .get() as { changes: number };
  return row.changes;
}

function readTaskStateRows(ctx: CoreTestContext): StoredTaskStateRow[] {
  return ctx.host.bb.storage
    .database()
    .prepare(
      `SELECT task_id, project_id, status, status_since, status_entry_id, updated_at
       FROM task_state ORDER BY task_id`,
    )
    .all() as StoredTaskStateRow[];
}

function captureSqliteStatements(ctx: CoreTestContext) {
  const db = ctx.host.bb.storage.database();
  const originalPrepare = db.prepare;
  const statements: string[] = [];
  const mutableDb = db as unknown as { prepare: (sql: string) => unknown };
  mutableDb.prepare = (sql: string) => {
    statements.push(sql);
    return originalPrepare.call(db, sql);
  };
  return {
    statements,
    restore() {
      mutableDb.prepare = originalPrepare;
    },
  };
}

function makeStoredRun(
  ctx: CoreTestContext,
  task: TasksTask,
  index: number,
  now: number,
): StoredRun {
  return openStore(ctx.host.bb).createPendingRun({
    bbProjectId: "proj_1",
    task,
    trigger: makeTrigger({
      id: `trigger_${index}`,
      name: `Run ${index}`,
      prompt: { text: "Run it", mentions: [] },
    }),
    defaults: makeConfig().defaults,
    statusEntryId: `entry_${index}`,
    now,
  });
}

function savePendingRun(ctx: CoreTestContext, now = 0): StoredRun {
  return openStore(ctx.host.bb).createPendingRun({
    bbProjectId: "proj_1",
    task: makeTask(),
    trigger: makeTrigger({ id: "s1", name: "Durable" }),
    defaults: makeConfig().defaults,
    statusEntryId: "status-entry-1",
    now,
  });
}

async function captureError(promise: Promise<unknown>): Promise<Error | null> {
  try {
    await promise;
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause : new Error(String(cause));
  }
}

function hasWarning(ctx: CoreTestContext, ...parts: string[]): boolean {
  return ctx.host.harness.inspection.logEntries.some(
    (entry) => entry.level === "warn" && parts.every((part) => entry.message.includes(part)),
  );
}

async function boardTaskIds(
  core: Core,
  showArchived: boolean,
  projectId = "proj_1",
): Promise<string[]> {
  const board = await core.getBoard({ projectId, showArchived });
  return board.tasks.map((task) => task.id);
}

function makeTodoTriggersConfig() {
  return makeConfig({
    triggers: {
      todo: [
        makeTrigger({ id: "s1", name: "Plan it" }),
        makeTrigger({
          id: "s2",
          name: "Build it",
          environment: "project-checkout",
          mode: "build",
          prompt: { text: "Build it", mentions: [] },
        }),
      ],
    },
  });
}

function makeMentionedQuickAddPrompt(): PromptDraft {
  const text = "Fix checkout\nRead /review and @thread:thr_source";
  return {
    text,
    mentions: [
      {
        start: text.indexOf("/review"),
        end: text.indexOf("/review") + "/review".length,
        resource: {
          kind: "command",
          source: "skill",
          trigger: "/",
          name: "review",
          origin: "user",
          label: "review",
          argumentHint: null,
        },
      },
      {
        start: text.indexOf("@thread:thr_source"),
        end: text.indexOf("@thread:thr_source") + "@thread:thr_source".length,
        resource: {
          kind: "thread",
          threadId: "thr_source",
          projectId: "proj_1",
          label: "Source thread",
        },
      },
    ],
  };
}

describe("reconcile", () => {
  describe("with todo triggers configured", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeTodoTriggersConfig(),
        tasks: [makeTask({ id: "t1", status: "todo" })],
      });
    });

    describe("initial baseline", () => {
      let first: ReconcileResult;

      beforeEach(async () => {
        first = await ctx.core.reconcile();
      });

      it("seeds the baseline without spawning", () => {
        expect(first).toEqual({ seeded: true, transitions: 0, runs: [] });
        expect(ctx.spawnCalls).toHaveLength(0);
      });

      describe("on a repeated reconcile", () => {
        let unchanged: ReconcileResult;

        beforeEach(async () => {
          unchanged = await ctx.core.reconcile();
        });

        it("reports no transitions or runs", () => {
          expect(unchanged).toEqual({ seeded: false, transitions: 0, runs: [] });
        });

        it("does not spawn threads", () => {
          expect(ctx.spawnCalls).toHaveLength(0);
        });
      });
    });

    describe("when a new task enters an enabled status", () => {
      let third: ReconcileResult;

      beforeEach(async () => {
        await ctx.core.reconcile();
        ctx.pushTask(
          makeTask({
            id: "t2",
            number: 2,
            key: "TFT-2",
            title: "New work",
            description: "Do it",
            status: "todo",
            position: 2,
          }),
        );
        third = await ctx.core.reconcile();
      });

      it("starts every enabled trigger for the new task", () => {
        expect(third.seeded).toBe(false);
        expect(third.transitions).toBe(1);
        expect(third.runs.map((run) => [run.state, run.threadId, run.triggerId])).toEqual([
          ["done", "thr_1", "s1"],
          ["done", "thr_2", "s2"],
        ]);
        expect(ctx.spawnCalls).toHaveLength(2);
      });

      it("spawns threads with the configured defaults", () => {
        expect(ctx.spawnCalls[0]).toMatchObject({
          projectId: "proj_1",
          environment: {
            type: "host",
            hostId: "host_1",
            workspace: {
              type: "managed-worktree",
              baseBranch: { kind: "default" },
            },
          },
          providerId: "codex",
          model: "gpt-5",
          reasoningLevel: "high",
          serviceTier: "fast",
          permissionMode: "auto",
          title: "TFT-2 · New work · Plan it",
        });
      });

      it("sends the trigger prompt with its skill mention", () => {
        const input = ctx.spawnCalls[0]!.input as Array<{
          type: string;
          text: string;
          mentions: Array<Record<string, unknown>>;
        }>;
        expect(input).toHaveLength(1);
        expect(input[0]).toEqual({
          type: "text",
          text: expect.stringContaining(
            "/plan /plan-the-work do the work\n\nTask TFT-2 — New work",
          ),
          mentions: [
            {
              start: 0,
              end: "/plan".length,
              resource: {
                kind: "command",
                source: "command",
                trigger: "/",
                name: "plan",
                origin: "builtin",
                label: "plan",
                argumentHint: null,
              },
            },
            {
              start: "/plan ".length,
              end: "/plan ".length + "/plan-the-work".length,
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
          ],
        });
      });

      it("sends a build-mode trigger without the plan command", () => {
        const input = ctx.spawnCalls[1]!.input as Array<{
          type: string;
          text: string;
          mentions: Array<Record<string, unknown>>;
        }>;
        expect(input).toHaveLength(1);
        expect(input[0]).toMatchObject({
          type: "text",
          text: expect.stringContaining("Build it\n\nTask TFT-2 — New work"),
          mentions: [],
        });
        expect(input[0]!.text.startsWith("/plan")).toBe(false);
      });

      it("uses each trigger's own environment", () => {
        expect(ctx.spawnCalls[1]).toMatchObject({
          environment: {
            type: "host",
            hostId: "host_1",
            workspace: { type: "unmanaged", path: null },
          },
        });
      });

      it("includes task details and bb tasks instructions in the prompt", () => {
        const input = ctx.spawnCalls[0]!.input as Array<{ text: string }>;
        expect(input[0]!.text).toContain("Do it");
        expect(input[0]!.text).toContain("bb tasks show TFT-2");
        expect(input[0]!.text).toContain("bb tasks attachment get <attachment-id> --out <path>");
        expect(input[0]!.text).toContain("bb tasks comment TFT-2");
        expect(input[0]!.text).not.toContain("bb tasks update TFT-2 --status");
        expect(input[0]!.text).toContain("Do not change the task's status");
      });

      it("attaches spawned threads to the task", () => {
        expect(ctx.attachCalls).toEqual([
          { taskId: "t2", threadId: "thr_1" },
          { taskId: "t2", threadId: "thr_2" },
        ]);
      });

      describe("on the next reconcile", () => {
        let next: ReconcileResult;

        beforeEach(async () => {
          next = await ctx.core.reconcile();
        });

        it("does not spawn again", () => {
          expect(next).toMatchObject({ transitions: 0, runs: [] });
          expect(ctx.spawnCalls).toHaveLength(2);
        });
      });

      it("emits a board-changed realtime signal", () => {
        expect(
          ctx.host.harness.inspection.realtimeSignals.filter(
            (signal) => signal.channel === "board-changed",
          ).length,
        ).toBeGreaterThan(0);
      });
    });
  });

  describe("when a plan trigger uses a provider with a plan session option", () => {
    let ctx: CoreTestContext;
    let third: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          defaults: { providerId: "opencode" },
          triggers: { todo: [makeTrigger({ id: "s1", name: "Plan it" })] },
        }),
        tasks: [makeTask({ id: "t1", status: "todo" })],
        planProviders: [],
        planSessionProviders: ["opencode"],
      });
      await ctx.core.reconcile();
      ctx.pushTask(
        makeTask({
          id: "t2",
          number: 2,
          key: "TFT-2",
          title: "New work",
          description: "Do it",
          status: "todo",
          position: 2,
        }),
      );
      third = await ctx.core.reconcile();
    });

    it("starts the thread with the plan session option", () => {
      expect(third.runs).toMatchObject([{ state: "done", threadId: "thr_1" }]);
      expect(ctx.spawnCalls[0]).toMatchObject({
        sessionOptions: { mode: "plan" },
      });
    });

    it("keeps the prompt as a regular message", () => {
      const input = ctx.spawnCalls[0]!.input as Array<{
        text: string;
        mentions: Array<Record<string, unknown>>;
      }>;
      expect(input[0]!.text.startsWith("/plan ")).toBe(false);
      expect(input[0]!.mentions).toHaveLength(1);
    });
  });

  describe("when opencode's model catalog omits plan session options", () => {
    let ctx: CoreTestContext;
    let third: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          defaults: { providerId: "acp-opencode" },
          triggers: { todo: [makeTrigger({ id: "s1", name: "Plan it" })] },
        }),
        tasks: [makeTask({ id: "t1", status: "todo" })],
        planProviders: [],
        planSessionProviders: [],
      });
      await ctx.core.reconcile();
      ctx.pushTask(
        makeTask({
          id: "t2",
          number: 2,
          key: "TFT-2",
          title: "New work",
          description: "Do it",
          status: "todo",
          position: 2,
        }),
      );
      third = await ctx.core.reconcile();
    });

    it("still launches opencode in plan mode", () => {
      expect(third.runs).toMatchObject([{ state: "done", threadId: "thr_1" }]);
      expect(ctx.spawnCalls[0]).toMatchObject({
        sessionOptions: { mode: "plan" },
      });
    });
  });

  describe("when a plan trigger uses a provider without plan mode", () => {
    let ctx: CoreTestContext;
    let third: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          defaults: { providerId: "pi" },
          triggers: { todo: [makeTrigger({ id: "s1", name: "Plan it" })] },
        }),
        tasks: [makeTask({ id: "t1", status: "todo" })],
        planProviders: [],
      });
      await ctx.core.reconcile();
      ctx.pushTask(
        makeTask({
          id: "t2",
          number: 2,
          key: "TFT-2",
          title: "New work",
          description: "Do it",
          status: "todo",
          position: 2,
        }),
      );
      third = await ctx.core.reconcile();
    });

    it("starts the thread in build mode", () => {
      expect(third.runs).toMatchObject([{ state: "done", threadId: "thr_1" }]);
      const input = ctx.spawnCalls[0]!.input as Array<{
        text: string;
        mentions: Array<Record<string, unknown>>;
      }>;
      expect(input[0]!.text.startsWith("/plan ")).toBe(false);
      expect(input[0]!.mentions).toEqual([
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

    it("logs the fallback", () => {
      expect(hasWarning(ctx, "has no plan mode", "build mode")).toBe(true);
    });
  });

  describe("status transitions", () => {
    let ctx: CoreTestContext;
    const unlinked = makeProject({
      id: "tp_2",
      name: "Unlinked",
      prefix: "UNL",
      linkedBbProjectId: null,
    });

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          enabledStatuses: ["backlog", "todo", "in_progress", "done"],
          triggers: {
            todo: [makeTrigger({ id: "s_todo" })],
            in_progress: [makeTrigger({ id: "s_ip" })],
            in_review: [makeTrigger({ id: "s_review" })],
            done: [makeTrigger({ id: "s_done" })],
          },
        }),
        projects: [makeProject(), unlinked],
        tasks: [makeTask({ id: "t1", status: "todo" })],
      });
      await ctx.core.reconcile();
    });

    it("does not spawn during the baseline", () => {
      expect(ctx.spawnCalls).toHaveLength(0);
    });

    describe("when tasks enter disabled or unlinked targets", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        ctx.pushTask(
          makeTask({ id: "t2", projectId: "tp_2", key: "UNL-1", status: "todo" }),
        );
        ctx.setTaskStatus("t1", "in_review");
        result = await ctx.core.reconcile();
      });

      it("counts the status transitions", () => {
        expect(result.transitions).toBe(2);
      });

      it("does not spawn triggers for disabled statuses or unlinked projects", () => {
        expect(result.runs).toHaveLength(0);
        expect(ctx.spawnCalls).toHaveLength(0);
      });
    });

    describe("when a linked task enters an enabled status", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        ctx.setTaskStatus("t1", "in_progress");
        result = await ctx.core.reconcile();
      });

      it("starts the status trigger", () => {
        expect(result.runs.map((run) => run.triggerId)).toEqual(["s_ip"]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });

    describe("when the status does not change", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        ctx.setTaskStatus("t1", "in_progress");
        await ctx.core.reconcile();
        result = await ctx.core.reconcile();
      });

      it("does not run triggers again", () => {
        expect(result.runs).toEqual([]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });

    describe("when a linked task enters another enabled status", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        ctx.setTaskStatus("t1", "in_progress");
        await ctx.core.reconcile();
        ctx.setTaskStatus("t1", "done");
        result = await ctx.core.reconcile();
      });

      it("starts the done trigger", () => {
        expect(result.runs.map((run) => run.triggerId)).toEqual(["s_done"]);
      });

      it("uses the task title and trigger name in the thread title", () => {
        expect(ctx.spawnCalls.map((call) => call.title)).toEqual([
          "TFT-1 · Fix login · Plan it",
          "TFT-1 · Fix login · Plan it",
        ]);
      });
    });
  });

  describe("with multiple Tasks projects linked to the BB project", () => {
    let ctx: CoreTestContext;
    let result: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: { in_progress: [makeTrigger({ id: "s_ip" })] },
        }),
        projects: makeDuplicateLinkedProjects(),
        tasks: [makeTask({ id: "t1", status: "todo" })],
      });
      await ctx.core.reconcile();
      ctx.setTaskStatus("t1", "in_progress");
      result = await ctx.core.reconcile();
    });

    it("does not start automatic runs", () => {
      expect(result.runs).toEqual([]);
    });

    it("does not spawn threads", () => {
      expect(ctx.spawnCalls).toHaveLength(0);
    });
  });

  describe("first-entry-only triggers", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({
                id: "once",
                name: "Once",
                prompt: { text: "Once", mentions: [] },
                firstEntryOnly: true,
              }),
              makeTrigger({
                id: "always",
                name: "Always",
                prompt: { text: "Always", mentions: [] },
                firstEntryOnly: false,
              }),
            ],
          },
        }),
        tasks: [makeTask({ id: "t1", status: "backlog" })],
      });
      await ctx.core.reconcile();
    });

    describe("on the first entry into the status", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        ctx.setTaskStatus("t1", "todo");
        result = await ctx.core.reconcile();
      });

      it("starts both first-entry-only and repeatable triggers", () => {
        expect(result.runs.map((run) => run.triggerId)).toEqual(["once", "always"]);
      });
    });

    describe("on a later entry into the status", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        ctx.setTaskStatus("t1", "todo");
        await ctx.core.reconcile();
        ctx.setTaskStatus("t1", "backlog");
        await ctx.core.reconcile();
        ctx.setTaskStatus("t1", "todo");
        result = await ctx.core.reconcile();
      });

      it("starts only repeatable triggers", () => {
        expect(result.runs.map((run) => run.triggerId)).toEqual(["always"]);
      });

      it("has started three threads across both entries", () => {
        expect(ctx.spawnCalls).toHaveLength(3);
      });
    });
  });

  describe("trigger filtering on transitions", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          enabledStatuses: ["backlog", "todo"],
          triggers: {
            todo: [
              makeTrigger({
                id: "task-plan",
                name: "Plan",
                taskType: "task",
                prompt: { text: "Plan", mentions: [] },
              }),
              makeTrigger({
                id: "bug-fix",
                name: "Fix bug",
                taskType: "bug",
                prompt: { text: "Fix bug", mentions: [] },
              }),
            ],
          },
        }),
      });
      await ctx.core.reconcile();
    });

    describe("when a bug task enters the status", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        const created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Crash",
          status: "backlog",
          taskType: "bug",
          triggerIds: [],
        });
        ctx.setTaskStatus(created.task.id, "todo");
        result = await ctx.core.reconcile();
      });

      it("starts only the bug trigger", () => {
        expect(result.runs.map((run) => run.triggerId)).toEqual(["bug-fix"]);
      });
    });

    describe("when a task with the default type enters the status", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        ctx.pushTask(
          makeTask({
            id: "t_direct",
            number: 2,
            key: "TFT-2",
            title: "Direct task",
            status: "todo",
            position: 2,
          }),
        );
        result = await ctx.core.reconcile();
      });

      it("starts only the task trigger", () => {
        expect(result.runs.map((run) => run.triggerId)).toEqual(["task-plan"]);
      });
    });
  });

  describe("Any task type trigger filtering on transitions", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          enabledStatuses: ["backlog", "todo"],
          triggers: {
            todo: [
              makeTrigger({
                id: "any-plan",
                name: "Any plan",
                taskType: "any",
                prompt: { text: "Plan", mentions: [] },
              }),
              makeTrigger({
                id: "bug-fix",
                name: "Fix bug",
                taskType: "bug",
                prompt: { text: "Fix bug", mentions: [] },
              }),
            ],
          },
        }),
      });
      await ctx.core.reconcile();
    });

    describe.each(TASK_TYPES)("when a %s task enters the status", (taskType) => {
      let result: ReconcileResult;

      beforeEach(async () => {
        const created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Do work",
          status: "backlog",
          taskType,
          triggerIds: [],
        });
        ctx.setTaskStatus(created.task.id, "todo");
        result = await ctx.core.reconcile();
      });

      it("starts the matching Any and exact triggers once", () => {
        const expected = taskType === "bug" ? ["any-plan", "bug-fix"] : ["any-plan"];
        expect(result.runs.map((run) => run.triggerId)).toEqual(expected);
        expect(ctx.spawnCalls).toHaveLength(expected.length);
      });
    });
  });

  describe("recording status entries without runnable triggers", () => {
    let ctx: CoreTestContext;
    let firstEntry: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          enabledStatuses: ["backlog"],
          triggers: {
            todo: [makeTrigger({ id: "once", name: "Once", firstEntryOnly: true })],
          },
        }),
        tasks: [makeTask({ id: "t1", status: "backlog" })],
      });
      await ctx.core.reconcile();
      ctx.setTaskStatus("t1", "todo");
      firstEntry = await ctx.core.reconcile();
    });

    it("does not run triggers for a disabled status", () => {
      expect(firstEntry.runs).toEqual([]);
    });

    describe("after enabling the status and re-entering", () => {
      let reentry: ReconcileResult;

      beforeEach(async () => {
        await ctx.core.saveConfig(
          makeConfig({
            enabledStatuses: ["backlog", "todo"],
            triggers: {
              todo: [makeTrigger({ id: "once", name: "Once", firstEntryOnly: true })],
            },
          }),
        );
        ctx.setTaskStatus("t1", "backlog");
        await ctx.core.reconcile();
        ctx.setTaskStatus("t1", "todo");
        reentry = await ctx.core.reconcile();
      });

      it("does not treat the re-entry as a first entry", () => {
        expect(reentry.runs).toEqual([]);
        expect(ctx.spawnCalls).toHaveLength(0);
      });
    });
  });
});

describe("reconcile storage work", () => {
  describe("with an unchanged task snapshot", () => {
    let ctx: CoreTestContext;
    let changesBefore: number;
    let rowsBefore: StoredTaskStateRow[];
    let signalsBefore: number;
    let result: ReconcileResult;
    let statements: string[];

    beforeEach(async () => {
      ctx = await setup({
        tasks: [
          makeTask({ id: "t1", position: 1 }),
          makeTask({ id: "t2", number: 2, key: "TFT-2", position: 2 }),
          makeTask({ id: "t3", number: 3, key: "TFT-3", position: 3 }),
        ],
      });
      await ctx.core.reconcile();
      rowsBefore = readTaskStateRows(ctx);
      changesBefore = sqliteChangeCount(ctx);
      signalsBefore = ctx.host.harness.inspection.realtimeSignals.length;
      const capture = captureSqliteStatements(ctx);
      try {
        result = await ctx.core.reconcile();
        statements = [...capture.statements];
      } finally {
        capture.restore();
      }
    });

    it("reports no transitions or runs", () => {
      expect(result).toEqual({ seeded: false, transitions: 0, runs: [] });
    });

    it("does not rewrite task_state rows", () => {
      expect(readTaskStateRows(ctx)).toEqual(rowsBefore);
      expect(sqliteChangeCount(ctx)).toBe(changesBefore);
    });

    it("does not query task_state", () => {
      expect(statements.filter((sql) => /from task_state/i.test(sql))).toEqual([]);
    });

    it("does not reload Tasks projects", () => {
      expect(ctx.rpcCalls.filter((call) => call.method === "listProjects")).toHaveLength(0);
    });

    it("does not publish a board change", () => {
      expect(ctx.host.harness.inspection.realtimeSignals).toHaveLength(signalsBefore);
    });
  });

  describe("when tasks change incrementally", () => {
    let ctx: CoreTestContext;
    let rowsBefore: StoredTaskStateRow[];
    let changesBefore: number;
    let result: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        tasks: [
          makeTask({ id: "t1", status: "todo", position: 1 }),
          makeTask({ id: "t2", number: 2, key: "TFT-2", status: "todo", position: 2 }),
          makeTask({ id: "t3", number: 3, key: "TFT-3", status: "todo", position: 3 }),
          makeTask({ id: "t4", number: 4, key: "TFT-4", status: "todo", position: 4 }),
        ],
      });
      await ctx.core.reconcile();
      rowsBefore = readTaskStateRows(ctx);
    });

    describe("when a task is added", () => {
      beforeEach(async () => {
        ctx.pushTask(
          makeTask({ id: "t5", number: 5, key: "TFT-5", status: "todo", position: 5 }),
        );
        changesBefore = sqliteChangeCount(ctx);
        result = await ctx.core.reconcile();
      });

      it("inserts the new task row", () => {
        expect(readTaskStateRows(ctx).find((row) => row.task_id === "t5")).toMatchObject({
          project_id: "tp_1",
          status: "todo",
        });
      });

      it("leaves existing task rows untouched", () => {
        const rowsAfter = readTaskStateRows(ctx);
        for (const row of rowsBefore) {
          expect(rowsAfter.find((entry) => entry.task_id === row.task_id)).toEqual(row);
        }
      });

      it("writes only the changed row and transition bookkeeping", () => {
        expect(sqliteChangeCount(ctx) - changesBefore).toBeLessThanOrEqual(4);
      });

      it("reports one transition", () => {
        expect(result.transitions).toBe(1);
      });
    });

    describe("when a task changes status", () => {
      let statements: string[];

      beforeEach(async () => {
        ctx.setTaskStatus("t2", "in_progress");
        changesBefore = sqliteChangeCount(ctx);
        const capture = captureSqliteStatements(ctx);
        try {
          result = await ctx.core.reconcile();
          statements = [...capture.statements];
        } finally {
          capture.restore();
        }
      });

      it("updates the changed task row", () => {
        expect(readTaskStateRows(ctx).find((row) => row.task_id === "t2")).toMatchObject({
          project_id: "tp_1",
          status: "in_progress",
        });
      });

      it("loads task types only for transitioned tasks", () => {
        const typeQueries = statements.filter((sql) => /from task_types/i.test(sql));
        expect(typeQueries).toHaveLength(1);
        expect(typeQueries[0]).toMatch(/where task_id in/i);
      });

      it("assigns a new status entry id to the changed task", () => {
        const before = rowsBefore.find((row) => row.task_id === "t2")!;
        const after = readTaskStateRows(ctx).find((row) => row.task_id === "t2")!;
        expect(after.status_entry_id).not.toBe(before.status_entry_id);
      });

      it("leaves unchanged task rows untouched", () => {
        const rowsAfter = readTaskStateRows(ctx);
        for (const row of rowsBefore.filter((entry) => entry.task_id !== "t2")) {
          expect(rowsAfter.find((entry) => entry.task_id === row.task_id)).toEqual(row);
        }
      });

      it("writes only the changed row and transition bookkeeping", () => {
        expect(sqliteChangeCount(ctx) - changesBefore).toBeLessThanOrEqual(4);
      });

      it("reports one transition", () => {
        expect(result.transitions).toBe(1);
      });
    });

    describe("when a task is removed", () => {
      beforeEach(async () => {
        ctx.removeTask("t3");
        changesBefore = sqliteChangeCount(ctx);
        result = await ctx.core.reconcile();
      });

      it("deletes only the removed task row", () => {
        expect(readTaskStateRows(ctx).map((row) => row.task_id)).toEqual([
          "t1",
          "t2",
          "t4",
        ]);
      });

      it("leaves remaining task rows untouched", () => {
        const rowsAfter = readTaskStateRows(ctx);
        for (const row of rowsBefore.filter((entry) => entry.task_id !== "t3")) {
          expect(rowsAfter.find((entry) => entry.task_id === row.task_id)).toEqual(row);
        }
      });

      it("writes only the delete and signature update", () => {
        expect(sqliteChangeCount(ctx) - changesBefore).toBeLessThanOrEqual(2);
      });

      it("reports no transitions", () => {
        expect(result.transitions).toBe(0);
      });
    });

    describe("when only task text changes", () => {
      beforeEach(async () => {
        ctx.editTask("t2", {
          title: "Renamed without a status change",
          updatedAt: "2026-01-02T00:00:00.000Z",
        });
        changesBefore = sqliteChangeCount(ctx);
        result = await ctx.core.reconcile();
      });

      it("does not rewrite any task_state row", () => {
        expect(readTaskStateRows(ctx)).toEqual(rowsBefore);
      });

      it("writes only the signature update", () => {
        expect(sqliteChangeCount(ctx) - changesBefore).toBe(1);
      });

      it("reports no transitions", () => {
        expect(result.transitions).toBe(0);
      });
    });
  });

  describe("when an incrementally persisted task enters an enabled status", () => {
    let ctx: CoreTestContext;
    let result: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: { in_progress: [makeTrigger({ id: "s_ip" })] },
        }),
        tasks: [
          makeTask({ id: "t1", status: "todo", position: 1 }),
          makeTask({ id: "t2", number: 2, key: "TFT-2", status: "todo", position: 2 }),
        ],
      });
      await ctx.core.reconcile();
      ctx.setTaskStatus("t1", "in_progress");
      result = await ctx.core.reconcile();
    });

    it("starts the transition trigger once", () => {
      expect(result.runs.map((run) => run.triggerId)).toEqual(["s_ip"]);
      expect(ctx.spawnCalls).toHaveLength(1);
    });

    describe("on the next unchanged reconcile", () => {
      beforeEach(async () => {
        result = await ctx.core.reconcile();
      });

      it("does not replay the transition", () => {
        expect(result).toEqual({ seeded: false, transitions: 0, runs: [] });
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });
  });
});

describe("automatic archiving", () => {
  let timestamp: number;
  let ctx: CoreTestContext;

  beforeEach(() => {
    timestamp = ARCHIVE_TEST_START;
  });

  describe("done and canceled tasks", () => {
    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({ autoArchiveDays: 7 }),
        tasks: [
          makeTask({
            id: "t_done",
            status: "done",
            updatedAt: "2020-01-01T00:00:00.000Z",
          }),
          makeTask({ id: "t_canceled", number: 2, key: "TFT-2", status: "canceled" }),
          makeTask({ id: "t_todo", number: 3, key: "TFT-3", status: "todo" }),
        ],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
    });

    it("keeps tasks active before the configured threshold", async () => {
      timestamp += 7 * DAY_MS - 1;
      await ctx.core.reconcile();

      expect(await boardTaskIds(ctx.core, false)).toEqual(["t_done", "t_canceled", "t_todo"]);
      expect(await boardTaskIds(ctx.core, true)).toEqual([]);
    });

    describe("at the configured threshold", () => {
      beforeEach(async () => {
        timestamp += 7 * DAY_MS;
        await ctx.core.reconcile();
      });

      it("archives both done and canceled tasks", async () => {
        expect(await boardTaskIds(ctx.core, true)).toEqual(["t_done", "t_canceled"]);
      });

      it("removes archived tasks from the default board", async () => {
        expect(await boardTaskIds(ctx.core, false)).toEqual(["t_todo"]);
      });

      it("does not modify tasks through the Tasks plugin", () => {
        expect(ctx.updateInputs).toEqual([]);
      });

      it("does not publish another board change on an idempotent reconcile", async () => {
        const signalCount = ctx.host.harness.inspection.realtimeSignals.length;

        await ctx.core.reconcile();

        expect(ctx.host.harness.inspection.realtimeSignals).toHaveLength(signalCount);
      });
    });
  });

  describe("hourly archive checks", () => {
    let lastCheck: number;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({ autoArchiveDays: 1 }),
        tasks: [makeTask({ id: "t1", status: "done" })],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      timestamp += DAY_MS - 1;
      await ctx.core.reconcile();
      lastCheck = timestamp;
    });

    it("does not check again before an hour has elapsed", async () => {
      timestamp = lastCheck + 1;
      await ctx.core.reconcile();

      expect(await boardTaskIds(ctx.core, false)).toEqual(["t1"]);
      expect(await boardTaskIds(ctx.core, true)).toEqual([]);
    });

    it("checks again after an hour has elapsed", async () => {
      timestamp = lastCheck + HOUR_MS;
      await ctx.core.reconcile();

      expect(await boardTaskIds(ctx.core, true)).toEqual(["t1"]);
    });
  });

  describe("setting changes", () => {
    it("applies a newly enabled threshold without restarting the core", async () => {
      ctx = await setup({
        config: makeConfig({ autoArchiveDays: 0 }),
        tasks: [makeTask({ id: "t1", status: "done" })],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      timestamp += 7 * DAY_MS;

      await ctx.core.saveConfig(makeConfig({ autoArchiveDays: 7 }));
      await ctx.core.reconcile();

      expect(await boardTaskIds(ctx.core, true)).toEqual(["t1"]);
    });

    it("stops archiving after the setting is disabled", async () => {
      ctx = await setup({
        config: makeConfig({ autoArchiveDays: 7 }),
        tasks: [makeTask({ id: "t1", status: "done" })],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      timestamp += 7 * DAY_MS;

      await ctx.core.saveConfig(makeConfig({ autoArchiveDays: 0 }));
      await ctx.core.reconcile();

      expect(await boardTaskIds(ctx.core, false)).toEqual(["t1"]);
      expect(await boardTaskIds(ctx.core, true)).toEqual([]);
    });
  });

  describe("status timing", () => {
    it("does not reset the archive clock for unrelated task edits", async () => {
      ctx = await setup({
        config: makeConfig({ autoArchiveDays: 7 }),
        tasks: [makeTask({ id: "t1", status: "done" })],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      timestamp += 6 * DAY_MS;
      ctx.editTask("t1", {
        title: "Edited without a status change",
        updatedAt: new Date(timestamp).toISOString(),
      });
      await ctx.core.reconcile();

      timestamp += DAY_MS;
      await ctx.core.reconcile();

      expect(await boardTaskIds(ctx.core, true)).toEqual(["t1"]);
    });

    describe("after leaving and re-entering done", () => {
      let reenteredAt: number;

      beforeEach(async () => {
        ctx = await setup({
          config: makeConfig({ autoArchiveDays: 7 }),
          tasks: [makeTask({ id: "t1", status: "done" })],
          now: () => timestamp,
        });
        await ctx.core.reconcile();
        timestamp += 6 * DAY_MS;
        ctx.setTaskStatus("t1", "todo");
        await ctx.core.reconcile();
        timestamp += DAY_MS / 2;
        ctx.setTaskStatus("t1", "done");
        await ctx.core.reconcile();
        reenteredAt = timestamp;
      });

      it("does not archive at the previous status entry threshold", async () => {
        timestamp = ARCHIVE_TEST_START + 7 * DAY_MS;
        await ctx.core.reconcile();

        expect(await boardTaskIds(ctx.core, false)).toEqual(["t1"]);
      });

      it("archives at the new status entry threshold", async () => {
        timestamp = reenteredAt + 7 * DAY_MS;
        await ctx.core.reconcile();

        expect(await boardTaskIds(ctx.core, true)).toEqual(["t1"]);
      });
    });
  });

  describe("multiple linked Tasks projects", () => {
    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({ autoArchiveDays: 7 }),
        bbProjects: [makeBbProject(), makeBbProject({ id: "proj_2", name: "Other" })],
        projects: [
          makeProject(),
          makeProject({
            id: "tp_2",
            name: "Other",
            prefix: "OTH",
            linkedBbProjectId: "proj_2",
          }),
        ],
        tasks: [
          makeTask({ id: "t1", status: "done" }),
          makeTask({ id: "t2", projectId: "tp_2", key: "OTH-1", status: "todo" }),
        ],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      timestamp += 3 * DAY_MS;
      ctx.setTaskStatus("t2", "done");
      await ctx.core.reconcile();
      timestamp = ARCHIVE_TEST_START + 7 * DAY_MS;
      await ctx.core.reconcile();
    });

    it("archives only the eligible task in the first project", async () => {
      expect(await boardTaskIds(ctx.core, true, "proj_1")).toEqual(["t1"]);
      expect(await boardTaskIds(ctx.core, true, "proj_2")).toEqual([]);
    });

    it("keeps the newer done task active in the second project", async () => {
      expect(await boardTaskIds(ctx.core, false, "proj_2")).toEqual(["t2"]);
    });

    it("archives the second project task at its own threshold", async () => {
      timestamp = ARCHIVE_TEST_START + 10 * DAY_MS;
      await ctx.core.reconcile();

      expect(await boardTaskIds(ctx.core, true, "proj_2")).toEqual(["t2"]);
    });
  });

  describe("restart persistence", () => {
    let reloaded: Core;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({ autoArchiveDays: 1 }),
        tasks: [makeTask({ id: "t1", status: "done" })],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      timestamp += DAY_MS;
      reloaded = createCore(ctx.host.bb, { now: () => timestamp });
      await reloaded.reconcile();
    });

    it("keeps archived tasks hidden after reloading the core", async () => {
      expect(await boardTaskIds(reloaded, false)).toEqual([]);
    });

    it("lists archived tasks after another reload", async () => {
      const reloadedAgain = createCore(ctx.host.bb, { now: () => timestamp });

      expect(await boardTaskIds(reloadedAgain, true)).toEqual(["t1"]);
    });
  });

  describe("run history", () => {
    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          autoArchiveDays: 1,
          triggers: { done: [makeTrigger({ id: "done-trigger" })] },
        }),
        tasks: [makeTask({ id: "t1", status: "todo" })],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      ctx.setTaskStatus("t1", "done");
      await ctx.core.reconcile();
      timestamp += DAY_MS;
      await ctx.core.reconcile();
    });

    it("keeps existing runs on the archived board", async () => {
      const board = await ctx.core.getBoard({ projectId: "proj_1", showArchived: true });

      expect(board.tasks[0]?.runs).toMatchObject([
        { triggerId: "done-trigger", state: "done", threadId: "thr_1" },
      ]);
    });
  });

  describe("same-status unarchive grace period", () => {
    for (const status of ["done", "canceled"] as const) {
      describe(`when the task remains ${status}`, () => {
        let unarchivedAt: number;

        beforeEach(async () => {
          ctx = await setup({
            config: makeConfig({
              autoArchiveDays: 1,
              triggers: {
                done: [makeTrigger({ id: "done-trigger", firstEntryOnly: false })],
                canceled: [makeTrigger({ id: "canceled-trigger", firstEntryOnly: false })],
              },
            }),
            tasks: [makeTask({ id: "t1", status })],
            now: () => timestamp,
          });
          await ctx.core.reconcile();
          timestamp += DAY_MS;
          await ctx.core.reconcile();
          unarchivedAt = timestamp;
          await ctx.core.unarchiveTask({ taskId: "t1" });
        });

        it("restores the task to the active board immediately", async () => {
          expect(await boardTaskIds(ctx.core, false)).toEqual(["t1"]);
          expect(await boardTaskIds(ctx.core, true)).toEqual([]);
        });

        it("does not modify the task through the Tasks plugin", () => {
          expect(ctx.updateInputs).toEqual([]);
        });

        it("does not start a run", () => {
          expect(ctx.spawnCalls).toHaveLength(0);
        });

        describe("at the next hourly archive check", () => {
          let result: ReconcileResult;

          beforeEach(async () => {
            timestamp = unarchivedAt + HOUR_MS;
            result = await ctx.core.reconcile();
          });

          it("keeps the task active", async () => {
            expect(await boardTaskIds(ctx.core, false)).toEqual(["t1"]);
            expect(await boardTaskIds(ctx.core, true)).toEqual([]);
          });

          it("does not replay the status transition as a trigger", () => {
            expect(result.transitions).toBe(0);
            expect(result.runs).toEqual([]);
            expect(ctx.spawnCalls).toHaveLength(0);
          });
        });

        it("keeps the task active just before the renewed threshold", async () => {
          timestamp = unarchivedAt + DAY_MS - 1;
          await ctx.core.reconcile();

          expect(await boardTaskIds(ctx.core, false)).toEqual(["t1"]);
          expect(await boardTaskIds(ctx.core, true)).toEqual([]);
        });

        it("archives the task at the renewed threshold", async () => {
          timestamp = unarchivedAt + DAY_MS;
          await ctx.core.reconcile();

          expect(await boardTaskIds(ctx.core, false)).toEqual([]);
          expect(await boardTaskIds(ctx.core, true)).toEqual(["t1"]);
        });
      });
    }
  });

  describe("unchanged task snapshots", () => {
    let ctx: CoreTestContext;
    let rowsBefore: StoredTaskStateRow[];
    let changesBefore: number;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({ autoArchiveDays: 1 }),
        tasks: [makeTask({ id: "t1", status: "done" })],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      rowsBefore = readTaskStateRows(ctx);
      changesBefore = sqliteChangeCount(ctx);
      timestamp += DAY_MS;
      await ctx.core.reconcile();
    });

    it("archives the task at the configured threshold", async () => {
      expect(await boardTaskIds(ctx.core, true)).toEqual(["t1"]);
    });

    it("does not rewrite task_state rows while archiving", () => {
      expect(readTaskStateRows(ctx)).toEqual(rowsBefore);
    });

    it("writes only the archive record", () => {
      expect(sqliteChangeCount(ctx) - changesBefore).toBe(1);
    });
  });

  describe("archived task triggers", () => {
    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          autoArchiveDays: 1,
          triggers: {
            in_progress: [
              makeTrigger({ id: "once", firstEntryOnly: true }),
              makeTrigger({ id: "always", firstEntryOnly: false }),
            ],
          },
        }),
        tasks: [makeTask({ id: "t1", status: "done" })],
        now: () => timestamp,
      });
      await ctx.core.reconcile();
      timestamp += DAY_MS;
      await ctx.core.reconcile();
    });

    it("suppresses triggers for status changes observed while archived", async () => {
      ctx.setTaskStatus("t1", "in_progress");
      const result = await ctx.core.reconcile();

      expect(result.runs).toEqual([]);
      expect(ctx.spawnCalls).toHaveLength(0);
    });

    it("suppresses triggers for direct moves while archived", async () => {
      const result = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });

      expect(result.runs).toEqual([]);
      expect(ctx.spawnCalls).toHaveLength(0);
    });

    describe("when unarchiving after an unobserved status change", () => {
      beforeEach(async () => {
        ctx.setTaskStatus("t1", "in_progress");
        await ctx.core.unarchiveTask({ taskId: "t1" });
      });

      it("restores the task to the active board immediately", async () => {
        expect(await boardTaskIds(ctx.core, false)).toEqual(["t1"]);
        expect(await boardTaskIds(ctx.core, true)).toEqual([]);
      });

      it("does not replay the historical status transition on reconcile", async () => {
        const result = await ctx.core.reconcile();

        expect(result.transitions).toBe(0);
        expect(result.runs).toEqual([]);
        expect(ctx.spawnCalls).toHaveLength(0);
      });

      it("does not modify the task through the Tasks plugin", () => {
        expect(ctx.updateInputs).toEqual([]);
      });
    });
  });
});

describe("quickAdd", () => {
  describe("with selectable todo triggers", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({ id: "s1", name: "Plan", prompt: { text: "Plan it", mentions: [] } }),
              makeTrigger({ id: "s2", name: "Build", prompt: { text: "Build it", mentions: [] } }),
            ],
          },
        }),
      });
      await ctx.core.reconcile();
    });

    describe("when creating a task with selected triggers", () => {
      let result: QuickAddResult;

      beforeEach(async () => {
        result = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Fix the checkout bug\nMore detail here",
          status: "todo",
          triggerIds: ["s2"],
        });
      });

      it("creates the task using the prompt's first line as title", () => {
        expect(ctx.createInputs).toEqual([
          {
            projectId: "tp_1",
            title: "Fix the checkout bug",
            description: "Fix the checkout bug\nMore detail here",
            status: "todo",
          },
        ]);
      });

      it("starts only the checked triggers", () => {
        expect(result.runs.map((run) => [run.triggerId, run.state, run.threadId])).toEqual([
          ["s2", "done", "thr_1"],
        ]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });

      it("uses the task title and trigger name in the thread title", () => {
        expect(ctx.spawnCalls[0]).toMatchObject({
          title: "TFT-1 · Fix the checkout bug · Build",
        });
      });

      it("attaches the spawned thread to the task", () => {
        expect(ctx.attachCalls).toEqual([{ taskId: result.task.id, threadId: "thr_1" }]);
      });

      describe("on the next reconcile", () => {
        let after: ReconcileResult;

        beforeEach(async () => {
          after = await ctx.core.reconcile();
        });

        it("does not double-spawn", () => {
          expect(after).toMatchObject({ transitions: 0, runs: [] });
          expect(ctx.spawnCalls).toHaveLength(1);
        });
      });
    });
  });

  describe("prompt mentions", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({ config: makeTodoTriggersConfig() });
      await ctx.core.reconcile();
    });

    describe("when quick-add starts a trigger immediately", () => {
      beforeEach(async () => {
        await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: makeMentionedQuickAddPrompt(),
          status: "todo",
          triggerIds: ["s2"],
        });
      });

      it("stores the prompt text as the task description", () => {
        expect(ctx.createInputs[0]).toMatchObject({
          description: makeMentionedQuickAddPrompt().text,
        });
      });

      it("offsets skill and thread mentions into the task context", () => {
        const input = ctx.spawnCalls[0]!.input as Array<{
          text: string;
          mentions: Array<{
            start: number;
            end: number;
            resource: Record<string, unknown>;
          }>;
        }>;
        const body = input[0]!;
        const skill = body.mentions.find((mention) => mention.resource.name === "review")!;
        const thread = body.mentions.find((mention) => mention.resource.kind === "thread")!;

        expect(body.text.slice(skill.start, skill.end)).toBe("/review");
        expect(body.text.slice(thread.start, thread.end)).toBe("@thread:thr_source");
        expect(thread.resource).toEqual({
          kind: "thread",
          threadId: "thr_source",
          projectId: "proj_1",
          label: "Source thread",
        });
      });
    });

    describe("when a later status transition starts a trigger", () => {
      let taskId: string;

      beforeEach(async () => {
        const created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: makeMentionedQuickAddPrompt(),
          status: "backlog",
          triggerIds: [],
        });
        taskId = created.task.id;
        await ctx.core.moveTask({ taskId, status: "todo" });
      });

      it("reuses the stored task mentions", () => {
        const input = ctx.spawnCalls[0]!.input as Array<{
          text: string;
          mentions: Array<{ start: number; end: number; resource: Record<string, unknown> }>;
        }>;
        const body = input[0]!;
        const skill = body.mentions.find((mention) => mention.resource.name === "review")!;
        const thread = body.mentions.find((mention) => mention.resource.kind === "thread")!;

        expect(body.text.slice(skill.start, skill.end)).toBe("/review");
        expect(body.text.slice(thread.start, thread.end)).toBe("@thread:thr_source");
      });
    });
  });

  describe("task types", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup();
      await ctx.core.reconcile();
    });

    describe("when creating a task with a chosen type", () => {
      let created: QuickAddResult;

      beforeEach(async () => {
        created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Fix the crash",
          status: "todo",
          taskType: "bug",
          triggerIds: [],
        });
      });

      it("stores the chosen task type", () => {
        expect(created.task).toMatchObject({ key: "TFT-1", status: "todo", taskType: "bug" });
      });

      describe("when loading the board", () => {
        let board: BoardResult;

        beforeEach(async () => {
          ctx.pushTask(
            makeTask({
              id: "t_direct",
              number: 2,
              key: "TFT-2",
              title: "Direct task",
              status: "backlog",
              position: 2,
            }),
          );
          board = await ctx.core.getBoard({ projectId: "proj_1" });
        });

        it("presents the chosen task type", () => {
          expect(board.tasks.find((task) => task.id === created.task.id)).toMatchObject({
            taskType: "bug",
          });
        });

        it("defaults other tasks to the task type", () => {
          expect(board.tasks.find((task) => task.id === "t_direct")).toMatchObject({
            taskType: "task",
          });
        });
      });
    });
  });

  describe("task type trigger filtering", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({
                id: "task-plan",
                name: "Plan",
                taskType: "task",
                prompt: { text: "Plan", mentions: [] },
              }),
              makeTrigger({
                id: "bug-fix",
                name: "Fix bug",
                taskType: "bug",
                prompt: { text: "Fix bug", mentions: [] },
              }),
              makeTrigger({
                id: "any-review",
                name: "Any review",
                taskType: "any",
                prompt: { text: "Review", mentions: [] },
              }),
            ],
          },
        }),
      });
      await ctx.core.reconcile();
    });

    describe("when selecting a trigger for another task type", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          ctx.core.quickAdd({
            projectId: "proj_1",
            prompt: "Crash",
            status: "todo",
            taskType: "bug",
            triggerIds: ["task-plan"],
          }),
        );
      });

      it("rejects the selection", () => {
        expect(error?.message).toContain("no longer configured");
      });

      it("does not create a task", () => {
        expect(ctx.createInputs).toHaveLength(0);
      });
    });

    describe("when selecting a matching trigger", () => {
      let created: QuickAddResult;

      beforeEach(async () => {
        created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Crash",
          status: "todo",
          taskType: "bug",
          triggerIds: ["bug-fix"],
        });
      });

      it("stores the bug task type", () => {
        expect(created.task.taskType).toBe("bug");
      });

      it("starts the bug trigger", () => {
        expect(created.runs.map((run) => run.triggerId)).toEqual(["bug-fix"]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });

    describe("when selecting Any and exact triggers together for a bug task", () => {
      let created: QuickAddResult;

      beforeEach(async () => {
        created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Crash",
          status: "todo",
          taskType: "bug",
          triggerIds: ["bug-fix", "any-review"],
        });
      });

      it("starts each matching trigger once", () => {
        expect(created.runs.map((run) => run.triggerId)).toEqual(["bug-fix", "any-review"]);
        expect(ctx.spawnCalls).toHaveLength(2);
      });
    });

    describe.each(TASK_TYPES)("when selecting an Any trigger for a %s task", (taskType) => {
      let created: QuickAddResult;

      beforeEach(async () => {
        created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Do work",
          status: "todo",
          taskType,
          triggerIds: ["any-review"],
        });
      });

      it("starts the Any trigger", () => {
        expect(created.runs.map((run) => run.triggerId)).toEqual(["any-review"]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });

    describe("when selecting a nonconcrete task type", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          ctx.core.quickAdd({
            projectId: "proj_1",
            prompt: "Do work",
            status: "todo",
            taskType: "any" as never,
            triggerIds: [],
          }),
        );
      });

      it("rejects the task type", () => {
        expect(error?.message).toBe("Task type must be a concrete task type.");
      });

      it("does not create a task", () => {
        expect(ctx.createInputs).toHaveLength(0);
      });
    });
  });

  describe("first entry into the initial status", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          enabledStatuses: ["backlog", "todo"],
          triggers: {
            todo: [makeTrigger({ id: "once", name: "Once", firstEntryOnly: true })],
          },
        }),
      });
      await ctx.core.reconcile();
    });

    describe("when creating the task in the status", () => {
      let created: QuickAddResult;

      beforeEach(async () => {
        created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Do work",
          status: "todo",
          triggerIds: ["once"],
        });
      });

      it("counts the quick-add as the first entry", () => {
        expect(created.runs.map((run) => run.triggerId)).toEqual(["once"]);
      });

      describe("after moving out and back into the status", () => {
        let back: MoveTaskResult;

        beforeEach(async () => {
          await ctx.core.moveTask({ taskId: created.task.id, status: "backlog" });
          back = await ctx.core.moveTask({ taskId: created.task.id, status: "todo" });
        });

        it("does not re-run the first-entry-only trigger", () => {
          expect(back.runs).toEqual([]);
          expect(ctx.spawnCalls).toHaveLength(1);
        });
      });
    });
  });

  describe("attachments", () => {
    const attachmentBytes = new Uint8Array([1, 2, 3, 4]);
    const attachment = {
      path: "attachments/spec.txt",
      name: "spec.txt",
      mimeType: "text/plain",
      sizeBytes: attachmentBytes.byteLength,
    };
    let ctx: CoreTestContext;

    function quickAddWithAttachments(attachments: QuickAddAttachment[] = [attachment]) {
      return ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Fix checkout",
        status: "todo",
        triggerIds: ["s1"],
        attachments,
      });
    }

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({
                id: "s1",
                name: "Plan",
                prompt: { text: "Plan it", mentions: [] },
              }),
            ],
          },
        }),
        attachments: [
          {
            projectId: "proj_1",
            path: attachment.path,
            bytes: attachmentBytes,
            mimeType: "text/plain",
          },
        ],
      });
      await ctx.core.reconcile();
    });

    describe("when creating a task with an attachment", () => {
      let result: QuickAddResult;

      beforeEach(async () => {
        result = await quickAddWithAttachments();
      });

      it("uploads the project attachment to the task", () => {
        expect(ctx.uploadCalls).toHaveLength(1);
        expect(ctx.uploadCalls[0]).toMatchObject({
          taskId: result.task.id,
          fileName: "spec.txt",
          mime: "text/plain",
          token: "token-tasks",
        });
        expect(Array.from(ctx.uploadCalls[0]!.bytes)).toEqual([1, 2, 3, 4]);
      });

      it("attaches the file before starting triggers", () => {
        expect(ctx.events).toEqual(["upload:spec.txt", "spawn"]);
      });

      it("does not report attachment failures", () => {
        expect(result.attachmentErrors).toBeUndefined();
      });
    });

    describe("when the client and stored attachment MIME types differ", () => {
      beforeEach(async () => {
        await quickAddWithAttachments([{ ...attachment, mimeType: "application/json" }]);
      });

      it("uploads the stored attachment MIME type", () => {
        expect(ctx.uploadCalls[0]?.mime).toBe("text/plain");
      });
    });

    describe("when the attachment upload fails", () => {
      let result: QuickAddResult;

      beforeEach(async () => {
        ctx.control.failUpload = () => new Error("storage unavailable");
        result = await quickAddWithAttachments();
      });

      it("still creates the task", () => {
        expect(result.task).toMatchObject({ key: "TFT-1" });
      });

      it("still starts the trigger", () => {
        expect(result.runs).toHaveLength(1);
        expect(result.runs[0]).toMatchObject({ state: "done" });
      });

      it("reports the failed attachment", () => {
        expect(result.attachmentErrors).toEqual([
          { name: "spec.txt", error: "storage unavailable" },
        ]);
      });

      it("logs a warning", () => {
        expect(hasWarning(ctx, "could not attach spec.txt")).toBe(true);
      });
    });

    describe("when the project attachment is missing", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          quickAddWithAttachments([{ ...attachment, path: "attachments/missing.txt" }]),
        );
      });

      it("rejects with the attachment name", () => {
        expect(error?.message).toContain('Could not read attachment "spec.txt"');
      });

      it("does not create a task", () => {
        expect(ctx.createInputs).toHaveLength(0);
      });

      it("does not start triggers", () => {
        expect(ctx.spawnCalls).toHaveLength(0);
      });
    });

    describe("when the attachment exceeds the size limit", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          quickAddWithAttachments([{ ...attachment, sizeBytes: MAX_ATTACHMENT_BYTES + 1 }]),
        );
      });

      it("rejects with the size limit", () => {
        expect(error?.message).toBe(
          `Attachment "spec.txt" exceeds the ${MAX_ATTACHMENT_LIMIT_LABEL} limit.`,
        );
      });

      it("does not upload the file", () => {
        expect(ctx.uploadCalls).toHaveLength(0);
      });

      it("does not create a task", () => {
        expect(ctx.createInputs).toHaveLength(0);
      });
    });
  });

  describe("validation", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          enabledStatuses: ["backlog", "todo"],
          triggers: {
            todo: [makeTrigger({ id: "s1" })],
            canceled: [makeTrigger({ id: "s_canceled" })],
          },
        }),
        bbProjects: [
          makeBbProject(),
          makeBbProject({ id: "proj_2", name: "Unlinked" }),
        ],
      });
    });

    describe("with a disabled status on an unlinked BB project", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          ctx.core.quickAdd({
            projectId: "proj_2",
            prompt: "Do work",
            status: "canceled",
            triggerIds: [],
          }),
        );
      });

      it("rejects the disabled status", () => {
        expect(error?.message).toContain("not enabled");
      });

      it("does not create a Tasks project", () => {
        expect(ctx.createProjectInputs).toHaveLength(0);
      });

      it("does not create a task", () => {
        expect(ctx.createInputs).toHaveLength(0);
      });
    });

    describe("with an unknown trigger", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          ctx.core.quickAdd({
            projectId: "proj_1",
            prompt: "Do work",
            status: "todo",
            triggerIds: ["missing"],
          }),
        );
      });

      it("rejects the unknown trigger", () => {
        expect(error?.message).toContain("no longer configured");
      });

      it("does not create a task", () => {
        expect(ctx.createInputs).toHaveLength(0);
      });
    });
  });

  describe("with a BB project that has no linked Tasks project", () => {
    let ctx: CoreTestContext;
    let created: QuickAddResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: { todo: [makeTrigger({ id: "s1" })] },
        }),
        bbProjects: [
          makeBbProject(),
          makeBbProject({ id: "proj_2", name: "Unlinked" }),
        ],
      });
      created = await ctx.core.quickAdd({
        projectId: "proj_2",
        prompt: "Write docs",
        status: "todo",
        triggerIds: ["s1"],
      });
    });

    it("creates and links a Tasks project", () => {
      expect(ctx.createProjectInputs).toEqual([
        {
          name: "Unlinked",
          prefix: "UNL",
          color: "slateblue",
          folderId: null,
          linkedBbProjectId: "proj_2",
        },
      ]);
    });

    it("creates the task in the new Tasks project", () => {
      expect(ctx.createInputs).toEqual([
        {
          projectId: "tp_auto_1",
          title: "Write docs",
          description: "Write docs",
          status: "todo",
        },
      ]);
      expect(created.task.key).toBe("UNL-1");
    });

    it("starts the selected trigger in the BB project", () => {
      expect(created.runs.map((run) => run.triggerId)).toEqual(["s1"]);
      expect(ctx.spawnCalls[0]).toMatchObject({ projectId: "proj_2" });
    });

    describe("when loading the board", () => {
      let board: BoardResult;

      beforeEach(async () => {
        board = await ctx.core.getBoard({ projectId: "proj_2" });
      });

      it("uses the newly linked Tasks project", () => {
        expect(board.projects.find((project) => project.id === "proj_2")).toMatchObject({
          prefix: "UNL",
          tasksProjectId: "tp_auto_1",
        });
        expect(board.tasks.map((task) => task.id)).toEqual([created.task.id]);
      });
    });
  });

  describe("with an unlinked BB project whose derived prefix is already used", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        bbProjects: [
          makeBbProject(),
          makeBbProject({ id: "proj_2", name: "Thin Factory Tracker" }),
        ],
      });
      await ctx.core.quickAdd({
        projectId: "proj_2",
        prompt: "Write docs",
        status: "backlog",
        triggerIds: [],
      });
    });

    it("allocates a unique prefix", () => {
      expect(ctx.createProjectInputs[0]).toMatchObject({
        name: "Thin Factory Tracker",
        prefix: "TFT2",
        linkedBbProjectId: "proj_2",
      });
    });
  });

  describe("with multiple Tasks projects linked to the BB project", () => {
    let ctx: CoreTestContext;
    let error: Error | null;

    beforeEach(async () => {
      ctx = await setup({ projects: makeDuplicateLinkedProjects() });
      error = await captureError(
        ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Write docs",
          status: "backlog",
          triggerIds: [],
        }),
      );
    });

    it("rejects the ambiguous mapping", () => {
      expect(error?.message).toBe(DUPLICATE_LINK_ERROR);
    });

    it("does not create a task", () => {
      expect(ctx.createInputs).toHaveLength(0);
    });

    it("starts no threads", () => {
      expect(ctx.spawnCalls).toHaveLength(0);
    });
  });

  describe("spawn failures", () => {
    let ctx: CoreTestContext;
    let result: QuickAddResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({ id: "s1", name: "Good", prompt: { text: "Good", mentions: [] } }),
              makeTrigger({ id: "s2", name: "Broken", prompt: { text: "Broken", mentions: [] } }),
            ],
          },
        }),
      });
      ctx.control.failSpawn = (args) =>
        String((args as { title?: string }).title).includes("Broken")
          ? new Error("provider unavailable")
          : null;
      result = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Do work",
        status: "todo",
        triggerIds: ["s1", "s2"],
      });
    });

    it("records successful and failed runs per trigger", () => {
      expect(
        result.runs.map((run) => [run.triggerName, run.state, run.threadId, run.error]),
      ).toEqual([
        ["Good", "done", "thr_1", null],
        ["Broken", "failed", null, "provider unavailable"],
      ]);
    });

    it("attaches only the successfully started thread", () => {
      expect(ctx.attachCalls).toEqual([{ taskId: result.task.id, threadId: "thr_1" }]);
    });
  });

  describe("attach failures", () => {
    let ctx: CoreTestContext;
    let attached: QuickAddResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [makeTrigger({ id: "s1", name: "Good", prompt: { text: "Good", mentions: [] } })],
          },
        }),
      });
      ctx.control.failAttach = true;
      attached = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Do work",
        status: "todo",
        triggerIds: ["s1"],
      });
    });

    it("keeps the thread ID on a retryable attachment failure", () => {
      expect(attached.runs).toMatchObject([
        { state: "failed", threadId: "thr_1", error: "attach failed" },
      ]);
    });

    it("logs a warning", () => {
      expect(hasWarning(ctx, "could not attach")).toBe(true);
    });
  });

  describe("serialization with reconcile", () => {
    let ctx: CoreTestContext;
    let result: QuickAddResult;
    let reconciled: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [makeTrigger({ id: "s1", name: "Plan", prompt: { text: "Plan", mentions: [] } })],
          },
        }),
      });
      await ctx.core.reconcile();
      [result, reconciled] = await Promise.all([
        ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Do work",
          status: "todo",
          triggerIds: ["s1"],
        }),
        ctx.core.reconcile(),
      ]);
    });

    it("starts the quick-add run once", () => {
      expect(result.runs).toHaveLength(1);
    });

    it("returns no reconcile runs", () => {
      expect(reconciled.runs).toEqual([]);
    });

    it("spawns one thread", () => {
      expect(ctx.spawnCalls).toHaveLength(1);
    });
  });
});

describe("runTask", () => {
  describe("with an existing linked task", () => {
    let ctx: CoreTestContext;
    let result: RunTaskResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeTodoTriggersConfig(),
        tasks: [makeTask()],
      });
      await ctx.core.reconcile();
      result = await ctx.core.runTask({
        taskId: "task_1",
        name: "  Review  ",
        prompt: makeMentionedQuickAddPrompt(),
      });
    });

    it("starts one manual run with the trimmed name", () => {
      expect(result.runs).toHaveLength(1);
      expect(result.runs[0]).toMatchObject({
        taskId: "task_1",
        triggerName: "Review",
        threadId: "thr_1",
        state: "done",
        error: null,
      });
    });

    it("uses the configured thread defaults and a managed worktree", () => {
      expect(ctx.spawnCalls[0]).toMatchObject({
        projectId: "proj_1",
        environment: {
          type: "host",
          hostId: "host_1",
          workspace: {
            type: "managed-worktree",
            baseBranch: { kind: "default" },
          },
        },
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "high",
        serviceTier: "fast",
        permissionMode: "auto",
        title: "TFT-1 · Fix login · Review",
      });
    });

    it("preserves skill and thread mentions after the Plan prefix", () => {
      const prompt = makeMentionedQuickAddPrompt();
      const input = ctx.spawnCalls[0]!.input as Array<{
        text: string;
        mentions: Array<{ start: number; end: number; resource: Record<string, unknown> }>;
      }>;
      const body = input[0]!;
      const skill = body.mentions.find((mention) => mention.resource.name === "review")!;
      const thread = body.mentions.find((mention) => mention.resource.kind === "thread")!;

      expect(body.text.startsWith("/plan ")).toBe(true);
      expect(body.text.slice(skill.start, skill.end)).toBe("/review");
      expect(skill.start).toBe("/plan ".length + prompt.text.indexOf("/review"));
      expect(body.text.slice(thread.start, thread.end)).toBe("@thread:thr_source");
      expect(thread.start).toBe("/plan ".length + prompt.text.indexOf("@thread:thr_source"));
      expect(thread.resource).toEqual({
        kind: "thread",
        threadId: "thr_source",
        projectId: "proj_1",
        label: "Source thread",
      });
    });

    it("includes the standard task context and progress instructions", () => {
      const input = ctx.spawnCalls[0]!.input as Array<{ text: string }>;
      expect(input[0]!.text).toContain("Task TFT-1 — Fix login");
      expect(input[0]!.text).toContain("Reproduce and fix it.");
      expect(input[0]!.text).toContain("bb tasks show TFT-1");
      expect(input[0]!.text).toContain("bb tasks attachment get <attachment-id> --out <path>");
      expect(input[0]!.text).toContain("bb tasks comment TFT-1");
      expect(input[0]!.text).toContain("Do not change the task's status");
    });

    it("attaches the spawned thread to the task", () => {
      expect(ctx.attachCalls).toEqual([{ taskId: "task_1", threadId: "thr_1" }]);
    });

    it("returns the unchanged task summary", () => {
      expect(result.task).toEqual({
        id: "task_1",
        key: "TFT-1",
        title: "Fix login",
        status: "todo",
        taskType: "task",
      });
    });

    it("does not update the task through Tasks", () => {
      expect(ctx.updateInputs).toEqual([]);
      expect(ctx.tasks[0]?.status).toBe("todo");
    });

    it("does not change reusable trigger configuration", async () => {
      expect(await ctx.core.getConfig()).toEqual(makeTodoTriggersConfig());
    });

    it("persists the run on the task's board card", async () => {
      const board = await ctx.core.getBoard({ projectId: "proj_1" });
      expect(board.tasks[0]?.runs).toEqual(result.runs);
    });

    describe("on the next reconcile", () => {
      let reconciled: ReconcileResult;

      beforeEach(async () => {
        reconciled = await ctx.core.reconcile();
      });

      it("does not report a status transition", () => {
        expect(reconciled.transitions).toBe(0);
      });

      it("does not start another run", () => {
        expect(reconciled.runs).toEqual([]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });
  });

  describe("with Project checkout selected", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({ config: makeConfig(), tasks: [makeTask()] });
      await ctx.core.runTask({
        taskId: "task_1",
        environment: "project-checkout",
        prompt: { text: "Review it", mentions: [] },
      });
    });

    it("starts the thread in the unmanaged project checkout", () => {
      expect(ctx.spawnCalls[0]).toMatchObject({
        environment: {
          type: "host",
          hostId: "host_1",
          workspace: { type: "unmanaged", path: null },
        },
      });
    });
  });

  describe("when the name is empty", () => {
    let result: RunTaskResult;

    beforeEach(async () => {
      const ctx = await setup({ config: makeConfig(), tasks: [makeTask()] });
      result = await ctx.core.runTask({
        taskId: "task_1",
        name: "",
        prompt: { text: "Review the implementation\nwith care", mentions: [] },
      });
    });

    it("uses the prompt preview as the run name", () => {
      expect(result.runs[0]?.triggerName).toBe("Review the implementation");
    });
  });

  describe("with repeated runs using the same name", () => {
    let ctx: CoreTestContext;
    let first: RunTaskResult;
    let second: RunTaskResult;

    beforeEach(async () => {
      ctx = await setup({ config: makeConfig(), tasks: [makeTask()] });
      const input = {
        taskId: "task_1",
        name: "Review",
        prompt: { text: "Review it", mentions: [] },
      };
      first = await ctx.core.runTask(input);
      second = await ctx.core.runTask(input);
    });

    it("starts a separate thread for each run", () => {
      expect(first.runs[0]?.threadId).toBe("thr_1");
      expect(second.runs[0]?.threadId).toBe("thr_2");
      expect(ctx.spawnCalls).toHaveLength(2);
    });

    it("creates distinct run and ephemeral trigger ids", () => {
      expect(first.runs[0]?.id).not.toBe(second.runs[0]?.id);
      expect(first.runs[0]?.triggerId).not.toBe(second.runs[0]?.triggerId);
    });

    it("shows both same-name runs on the board", async () => {
      const board = await ctx.core.getBoard({ projectId: "proj_1" });
      expect(board.tasks[0]?.runs.map((run) => run.triggerName)).toEqual(["Review", "Review"]);
    });
  });

  describe("when spawning fails", () => {
    let ctx: CoreTestContext;
    let result: RunTaskResult;

    beforeEach(async () => {
      ctx = await setup({ config: makeConfig(), tasks: [makeTask()] });
      ctx.control.failSpawn = () => new Error("provider unavailable");
      result = await ctx.core.runTask({
        taskId: "task_1",
        name: "Review",
        prompt: { text: "Review it", mentions: [] },
      });
    });

    it("returns a failed run with the spawn error", () => {
      expect(result.runs[0]).toMatchObject({
        triggerName: "Review",
        state: "failed",
        threadId: null,
        error: "provider unavailable",
      });
    });

    it("persists the failed run on the board", async () => {
      const board = await ctx.core.getBoard({ projectId: "proj_1" });
      expect(board.tasks[0]?.runs).toEqual(result.runs);
    });

    it("does not attach a thread", () => {
      expect(ctx.attachCalls).toEqual([]);
    });
  });

  describe("validation", () => {
    describe("with a blank prompt", () => {
      let ctx: CoreTestContext;
      let error: Error | null;

      beforeEach(async () => {
        ctx = await setup({ tasks: [makeTask()] });
        error = await captureError(
          ctx.core.runTask({
            taskId: "task_1",
            prompt: { text: "  \n", mentions: [] },
          }),
        );
      });

      it("rejects with a prompt error", () => {
        expect(error?.message).toBe("Write a run prompt first.");
      });

      it("does not start a thread", () => {
        expect(ctx.spawnCalls).toHaveLength(0);
      });
    });

    describe("with an unknown task", () => {
      let error: Error | null;

      beforeEach(async () => {
        const ctx = await setup();
        error = await captureError(
          ctx.core.runTask({
            taskId: "missing",
            prompt: { text: "Review it", mentions: [] },
          }),
        );
      });

      it("rejects with a task-not-found error", () => {
        expect(error?.message).toBe("Task not found: missing");
      });
    });

    describe("without provider and model defaults", () => {
      let ctx: CoreTestContext;
      let error: Error | null;

      beforeEach(async () => {
        ctx = await setup({
          config: makeConfig({ defaults: { providerId: "", model: "" } }),
          tasks: [makeTask()],
        });
        error = await captureError(
          ctx.core.runTask({
            taskId: "task_1",
            prompt: { text: "Review it", mentions: [] },
          }),
        );
      });

      it("rejects with a settings error", () => {
        expect(error?.message).toBe(
          "Choose a default provider and model in Settings before starting threads.",
        );
      });

      it("does not start a thread", () => {
        expect(ctx.spawnCalls).toHaveLength(0);
      });
    });

    describe("with an unlinked Tasks project", () => {
      let error: Error | null;

      beforeEach(async () => {
        const ctx = await setup({
          config: makeConfig(),
          projects: [makeProject({ linkedBbProjectId: null })],
          tasks: [makeTask()],
        });
        error = await captureError(
          ctx.core.runTask({
            taskId: "task_1",
            prompt: { text: "Review it", mentions: [] },
          }),
        );
      });

      it("rejects with a project-linkage error", () => {
        expect(error?.message).toBe("The task's Tasks project is not linked to a BB project.");
      });
    });

    describe("with multiple Tasks projects linked to the BB project", () => {
      let error: Error | null;

      beforeEach(async () => {
        const ctx = await setup({
          config: makeConfig(),
          projects: makeDuplicateLinkedProjects(),
          tasks: [makeTask()],
        });
        error = await captureError(
          ctx.core.runTask({
            taskId: "task_1",
            prompt: { text: "Review it", mentions: [] },
          }),
        );
      });

      it("rejects the ambiguous mapping", () => {
        expect(error?.message).toBe(DUPLICATE_LINK_ERROR);
      });
    });

    describe("with an archived task", () => {
      let ctx: CoreTestContext;
      let error: Error | null;

      beforeEach(async () => {
        let timestamp = ARCHIVE_TEST_START;
        ctx = await setup({
          config: makeConfig({ autoArchiveDays: 1 }),
          tasks: [makeTask({ status: "done" })],
          now: () => timestamp,
        });
        await ctx.core.reconcile();
        timestamp += DAY_MS;
        await ctx.core.reconcile();
        error = await captureError(
          ctx.core.runTask({
            taskId: "task_1",
            prompt: { text: "Review it", mentions: [] },
          }),
        );
      });

      it("rejects with an unarchive-first error", () => {
        expect(error?.message).toBe("Unarchive the task before starting a run.");
      });

      it("does not start a thread", () => {
        expect(ctx.spawnCalls).toHaveLength(0);
      });
    });
  });
});

describe("moveTask", () => {
  describe("with linked and unlinked projects", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      const unlinked = makeProject({
        id: "tp_2",
        name: "Unlinked",
        prefix: "UNL",
        linkedBbProjectId: null,
      });
      ctx = await setup({
        config: makeConfig({
          enabledStatuses: ["backlog", "todo", "in_progress", "done"],
          triggers: {
            in_progress: [makeTrigger({ id: "s_ip" })],
            canceled: [makeTrigger({ id: "s_canceled" })],
          },
        }),
        projects: [makeProject(), unlinked],
        tasks: [
          makeTask({ id: "t1", status: "todo" }),
          makeTask({ id: "t2", projectId: "tp_2", key: "UNL-1", status: "todo" }),
        ],
      });
      await ctx.core.reconcile();
    });

    describe("when moving a linked task to an enabled status", () => {
      let moved: MoveTaskResult;

      beforeEach(async () => {
        moved = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
      });

      it("updates the task through Tasks", () => {
        expect(ctx.updateInputs).toEqual([
          { taskId: "t1", status: "in_progress", authorName: "Thin Factory" },
        ]);
        expect(moved.task).toMatchObject({ id: "t1", status: "in_progress" });
      });

      it("starts the status trigger", () => {
        expect(moved.runs.map((run) => [run.triggerId, run.state])).toEqual([
          ["s_ip", "done"],
        ]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });

    describe("when moving the task to the same status", () => {
      let same: MoveTaskResult;

      beforeEach(async () => {
        await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
        same = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
      });

      it("does not start triggers again", () => {
        expect(same.runs).toEqual([]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });

      it("does not update the task again", () => {
        expect(ctx.updateInputs).toHaveLength(1);
      });
    });

    describe("when the Tasks update response is lost", () => {
      let firstError: Error | null;
      let retry: MoveTaskResult;

      beforeEach(async () => {
        ctx.control.failUpdateAfterCommit = new Error("connection lost after commit");
        firstError = await captureError(ctx.core.moveTask({ taskId: "t1", status: "in_progress" }));
        retry = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
      });

      it("recovers the committed transition on a same-status retry", () => {
        expect(firstError?.message).toBe("connection lost after commit");
        expect(retry.runs).toHaveLength(1);
        expect(retry.runs[0]).toMatchObject({ state: "done", threadId: "thr_1" });
        expect(ctx.spawnCalls).toHaveLength(1);
      });

      it("does not queue the recovered transition again on reconcile", async () => {
        const result = await ctx.core.reconcile();
        expect(result.transitions).toBe(0);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });

    describe("when moving the task to a disabled status", () => {
      let disabled: MoveTaskResult;

      beforeEach(async () => {
        await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
        disabled = await ctx.core.moveTask({ taskId: "t1", status: "canceled" });
      });

      it("updates the task status", () => {
        expect(disabled.task.status).toBe("canceled");
        expect(ctx.updateInputs).toHaveLength(2);
      });

      it("does not start triggers", () => {
        expect(disabled.runs).toEqual([]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });

    describe("when moving an unlinked task", () => {
      let unlinkedMove: MoveTaskResult;

      beforeEach(async () => {
        await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
        unlinkedMove = await ctx.core.moveTask({ taskId: "t2", status: "in_progress" });
      });

      it("updates the unlinked task without starting triggers", () => {
        expect(unlinkedMove.task.status).toBe("in_progress");
        expect(unlinkedMove.runs).toEqual([]);
        expect(ctx.spawnCalls).toHaveLength(1);
      });
    });
  });

  describe("serialization with reconcile", () => {
    let ctx: CoreTestContext;
    let moved: MoveTaskResult;
    let reconciled: ReconcileResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: { todo: [makeTrigger({ id: "s1" })] },
        }),
        tasks: [makeTask({ id: "t1", status: "backlog" })],
      });
      await ctx.core.reconcile();
      [moved, reconciled] = await Promise.all([
        ctx.core.moveTask({ taskId: "t1", status: "todo" }),
        ctx.core.reconcile(),
      ]);
    });

    it("starts the move run once", () => {
      expect(moved.runs.map((run) => run.triggerId)).toEqual(["s1"]);
      expect(ctx.spawnCalls).toHaveLength(1);
    });

    it("returns no duplicate reconcile runs", () => {
      expect(reconciled.runs).toEqual([]);
      expect(reconciled.transitions).toBe(0);
    });
  });

  describe("with multiple Tasks projects linked to the BB project", () => {
    let ctx: CoreTestContext;
    let moved: MoveTaskResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: { in_progress: [makeTrigger({ id: "s_ip" })] },
        }),
        projects: makeDuplicateLinkedProjects(),
        tasks: [makeTask({ id: "t1", status: "todo" })],
      });
      await ctx.core.reconcile();
      moved = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
    });

    it("updates the task status", () => {
      expect(moved.task.status).toBe("in_progress");
    });

    it("does not start automatic runs", () => {
      expect(moved.runs).toEqual([]);
      expect(ctx.spawnCalls).toHaveLength(0);
    });
  });

  describe("task type filtering", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({
                id: "task-plan",
                name: "Plan",
                taskType: "task",
                prompt: { text: "Plan", mentions: [] },
              }),
              makeTrigger({
                id: "bug-fix",
                name: "Fix bug",
                taskType: "bug",
                prompt: { text: "Fix bug", mentions: [] },
              }),
            ],
          },
        }),
      });
      await ctx.core.reconcile();
    });

    describe("when moving a bug task", () => {
      let created: QuickAddResult;
      let moved: MoveTaskResult;

      beforeEach(async () => {
        created = await ctx.core.quickAdd({
          projectId: "proj_1",
          prompt: "Crash",
          status: "backlog",
          taskType: "bug",
          triggerIds: [],
        });
        moved = await ctx.core.moveTask({ taskId: created.task.id, status: "todo" });
      });

      it("preserves the stored task type on the moved task", () => {
        expect(moved.task).toMatchObject({
          id: created.task.id,
          taskType: "bug",
          status: "todo",
        });
      });

      it("starts only the bug trigger", () => {
        expect(moved.runs.map((run) => run.triggerId)).toEqual(["bug-fix"]);
      });
    });

    describe("when moving a task with the default type", () => {
      let moved: MoveTaskResult;

      beforeEach(async () => {
        ctx.pushTask(
          makeTask({
            id: "t_direct",
            number: 2,
            key: "TFT-2",
            title: "Direct task",
            status: "backlog",
            position: 2,
          }),
        );
        await ctx.core.reconcile();
        moved = await ctx.core.moveTask({ taskId: "t_direct", status: "todo" });
      });

      it("uses the task type", () => {
        expect(moved.task.taskType).toBe("task");
      });

      it("starts only the task trigger", () => {
        expect(moved.runs.map((run) => run.triggerId)).toEqual(["task-plan"]);
      });
    });
  });

  describe("unknown tasks", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup();
    });

    it("rejects an unknown task", async () => {
      await expect(ctx.core.moveTask({ taskId: "missing", status: "done" })).rejects.toThrow(
        "Task not found",
      );
    });
  });

  describe("first-entry-only triggers", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          enabledStatuses: ["backlog", "todo", "in_progress"],
          triggers: {
            in_progress: [
              makeTrigger({
                id: "once",
                name: "Once",
                prompt: { text: "Once", mentions: [] },
                firstEntryOnly: true,
              }),
              makeTrigger({
                id: "always",
                name: "Always",
                prompt: { text: "Always", mentions: [] },
                firstEntryOnly: false,
              }),
            ],
          },
        }),
        tasks: [makeTask({ id: "t1", status: "todo" })],
      });
      await ctx.core.reconcile();
    });

    describe("on the first move into the status", () => {
      let first: MoveTaskResult;

      beforeEach(async () => {
        first = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
      });

      it("starts both first-entry-only and repeatable triggers", () => {
        expect(first.runs.map((run) => run.triggerId)).toEqual(["once", "always"]);
      });
    });

    describe("on a later move into the status", () => {
      let second: MoveTaskResult;

      beforeEach(async () => {
        await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
        await ctx.core.moveTask({ taskId: "t1", status: "todo" });
        second = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
      });

      it("starts only repeatable triggers", () => {
        expect(second.runs.map((run) => run.triggerId)).toEqual(["always"]);
      });

      it("has started three threads across both entries", () => {
        expect(ctx.spawnCalls).toHaveLength(3);
      });
    });
  });
});

describe("editTask", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setup({
      config: makeConfig({
        triggers: { todo: [makeTrigger({ id: "s_todo", firstEntryOnly: false })] },
      }),
      tasks: [
        makeTask({
          id: "t1",
          title: "Before",
          description: "Before\nKeep these details",
          status: "todo",
        }),
      ],
    });
    await ctx.core.reconcile();
  });

  describe("when editing an existing task", () => {
    let edited: EditTaskResult;
    let signalsBeforeEdit: number;

    beforeEach(async () => {
      signalsBeforeEdit = ctx.host.harness.inspection.realtimeSignals.length;
      edited = await ctx.core.editTask({
        taskId: "t1",
        prompt: { text: "  After\nKeep these details  ", mentions: [] },
      });
    });

    it("updates the derived title and full description through Tasks", () => {
      expect(ctx.updateInputs).toEqual([
        {
          taskId: "t1",
          title: "After",
          description: "After\nKeep these details",
          authorName: "Thin Factory",
        },
      ]);
    });

    it("returns the updated task summary", () => {
      expect(edited).toEqual({
        id: "t1",
        key: "TFT-1",
        title: "After",
        status: "todo",
        taskType: "task",
      });
    });

    it("preserves the task status", () => {
      expect(ctx.tasks.find((task) => task.id === "t1")?.status).toBe("todo");
    });

    it("does not start status triggers", () => {
      expect(ctx.spawnCalls).toHaveLength(0);
    });

    it("publishes a board update", () => {
      const signals = ctx.host.harness.inspection.realtimeSignals.slice(signalsBeforeEdit);
      expect(signals).toContainEqual({
        channel: "board-changed",
        payload: { projectId: "tp_1" },
      });
    });

    describe("on the next reconcile", () => {
      let reconciled: ReconcileResult;

      beforeEach(async () => {
        reconciled = await ctx.core.reconcile();
      });

      it("does not report a status transition", () => {
        expect(reconciled.transitions).toBe(0);
      });

      it("does not start triggers", () => {
        expect(ctx.spawnCalls).toHaveLength(0);
      });
    });
  });

  describe("when the task has a stored type", () => {
    let edited: EditTaskResult;

    beforeEach(async () => {
      const created = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Crash",
        status: "backlog",
        taskType: "bug",
        triggerIds: [],
      });
      edited = await ctx.core.editTask({
        taskId: created.task.id,
        prompt: { text: "Crash on logout", mentions: [] },
      });
    });

    it("preserves the task type", () => {
      expect(edited.taskType).toBe("bug");
    });
  });

  describe("when the trimmed prompt is unchanged", () => {
    let edited: EditTaskResult;

    beforeEach(async () => {
      edited = await ctx.core.editTask({
        taskId: "t1",
        prompt: { text: "  Before\nKeep these details  ", mentions: [] },
      });
    });

    it("returns the current task", () => {
      expect(edited.title).toBe("Before");
    });

    it("does not update the task", () => {
      expect(ctx.updateInputs).toHaveLength(0);
    });
  });

  describe("with a blank prompt", () => {
    let error: Error | null;

    beforeEach(async () => {
      error = await captureError(
        ctx.core.editTask({ taskId: "t1", prompt: { text: "   ", mentions: [] } }),
      );
    });

    it("rejects the edit", () => {
      expect(error?.message).toBe("Write a task prompt first.");
    });

    it("does not update the task", () => {
      expect(ctx.updateInputs).toHaveLength(0);
    });
  });

  it("rejects an unknown task", async () => {
    await expect(
      ctx.core.editTask({ taskId: "missing", prompt: { text: "After", mentions: [] } }),
    ).rejects.toThrow("Task not found");
  });

  describe("prompt mentions", () => {
    let prompt: PromptDraft;

    beforeEach(async () => {
      prompt = makeMentionedQuickAddPrompt();
      await ctx.core.editTask({ taskId: "t1", prompt });
    });

    it("returns the edited prompt and metadata on the board", async () => {
      const board = await ctx.core.getBoard({ projectId: "proj_1" });

      expect(board.tasks[0]?.prompt).toEqual(prompt);
    });

    it("uses the edited description and mentions in later runs", async () => {
      await ctx.core.moveTask({ taskId: "t1", status: "backlog" });
      await ctx.core.moveTask({ taskId: "t1", status: "todo" });

      expect(ctx.spawnCalls).toHaveLength(1);
      const input = ctx.spawnCalls[0]!.input as Array<{
        text: string;
        mentions: Array<{ start: number; end: number; resource: Record<string, unknown> }>;
      }>;
      const body = input[0]!;
      const skill = body.mentions.find((mention) => mention.resource.name === "review")!;
      const thread = body.mentions.find((mention) => mention.resource.kind === "thread")!;
      expect(body.text).toContain(prompt.text);
      expect(body.text.slice(skill.start, skill.end)).toBe("/review");
      expect(body.text.slice(thread.start, thread.end)).toBe("@thread:thr_source");
    });
  });

  describe("when only mention metadata changes", () => {
    let prompt: PromptDraft;

    beforeEach(async () => {
      prompt = makeMentionedQuickAddPrompt();
      ctx.editTask("t1", { title: "Fix checkout", description: prompt.text });
      await ctx.core.editTask({ taskId: "t1", prompt });
    });

    it("does not rewrite unchanged Tasks fields", () => {
      expect(ctx.updateInputs).toHaveLength(0);
    });

    it("stores the metadata for the board", async () => {
      const board = await ctx.core.getBoard({ projectId: "proj_1" });
      expect(board.tasks[0]?.prompt).toEqual(prompt);
    });
  });

  it("uses the title as the editor prompt when the description is empty", async () => {
    ctx.editTask("t1", { description: "" });

    const board = await ctx.core.getBoard({ projectId: "proj_1" });

    expect(board.tasks[0]?.prompt).toEqual({ text: "Before", mentions: [] });
  });
});

describe("setTaskType", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setup({
      config: makeConfig({
        triggers: {
          todo: [
            makeTrigger({
              id: "task-plan",
              name: "Task plan",
              taskType: "task",
              prompt: { text: "Plan task", mentions: [] },
            }),
            makeTrigger({
              id: "bug-fix",
              name: "Fix bug",
              taskType: "bug",
              prompt: { text: "Fix bug", mentions: [] },
            }),
            makeTrigger({
              id: "any-plan",
              name: "Any plan",
              taskType: "any",
              prompt: { text: "Plan any", mentions: [] },
            }),
          ],
        },
      }),
      tasks: [makeTask({ id: "t1", title: "Direct task", status: "backlog" })],
    });
    await ctx.core.reconcile();
  });

  describe("when changing a task to bug", () => {
    let updated: SetTaskTypeResult;
    let signalsBefore: number;

    beforeEach(async () => {
      signalsBefore = ctx.host.harness.inspection.realtimeSignals.length;
      updated = await ctx.core.setTaskType({ taskId: "t1", taskType: "bug" });
    });

    it("returns the updated task summary", () => {
      expect(updated).toEqual({
        id: "t1",
        key: "TFT-1",
        title: "Direct task",
        status: "backlog",
        taskType: "bug",
      });
    });

    it("stores the edited type on the board", async () => {
      const board = await ctx.core.getBoard({ projectId: "proj_1" });
      expect(board.tasks.find((task) => task.id === "t1")).toMatchObject({ taskType: "bug" });
    });

    it("does not start status triggers", () => {
      expect(ctx.spawnCalls).toHaveLength(0);
    });

    it("publishes a board update for the task's project", () => {
      expect(ctx.host.harness.inspection.realtimeSignals.slice(signalsBefore)).toContainEqual({
        channel: "board-changed",
        payload: { projectId: "tp_1" },
      });
    });

    describe("after reloading the core", () => {
      let board: BoardResult;

      beforeEach(async () => {
        const reloaded = createCore(ctx.host.bb);
        board = await reloaded.getBoard({ projectId: "proj_1" });
      });

      it("keeps the edited task type", () => {
        expect(board.tasks.find((task) => task.id === "t1")).toMatchObject({ taskType: "bug" });
      });
    });

    describe("on the next reconcile without a status change", () => {
      let result: ReconcileResult;

      beforeEach(async () => {
        result = await ctx.core.reconcile();
      });

      it("does not start triggers", () => {
        expect(result).toMatchObject({ transitions: 0, runs: [] });
        expect(ctx.spawnCalls).toHaveLength(0);
      });
    });

    describe("when the task later moves to todo", () => {
      let moved: MoveTaskResult;

      beforeEach(async () => {
        moved = await ctx.core.moveTask({ taskId: "t1", status: "todo" });
      });

      it("uses the edited type's triggers together with Any triggers", () => {
        expect(moved.runs.map((run) => run.triggerId)).toEqual(["bug-fix", "any-plan"]);
        expect(ctx.spawnCalls).toHaveLength(2);
      });
    });
  });

  describe("when setting the current type", () => {
    let signalsBefore: number;
    let result: SetTaskTypeResult;

    beforeEach(async () => {
      signalsBefore = ctx.host.harness.inspection.realtimeSignals.length;
      result = await ctx.core.setTaskType({ taskId: "t1", taskType: "task" });
    });

    it("keeps the type without publishing a board update", () => {
      expect(result.taskType).toBe("task");
      expect(
        ctx.host.harness.inspection.realtimeSignals
          .slice(signalsBefore)
          .filter((signal) => signal.channel === "board-changed"),
      ).toEqual([]);
    });
  });

  describe("when the requested task type is not concrete", () => {
    let error: Error | null;

    beforeEach(async () => {
      error = await captureError(
        ctx.core.setTaskType({ taskId: "t1", taskType: "any" as never }),
      );
    });

    it("rejects the task type", () => {
      expect(error?.message).toBe("Task type must be a concrete task type.");
    });

    it("keeps the original task type", async () => {
      const board = await ctx.core.getBoard({ projectId: "proj_1" });
      expect(board.tasks.find((task) => task.id === "t1")).toMatchObject({ taskType: "task" });
    });
  });

  it("rejects an unknown task", async () => {
    await expect(ctx.core.setTaskType({ taskId: "missing", taskType: "bug" })).rejects.toThrow(
      "Task not found",
    );
  });
});

describe("config", () => {
  describe("defaults", () => {
    let ctx: CoreTestContext;
    let initial: ThinFactoryConfig;

    beforeEach(async () => {
      ctx = await setup();
      initial = await ctx.core.getConfig();
    });

    it("enables all statuses by default", () => {
      expect(initial.enabledStatuses).toEqual([...TASK_STATUSES]);
    });

    it("starts with no todo triggers", () => {
      expect(initial.triggers.todo).toEqual([]);
    });

    it("uses safe default thread defaults", () => {
      expect(initial.defaults).toMatchObject({
        providerId: "",
        model: "",
        permissionMode: "auto",
      });
    });
  });

  describe("saving config", () => {
    let ctx: CoreTestContext;
    const config = makeConfig({
      enabledStatuses: ["todo", "done"],
      triggers: { todo: [makeTrigger({ id: "s1" })] },
    });

    beforeEach(async () => {
      ctx = await setup();
      await ctx.core.saveConfig(config);
    });

    it("persists the validated config across reloads", async () => {
      const reloaded = createCore(ctx.host.bb);
      expect(await reloaded.getConfig()).toEqual(config);
    });

    it("emits a config-changed realtime signal", () => {
      expect(
        ctx.host.harness.inspection.realtimeSignals.some(
          (signal) => signal.channel === "config-changed",
        ),
      ).toBe(true);
    });

    describe("when saving the same config again", () => {
      let signalsBefore: number;

      beforeEach(async () => {
        signalsBefore = ctx.host.harness.inspection.realtimeSignals.length;
        await ctx.core.saveConfig(config);
      });

      it("does not publish another config or board change", () => {
        expect(ctx.host.harness.inspection.realtimeSignals).toHaveLength(signalsBefore);
      });
    });
  });

  describe("saving over an invalid stored config", () => {
    let ctx: CoreTestContext;
    let signalsBefore: number;

    beforeEach(async () => {
      ctx = await setup();
      await ctx.host.bb.storage.kv.set("config", { invalid: true });
      signalsBefore = ctx.host.harness.inspection.realtimeSignals.length;
      await ctx.core.saveConfig(makeConfig());
    });

    it("replaces the invalid stored config", async () => {
      expect(await ctx.core.getConfig()).toEqual(makeConfig());
    });

    it("publishes the config change", () => {
      const signals = ctx.host.harness.inspection.realtimeSignals.slice(signalsBefore);
      expect(signals.some((signal) => signal.channel === "config-changed")).toBe(true);
    });
  });

  describe("saving an Any task type trigger", () => {
    let ctx: CoreTestContext;
    const config = makeConfig({
      triggers: {
        todo: [
          makeTrigger({
            id: "any-review",
            name: "Any review",
            taskType: "any",
            prompt: { text: "Review it", mentions: [] },
          }),
        ],
      },
    });

    beforeEach(async () => {
      ctx = await setup();
      await ctx.core.saveConfig(config);
    });

    it("persists the Any trigger across reloads", async () => {
      const reloaded = createCore(ctx.host.bb);
      expect(await reloaded.getConfig()).toEqual(config);
    });
  });

  describe("loading configs stored before auto-archive", () => {
    let ctx: CoreTestContext;
    let loaded: ThinFactoryConfig;

    beforeEach(async () => {
      ctx = await setup();
      const legacy = JSON.parse(JSON.stringify(makeConfig())) as {
        autoArchiveDays?: number;
      };
      delete legacy.autoArchiveDays;
      await ctx.host.bb.storage.kv.set("config", legacy);
      loaded = await ctx.core.getConfig();
    });

    it("defaults auto-archive to disabled", () => {
      expect(loaded.autoArchiveDays).toBe(0);
    });

    it("preserves the existing configuration", () => {
      expect(loaded.defaults).toEqual(makeConfig().defaults);
      expect(loaded.enabledStatuses).toEqual(makeConfig().enabledStatuses);
    });
  });

  describe("loading configs stored before newer trigger attributes", () => {
    describe("without firstEntryOnly", () => {
      let ctx: CoreTestContext;
      let loaded: ThinFactoryConfig;

      beforeEach(async () => {
        ctx = await setup();
        const legacy = JSON.parse(
          JSON.stringify(
            makeConfig({
              triggers: {
                todo: [makeTrigger({ id: "s1" })],
              },
            }),
          ),
        ) as { triggers: { todo: Array<{ firstEntryOnly?: boolean }> } };
        delete legacy.triggers.todo[0]!.firstEntryOnly;
        await ctx.host.bb.storage.kv.set("config", legacy);
        loaded = await ctx.core.getConfig();
      });

      it("defaults first-entry-only to true", () => {
        expect(loaded.triggers.todo[0]).toMatchObject({ id: "s1", firstEntryOnly: true });
      });
    });

    describe("without taskType", () => {
      let ctx: CoreTestContext;
      let loaded: ThinFactoryConfig;

      beforeEach(async () => {
        ctx = await setup();
        const legacy = JSON.parse(
          JSON.stringify(
            makeConfig({
              triggers: {
                todo: [makeTrigger({ id: "s1" })],
              },
            }),
          ),
        ) as { triggers: { todo: Array<{ taskType?: string }> } };
        delete legacy.triggers.todo[0]!.taskType;
        await ctx.host.bb.storage.kv.set("config", legacy);
        loaded = await ctx.core.getConfig();
      });

      it("defaults the trigger task type to task", () => {
        expect(loaded.triggers.todo[0]).toMatchObject({ id: "s1", taskType: "task" });
      });
    });
  });

  describe("loading configs stored before thread environment", () => {
    let ctx: CoreTestContext;
    let loaded: ThinFactoryConfig;

    beforeEach(async () => {
      ctx = await setup();
      const legacy = JSON.parse(
        JSON.stringify(
          makeConfig({
            triggers: { todo: [makeTrigger({ id: "s1" })] },
          }),
        ),
      ) as { triggers: { todo: Array<{ environment?: string }> } };
      delete legacy.triggers.todo[0]!.environment;
      await ctx.host.bb.storage.kv.set("config", legacy);
      loaded = await ctx.core.getConfig();
    });

    it("defaults the trigger environment to worktree", () => {
      expect(loaded.triggers.todo[0]!.environment).toBe("worktree");
    });
  });

  describe("loading configs stored before per-trigger thread mode", () => {
    let ctx: CoreTestContext;
    let loaded: ThinFactoryConfig;

    beforeEach(async () => {
      ctx = await setup();
      const legacy = JSON.parse(
        JSON.stringify(
          makeConfig({
            triggers: { todo: [makeTrigger({ id: "s1" })] },
          }),
        ),
      ) as {
        defaults: { mode?: string };
        triggers: { todo: Array<{ mode?: string }> };
      };
      legacy.defaults.mode = "build";
      delete legacy.triggers.todo[0]!.mode;
      await ctx.host.bb.storage.kv.set("config", legacy);
      loaded = await ctx.core.getConfig();
    });

    it("defaults the trigger thread mode to plan", () => {
      expect(loaded.triggers.todo[0]!.mode).toBe("plan");
    });

    it("drops the legacy global thread mode", () => {
      expect("mode" in loaded.defaults).toBe(false);
    });
  });

  describe("validation", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup();
    });

    describe("with an invalid auto-archive threshold", () => {
      it("rejects a negative number of days", async () => {
        await expect(
          ctx.core.saveConfig(makeConfig({ autoArchiveDays: -1 })),
        ).rejects.toThrow();
      });

      it("rejects a fractional number of days", async () => {
        await expect(
          ctx.core.saveConfig(makeConfig({ autoArchiveDays: 1.5 })),
        ).rejects.toThrow();
      });
    });

    describe("with no enabled statuses", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(ctx.core.saveConfig(makeConfig({ enabledStatuses: [] })));
      });

      it("rejects the config", () => {
        expect(error?.message).toMatch(/Enable at least one status/);
      });
    });

    describe("with a duplicate enabled status", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          ctx.core.saveConfig(
            makeConfig({
              enabledStatuses: ["todo", "todo"],
            }),
          ),
        );
      });

      it("rejects the duplicate status", () => {
        expect(error?.message).toMatch(/only be enabled once/);
      });
    });

    describe("with an empty trigger prompt", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          ctx.core.saveConfig(
            makeConfig({
              triggers: {
                backlog: [
                  makeTrigger({
                    id: "s1",
                    prompt: { text: "   ", mentions: [] },
                  }),
                ],
              },
            }),
          ),
        );
      });

      it("rejects the empty prompt", () => {
        expect(error?.message).toMatch(/Trigger prompt cannot be empty/);
      });
    });

    describe("with a mismatched skill mention", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          ctx.core.saveConfig(
            makeConfig({
              triggers: {
                backlog: [
                  makeTrigger({
                    id: "s1",
                    prompt: {
                      text: "do /plan-the-work",
                      mentions: [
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
                      ],
                    },
                  }),
                ],
              },
            }),
          ),
        );
      });

      it("rejects the mention range", () => {
        expect(error?.message).toMatch(/must match/);
      });
    });

    describe("with enabled triggers and no default model", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(
          ctx.core.saveConfig(
            makeConfig({
              defaults: { providerId: "", model: "" },
              triggers: { backlog: [makeTrigger({ id: "s1" })] },
            }),
          ),
        );
      });

      it("rejects the missing defaults", () => {
        expect(error?.message).toMatch(/Choose a default provider and model/);
      });
    });

    describe("with an empty trigger prompt on a hidden status", () => {
      let saved: ThinFactoryConfig;

      beforeEach(async () => {
        saved = await ctx.core.saveConfig(
          makeConfig({
            enabledStatuses: ["todo"],
            defaults: { providerId: "", model: "" },
            triggers: {
              done: [
                makeTrigger({
                  id: "hidden",
                  prompt: { text: "", mentions: [] },
                }),
              ],
            },
          }),
        );
      });

      it("allows saving the hidden trigger", () => {
        expect(saved).toMatchObject({ enabledStatuses: ["todo"] });
      });
    });
  });
});

describe("RPC schema validation", () => {
  it("accepts Any trigger task types in config", () => {
    const config = makeConfig({
      triggers: { todo: [makeTrigger({ id: "any-review", taskType: "any" })] },
    });
    expect(configSchema.parse(config).triggers.todo[0]?.taskType).toBe("any");
  });

  it("rejects trigger task types outside the supported options", () => {
    const config = makeConfig({
      triggers: { todo: [makeTrigger({ id: "invalid", taskType: "unknown" as never })] },
    });
    expect(configSchema.safeParse(config).success).toBe(false);
  });

  it("rejects Any as a quick-add task type", () => {
    const result = rpcContract.quick_add.input.safeParse({
      projectId: "proj_1",
      prompt: "Do work",
      status: "todo",
      taskType: "any",
      triggerIds: [],
      attachments: [],
    });
    expect(result.success).toBe(false);
  });

  it("rejects Any when setting a task type", () => {
    const result = rpcContract.set_task_type.input.safeParse({
      taskId: "t1",
      taskType: "any",
    });
    expect(result.success).toBe(false);
  });

  it("accepts a concrete task type when setting a task type", () => {
    const result = rpcContract.set_task_type.input.safeParse({
      taskId: "t1",
      taskType: "bug",
    });
    expect(result.success).toBe(true);
  });

  it("accepts model overrides on quick_add and run_task", () => {
    const model = makeModelSelection();
    const quickAdd = rpcContract.quick_add.input.safeParse({
      projectId: "proj_1",
      prompt: "Do work",
      status: "todo",
      taskType: "task",
      triggerIds: [],
      attachments: [],
      model,
    });
    const runTask = rpcContract.run_task.input.safeParse({
      taskId: "t1",
      name: "Review",
      environment: "worktree",
      prompt: { text: "Do work", mentions: [] },
      model,
    });
    expect(quickAdd.success).toBe(true);
    expect(runTask.success).toBe(true);
  });

  it("rejects a model override with a blank model", () => {
    const result = rpcContract.run_task.input.safeParse({
      taskId: "t1",
      name: "Review",
      environment: "worktree",
      prompt: { text: "Do work", mentions: [] },
      model: makeModelSelection({ model: " " }),
    });
    expect(result.success).toBe(false);
  });
});

describe("watcher", () => {
  let ctx: CoreTestContext;
  let controller: AbortController;
  let done: Promise<void>;

  beforeEach(async () => {
    ctx = await setup({
      tasks: [makeTask({ id: "t1", status: "todo" })],
    });
    controller = new AbortController();
    done = ctx.core.startWatcher(controller.signal);
    await ctx.core.getBoard({ projectId: null });
  });

  it("runs an initial reconcile on startup", () => {
    expect(ctx.rpcCalls.filter((call) => call.method === "listAllTasks")).toHaveLength(2);
  });

  it("does not spawn threads during the initial baseline", () => {
    expect(ctx.spawnCalls).toHaveLength(0);
  });

  describe("when aborted", () => {
    beforeEach(() => {
      controller.abort();
    });

    it("stops cleanly", async () => {
      await expect(done).resolves.toBeUndefined();
    });
  });
});

describe("watcher recovery shutdown", () => {
  it("does not start recovery after reconciliation is aborted", async () => {
    const ctx = await setup({ tasks: [makeTask()] });
    savePendingRun(ctx);
    let releaseTasks!: () => void;
    let notifyTasksCalled!: () => void;
    const tasksCalled = new Promise<void>((resolve) => {
      notifyTasksCalled = resolve;
    });
    const tasksReleased = new Promise<void>((resolve) => {
      releaseTasks = resolve;
    });
    let firstCall = true;
    ctx.control.listAllTasksHandler = async () => {
      if (firstCall) {
        firstCall = false;
        notifyTasksCalled();
        await tasksReleased;
      }
      return [makeTask()];
    };

    const controller = new AbortController();
    const done = ctx.core.startWatcher(controller.signal);
    await tasksCalled;
    controller.abort();
    releaseTasks();
    await done;

    expect(ctx.spawnCalls).toHaveLength(0);
  });
});

describe("getBoard", () => {
  describe("project selection and task runs", () => {
    let ctx: CoreTestContext;
    let added: QuickAddResult;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [makeTrigger({ id: "s1", name: "Plan", prompt: { text: "Plan", mentions: [] } })],
          },
        }),
        bbProjects: [
          makeBbProject({ id: "proj_2", name: "Other" }),
          makeBbProject({ id: "proj_ctx", name: "Payments" }),
          makeBbProject({ id: "proj_unlinked", name: "Unlinked" }),
        ],
        projects: [
          makeProject({ id: "tp_2", name: "Other", prefix: "OTH", linkedBbProjectId: "proj_2" }),
          makeProject({
            id: "tp_1",
            name: "Payments",
            prefix: "TFT",
            linkedBbProjectId: "proj_ctx",
          }),
        ],
      });
      await ctx.core.reconcile();
      added = await ctx.core.quickAdd({
        projectId: "proj_ctx",
        prompt: "Do work",
        status: "todo",
        triggerIds: ["s1"],
      });
    });

    describe("with a preferred BB project", () => {
      let preferred: BoardResult;

      beforeEach(async () => {
        preferred = await ctx.core.getBoard({
          projectId: null,
          preferredBbProjectId: "proj_ctx",
        });
      });

      it("selects the matching BB project", () => {
        expect(preferred.selectedProjectId).toBe("proj_ctx");
      });

      it("returns all active BB projects", () => {
        expect(preferred.projects.map((project) => project.id)).toEqual([
          "proj_2",
          "proj_ctx",
          "proj_unlinked",
        ]);
      });

      it("includes the linked Tasks project details", () => {
        expect(preferred.projects.find((project) => project.id === "proj_ctx")).toEqual({
          id: "proj_ctx",
          name: "Payments",
          prefix: "TFT",
          tasksProjectId: "tp_1",
          conflictingTasksProjects: [],
        });
      });

      it("includes the task with its runs", () => {
        expect(preferred.tasks).toHaveLength(1);
        expect(preferred.tasks[0]).toMatchObject({
          id: added.task.id,
          key: "TFT-1",
          status: "todo",
          runs: [{ triggerId: "s1", state: "done", threadId: "thr_1" }],
        });
      });
    });

    describe("without a preferred BB project", () => {
      let fallback: BoardResult;

      beforeEach(async () => {
        fallback = await ctx.core.getBoard({ projectId: null });
      });

      it("falls back to the most recently used project", () => {
        expect(fallback.selectedProjectId).toBe("proj_ctx");
      });
    });

    describe("with an explicit BB project", () => {
      let explicit: BoardResult;

      beforeEach(async () => {
        explicit = await ctx.core.getBoard({ projectId: "proj_2" });
      });

      it("selects the explicit project", () => {
        expect(explicit.selectedProjectId).toBe("proj_2");
      });

      it("returns its tasks", () => {
        expect(explicit.tasks).toEqual([]);
      });
    });

    describe("with an explicit BB project without a linked Tasks project", () => {
      let unlinked: BoardResult;

      beforeEach(async () => {
        unlinked = await ctx.core.getBoard({ projectId: "proj_unlinked" });
      });

      it("selects the BB project", () => {
        expect(unlinked.selectedProjectId).toBe("proj_unlinked");
      });

      it("reports no linked Tasks project", () => {
        expect(unlinked.projects.find((project) => project.id === "proj_unlinked")).toEqual({
          id: "proj_unlinked",
          name: "Unlinked",
          prefix: null,
          tasksProjectId: null,
          conflictingTasksProjects: [],
        });
      });

      it("returns no tasks", () => {
        expect(unlinked.tasks).toEqual([]);
      });
    });

    describe("with a missing project", () => {
      let error: Error | null;

      beforeEach(async () => {
        error = await captureError(ctx.core.getBoard({ projectId: "missing" }));
      });

      it("rejects the request", () => {
        expect(error?.message).toContain("Project not found");
      });
    });
  });

  describe("scoped and bounded run history", () => {
    describe("with runs for multiple projects and tasks", () => {
      let ctx: CoreTestContext;
      let board: BoardResult;
      let statements: string[];

      beforeEach(async () => {
        ctx = await setup({
          bbProjects: [makeBbProject(), makeBbProject({ id: "proj_2", name: "Other" })],
          projects: [
            makeProject(),
            makeProject({
              id: "tp_2",
              name: "Other",
              prefix: "OTH",
              linkedBbProjectId: "proj_2",
            }),
          ],
          tasks: [
            makeTask({ id: "t1", status: "todo", position: 1 }),
            makeTask({ id: "t2", number: 2, key: "TFT-2", status: "todo", position: 2 }),
            makeTask({
              id: "t3",
              projectId: "tp_2",
              number: 1,
              key: "OTH-1",
              status: "todo",
            }),
          ],
        });
        await ctx.core.reconcile();
        makeStoredRun(ctx, ctx.tasks.find((task) => task.id === "t1")!, 1, 100);
        makeStoredRun(ctx, ctx.tasks.find((task) => task.id === "t2")!, 2, 101);
        makeStoredRun(ctx, ctx.tasks.find((task) => task.id === "t3")!, 3, 102);
        const capture = captureSqliteStatements(ctx);
        try {
          board = await ctx.core.getBoard({ projectId: "proj_1" });
          statements = [...capture.statements];
        } finally {
          capture.restore();
        }
      });

      it("returns runs only for tasks on the selected board", () => {
        expect(board.tasks.map((task) => task.id)).toEqual(["t1", "t2"]);
        expect(board.tasks.flatMap((task) => task.runs.map((run) => run.triggerName))).toEqual([
          "Run 1",
          "Run 2",
        ]);
      });

      it("queries runs only for the visible task ids", () => {
        const runQueries = statements.filter((sql) => /from runs/i.test(sql));
        expect(runQueries).toHaveLength(1);
        expect(runQueries[0]).toMatch(/where task_id in/i);
      });
    });

    describe("with more runs than the board history limit", () => {
      let board: BoardResult;

      beforeEach(async () => {
        const ctx = await setup({ tasks: [makeTask({ id: "t1", status: "todo" })] });
        await ctx.core.reconcile();
        const task = ctx.tasks[0]!;
        for (let index = 1; index <= 25; index += 1) {
          makeStoredRun(ctx, task, index, index);
        }
        board = await ctx.core.getBoard({ projectId: "proj_1" });
      });

      it("returns the newest runs for each task", () => {
        expect(board.tasks[0]?.runs.map((run) => run.triggerName)).toEqual(
          Array.from({ length: 20 }, (_, index) => `Run ${index + 6}`),
        );
      });
    });

    describe("with no visible tasks", () => {
      it("does not query runs", async () => {
        const ctx = await setup({ tasks: [makeTask({ id: "t1", status: "done" })] });
        await ctx.core.reconcile();
        makeStoredRun(ctx, ctx.tasks[0]!, 1, 100);
        const capture = captureSqliteStatements(ctx);
        try {
          const board = await ctx.core.getBoard({ projectId: "proj_1", showArchived: true });
          expect(board.tasks).toEqual([]);
          expect(capture.statements.filter((sql) => /from runs/i.test(sql))).toEqual([]);
        } finally {
          capture.restore();
        }
      });
    });
  });

  describe("with multiple Tasks projects linked to one BB project", () => {
    let ctx: CoreTestContext;
    let board: BoardResult;
    let otherBoard: BoardResult;

    beforeEach(async () => {
      ctx = await setup({
        bbProjects: [
          makeBbProject(),
          makeBbProject({ id: "proj_2", name: "Other" }),
        ],
        projects: [
          ...makeDuplicateLinkedProjects(),
          makeProject({
            id: "tp_3",
            name: "Other",
            prefix: "OTH",
            linkedBbProjectId: "proj_2",
          }),
        ],
        tasks: [
          makeTask({ id: "t1" }),
          makeTask({ id: "t3", projectId: "tp_3", key: "OTH-1" }),
        ],
      });
      board = await ctx.core.getBoard({ projectId: "proj_1" });
      otherBoard = await ctx.core.getBoard({ projectId: "proj_2" });
    });

    it("reports the conflicting trackers without selecting one", () => {
      expect(board.projects.find((project) => project.id === "proj_1")).toEqual({
        id: "proj_1",
        name: "Thin Tracker",
        prefix: null,
        tasksProjectId: null,
        conflictingTasksProjects: ["Darkknight (DAR)", "Default (DEF)"],
      });
    });

    it("returns no tasks for the ambiguous project", () => {
      expect(board.tasks).toEqual([]);
    });

    it("keeps the uniquely linked project usable", () => {
      expect(otherBoard.projects.find((project) => project.id === "proj_2")).toEqual({
        id: "proj_2",
        name: "Other",
        prefix: "OTH",
        tasksProjectId: "tp_3",
        conflictingTasksProjects: [],
      });
    });

    it("returns tasks for the uniquely linked project", () => {
      expect(otherBoard.tasks.map((task) => task.id)).toEqual(["t3"]);
    });
  });

  describe("last used project", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        bbProjects: [
          makeBbProject({ id: "proj_1", name: "First" }),
          makeBbProject({ id: "proj_2", name: "Second" }),
        ],
        projects: [
          makeProject({ id: "tp_1", name: "First", prefix: "FST", linkedBbProjectId: "proj_1" }),
          makeProject({ id: "tp_2", name: "Second", prefix: "SND", linkedBbProjectId: "proj_2" }),
        ],
      });
    });

    describe("without a remembered project", () => {
      let board: BoardResult;

      beforeEach(async () => {
        board = await ctx.core.getBoard({ projectId: null });
      });

      it("falls back to the first active BB project", () => {
        expect(board.selectedProjectId).toBe("proj_1");
      });
    });

    describe("without a remembered project and with a preferred BB project", () => {
      let board: BoardResult;

      beforeEach(async () => {
        board = await ctx.core.getBoard({
          projectId: null,
          preferredBbProjectId: "proj_2",
        });
      });

      it("selects the preferred BB project", () => {
        expect(board.selectedProjectId).toBe("proj_2");
      });
    });

    describe("when a project was selected explicitly", () => {
      let reopened: BoardResult;

      beforeEach(async () => {
        await ctx.core.getBoard({ projectId: "proj_2" });
        reopened = await ctx.core.getBoard({
          projectId: null,
          preferredBbProjectId: "proj_1",
        });
      });

      it("selects the most recently used project over the preferred one", () => {
        expect(reopened.selectedProjectId).toBe("proj_2");
      });
    });

    describe("when a task was added to a project", () => {
      let reopened: BoardResult;

      beforeEach(async () => {
        await ctx.core.quickAdd({
          projectId: "proj_2",
          prompt: "Do work",
          status: "backlog",
          triggerIds: [],
        });
        reopened = await ctx.core.getBoard({
          projectId: null,
          preferredBbProjectId: "proj_1",
        });
      });

      it("selects the project used by quick-add", () => {
        expect(reopened.selectedProjectId).toBe("proj_2");
      });
    });

    describe("across a core reload", () => {
      let reopened: BoardResult;

      beforeEach(async () => {
        await ctx.core.getBoard({ projectId: "proj_2" });
        const reloaded = createCore(ctx.host.bb);
        reopened = await reloaded.getBoard({
          projectId: null,
          preferredBbProjectId: "proj_1",
        });
      });

      it("remembers the most recently used project", () => {
        expect(reopened.selectedProjectId).toBe("proj_2");
      });
    });

    describe("when the remembered project is no longer active", () => {
      let reopened: BoardResult;

      beforeEach(async () => {
        await ctx.host.bb.storage.kv.set("last-used-bb-project-id", "proj_gone");
        reopened = await ctx.core.getBoard({
          projectId: null,
          preferredBbProjectId: "proj_1",
        });
      });

      it("falls back to the preferred BB project", () => {
        expect(reopened.selectedProjectId).toBe("proj_1");
      });
    });
  });

  describe("personal BB projects", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        bbProjects: [
          makeBbProject({ id: "proj_1", name: "Work" }),
          makeBbProject({ id: "proj_personal", name: "Personal", kind: "personal" }),
        ],
      });
    });

    it("does not list the personal project", async () => {
      const board = await ctx.core.getBoard({ projectId: null });
      expect(board.projects.map((project) => project.id)).toEqual(["proj_1"]);
    });
  });

  describe("unavailable Tasks plugin", () => {
    let ctx: CoreTestContext;
    let error: Error | null;

    beforeEach(async () => {
      ctx = await setup();
      ctx.control.failListProjects = Object.assign(new Error("Plugin tasks is not running"), {
        code: "plugin_not_running",
      });
      error = await captureError(ctx.core.getBoard({ projectId: null }));
    });

    it("translates the failure into a clear error", () => {
      expect(error?.message).toBe(TASKS_UNAVAILABLE_MESSAGE);
    });
  });
});

describe("listSkills", () => {
  describe("mapping skills from the linked project", () => {
    let ctx: CoreTestContext;
    let skillCall: unknown;
    let result: { skills: SkillOption[] };

    beforeEach(async () => {
      ctx = await setup();
      const rawSkills = [
        { name: "zeta", description: null, scope: "provider-project" },
        { name: "alpha", description: "A", scope: "bb-user" },
        { name: "alpha", description: "duplicate", scope: "bb-user" },
        { name: "beta", description: "B", scope: "shared-user" },
        { name: "gamma", description: "G", scope: "plugin" },
        { name: "shared", description: null, scope: "shared-project" },
      ];
      ctx.host.harness.sdk.stub("skills.list", async (args) => {
        skillCall = args;
        return { skills: rawSkills };
      });
      result = await ctx.core.listSkills();
    });

    it("requests skills for the linked project", () => {
      expect(skillCall).toEqual({ projectId: "proj_1", environmentId: null });
    });

    it("maps skill scopes to origins", () => {
      expect(result.skills).toEqual<SkillOption[]>([
        { name: "alpha", description: "A", origin: "user" },
        { name: "beta", description: "B", origin: "user" },
        { name: "gamma", description: "G", origin: "user" },
        { name: "shared", description: null, origin: "project" },
        { name: "zeta", description: null, origin: "project" },
      ]);
    });

    it("deduplicates skills by name", () => {
      expect(result.skills.filter((skill) => skill.name === "alpha")).toHaveLength(1);
    });

    it("sorts skills by name", () => {
      expect(result.skills.map((skill) => skill.name)).toEqual([
        "alpha",
        "beta",
        "gamma",
        "shared",
        "zeta",
      ]);
    });
  });

  describe("fallback to the personal BB project", () => {
    let ctx: CoreTestContext;
    let skillCall: unknown;
    let result: { skills: SkillOption[] };

    beforeEach(async () => {
      ctx = await setup({ projects: [makeProject({ linkedBbProjectId: null })] });
      ctx.host.harness.sdk.stub("projects.list", async () => [
        { id: "proj_other", kind: "standard" },
        { id: "proj_personal", kind: "personal" },
      ]);
      ctx.host.harness.sdk.stub("skills.list", async (args) => {
        skillCall = args;
        return { skills: [] };
      });
      result = await ctx.core.listSkills();
    });

    it("uses the personal BB project", () => {
      expect(skillCall).toEqual({ projectId: "proj_personal", environmentId: null });
    });

    it("returns the skills response", () => {
      expect(result).toEqual({ skills: [] });
    });
  });
});

describe("durable trigger runs", () => {
  async function reloadCore(ctx: CoreTestContext, now: () => number, operationTimeoutMs = 5) {
    let core: Core | undefined;
    const reloaded = await ctx.host.harness.lifecycle.reload((bb) => {
      core = createCore(bb, { now, operationTimeoutMs });
    });
    hosts.push(reloaded);
    ctx.host = reloaded;
    ctx.core = core!;
  }

  describe("launch persistence", () => {
    let ctx: CoreTestContext;
    let result: QuickAddResult;
    let stateAtSpawn: string | undefined;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({ triggers: { todo: [makeTrigger({ id: "s1" })] } }),
      });
      ctx.control.spawnHandler = async () => {
        stateAtSpawn = openStore(ctx.host.bb).listRuns()[0]?.state;
        return { id: "thr_1" };
      };
      result = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Durable work",
        status: "todo",
        triggerIds: ["s1"],
      });
    });

    it("persists a pending run before attempting the spawn", () => {
      expect(stateAtSpawn).toBe("pending");
      expect(result.runs[0]?.state).toBe("done");
    });

    it("seeds the thread with its run idempotency metadata", () => {
      const stored = openStore(ctx.host.bb).getRun(result.runs[0]!.id)!;
      expect(ctx.spawnCalls[0]).toMatchObject({
        pluginMetadata: {
          thinFactoryRunId: stored.id,
          thinFactoryRunIdempotencyKey: stored.idempotencyKey,
        },
      });
    });
  });

  describe("restart recovery", () => {
    let time: number;
    let ctx: CoreTestContext;

    beforeEach(async () => {
      time = 0;
      ctx = await setup({ now: () => time, operationTimeoutMs: 5 });
    });

    it("recovers a persisted pending run without duplicating it", async () => {
      const pending = savePendingRun(ctx);
      await reloadCore(ctx, () => time);
      let stateAtSpawn: string | undefined;
      ctx.control.spawnHandler = async () => {
        stateAtSpawn = openStore(ctx.host.bb).getRun(pending.id)?.state;
        return { id: "thr_recovered" };
      };

      const [run] = await ctx.core.recoverRuns();

      expect(run).toMatchObject({ id: pending.id, state: "done", threadId: "thr_recovered" });
      expect(stateAtSpawn).toBe("pending");
      expect(ctx.spawnCalls).toHaveLength(1);
      expect(await ctx.core.recoverRuns()).toEqual([]);
      expect(ctx.spawnCalls).toHaveLength(1);
    });

    it("adopts a thread whose spawn response was lost before restart", async () => {
      const pending = savePendingRun(ctx);
      const store = openStore(ctx.host.bb);
      const claimed = store.beginRunAttempt(pending.id, 0, 8)!;
      store.markSpawnAttempted(pending.id, {
        attemptCount: claimed.attemptCount,
        leaseUntil: 8,
      });
      time = 20;
      await reloadCore(ctx, () => time);
      ctx.host.harness.sdk.stub("threads.list", async () => [
        makeThreadResponse({ id: "thr_existing", projectId: "proj_1" }),
      ]);
      ctx.host.harness.sdk.stub("threads.experimental_listPluginMetadata", async () => ({
        threads: [
          {
            threadId: "thr_existing",
            metadata: { thinFactoryRunIdempotencyKey: pending.idempotencyKey },
          },
        ],
      }));

      const [run] = await ctx.core.recoverRuns();

      expect(run).toMatchObject({ id: pending.id, state: "done", threadId: "thr_existing" });
      expect(ctx.spawnCalls).toHaveLength(0);
      expect(ctx.attachCalls).toEqual([{ taskId: "task_1", threadId: "thr_existing" }]);
    });
  });

  describe("automatic retry after a transient spawn failure", () => {
    let time: number;
    let ctx: CoreTestContext;
    let created: QuickAddResult;

    beforeEach(async () => {
      time = 0;
      ctx = await setup({
        now: () => time,
        maxRunAttempts: 3,
        retryBaseDelayMs: 10,
        config: makeConfig({
          triggers: { todo: [makeTrigger({ id: "once", firstEntryOnly: true })] },
        }),
      });
      let attempts = 0;
      ctx.control.failSpawn = () => {
        attempts += 1;
        return attempts === 1 ? new Error("temporary provider outage") : null;
      };
      created = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Durable work",
        status: "todo",
        triggerIds: ["once"],
      });
    });

    it("records the failure and schedules a retry", () => {
      expect(created.runs[0]).toMatchObject({ state: "failed", error: "temporary provider outage" });
    });

    it("does not retry before the backoff expires", async () => {
      expect(await ctx.core.recoverRuns()).toEqual([]);
      expect(ctx.spawnCalls).toHaveLength(1);
    });

    it("retries the same run after the backoff expires", async () => {
      time = 10;
      const [run] = await ctx.core.recoverRuns();
      expect(run).toMatchObject({ id: created.runs[0]!.id, state: "done", threadId: "thr_2" });
      expect(ctx.spawnCalls).toHaveLength(2);
    });
  });

  describe("manual retry for a first-entry-only trigger", () => {
    let ctx: CoreTestContext;
    let created: QuickAddResult;

    beforeEach(async () => {
      ctx = await setup({
        maxRunAttempts: 1,
        config: makeConfig({
          triggers: { todo: [makeTrigger({ id: "once", firstEntryOnly: true })] },
        }),
      });
      ctx.control.failSpawn = () => new Error("provider unavailable");
      created = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Durable work",
        status: "todo",
        triggerIds: ["once"],
      });
      ctx.control.failSpawn = null;
    });

    it("retries successfully without another status transition", async () => {
      const run = await ctx.core.retryRun({ runId: created.runs[0]!.id });
      expect(run).toMatchObject({ state: "done", threadId: "thr_2" });
      expect(ctx.spawnCalls).toHaveLength(2);
    });

    it("does not consume another first entry after the retry", async () => {
      await ctx.core.retryRun({ runId: created.runs[0]!.id });
      await ctx.core.moveTask({ taskId: created.task.id, status: "in_progress" });
      const reentry = await ctx.core.moveTask({ taskId: created.task.id, status: "todo" });
      expect(reentry.runs).toEqual([]);
      expect(ctx.spawnCalls).toHaveLength(2);
    });
  });

  describe("retry after attachment failure", () => {
    let ctx: CoreTestContext;
    let created: QuickAddResult;

    beforeEach(async () => {
      ctx = await setup({
        maxRunAttempts: 1,
        config: makeConfig({ triggers: { todo: [makeTrigger({ id: "s1" })] } }),
      });
      ctx.control.failAttach = true;
      created = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Durable work",
        status: "todo",
        triggerIds: ["s1"],
      });
      ctx.control.failAttach = false;
    });

    it("resumes the started run without spawning a duplicate thread", async () => {
      expect(created.runs[0]).toMatchObject({ state: "failed", threadId: "thr_1" });
      const run = await ctx.core.retryRun({ runId: created.runs[0]!.id });
      expect(run).toMatchObject({ state: "done", threadId: "thr_1" });
      expect(ctx.spawnCalls).toHaveLength(1);
      expect(ctx.attachCalls).toEqual([{ taskId: created.task.id, threadId: "thr_1" }]);
    });
  });

  describe("spawn timeouts", () => {
    it("surfaces an actionable timeout error", async () => {
      const ctx = await setup({
        operationTimeoutMs: 5,
        maxRunAttempts: 1,
        config: makeConfig({ triggers: { todo: [makeTrigger({ id: "s1" })] } }),
      });
      ctx.control.spawnHandler = () => new Promise(() => {});

      const result = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Durable work",
        status: "todo",
        triggerIds: ["s1"],
      });

      expect(result.runs[0]?.state).toBe("failed");
      expect(result.runs[0]?.error).toContain("timed out after 5 ms");
      expect(result.runs[0]?.error).toContain("Check BB and provider connectivity");
    });

    it("uses the original in-flight spawn when it resolves after a timeout", async () => {
      let time = 0;
      const ctx = await setup({
        now: () => time,
        operationTimeoutMs: 5,
        maxRunAttempts: 3,
        retryBaseDelayMs: 1,
        config: makeConfig({ triggers: { todo: [makeTrigger({ id: "s1" })] } }),
      });
      let resolveSpawn: ((thread: { id: string }) => void) | undefined;
      ctx.control.spawnHandler = () =>
        new Promise((resolve) => {
          resolveSpawn = resolve;
        });
      const created = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Durable work",
        status: "todo",
        triggerIds: ["s1"],
      });
      expect(created.runs[0]?.state).toBe("failed");

      time = 1;
      const recovery = ctx.core.recoverRuns();
      resolveSpawn!({ id: "thr_late" });
      const [run] = await recovery;

      expect(run).toMatchObject({ state: "done", threadId: "thr_late" });
      expect(ctx.spawnCalls).toHaveLength(1);
    });
  });

  describe("overlapping recovery after a spawn timeout", () => {
    let time: number;
    let ctx: CoreTestContext;
    let pending: StoredRun;
    let secondCore: Core;
    let resolveSpawn: ((thread: { id: string }) => void) | undefined;
    let rejectSpawn: ((cause: Error) => void) | undefined;

    beforeEach(async () => {
      time = 0;
      ctx = await setup({
        now: () => time,
        operationTimeoutMs: 5,
        retryBaseDelayMs: 1,
        maxRunAttempts: 5,
      });
      pending = savePendingRun(ctx);
      ctx.control.spawnHandler = () =>
        new Promise<{ id: string }>((resolve, reject) => {
          resolveSpawn = resolve;
          rejectSpawn = reject;
        });
      await ctx.core.recoverRuns();
      secondCore = createCore(ctx.host.bb, {
        now: () => time,
        operationTimeoutMs: 5,
        retryBaseDelayMs: 1,
        maxRunAttempts: 5,
      });
    });

    async function recoverWithSecondCore() {
      time = 100;
      return secondCore.recoverRuns();
    }

    async function settleOriginalSpawn() {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    it("does not spawn a replacement while the original outcome is uncertain", async () => {
      const [waiting] = await recoverWithSecondCore();

      expect(waiting?.state).toBe("failed");
      expect(waiting?.error).toContain("uncertain");
      expect(ctx.spawnCalls).toHaveLength(1);
      rejectSpawn?.(new Error("original spawn rejected"));
      await settleOriginalSpawn();
    });

    it("adopts the original thread when it appears after the timeout", async () => {
      await recoverWithSecondCore();
      ctx.host.harness.sdk.stub("threads.list", async () => [
        makeThreadResponse({ id: "thr_late", projectId: "proj_1" }),
      ]);
      ctx.host.harness.sdk.stub("threads.experimental_listPluginMetadata", async () => ({
        threads: [
          {
            threadId: "thr_late",
            metadata: { thinFactoryRunId: pending.id },
          },
        ],
      }));
      resolveSpawn?.({ id: "thr_late" });
      await settleOriginalSpawn();
      time = 200;

      const [recovered] = await secondCore.recoverRuns();

      expect(recovered).toMatchObject({ state: "done", threadId: "thr_late" });
      expect(ctx.spawnCalls).toHaveLength(1);
    });

    it("allows a new spawn after the original attempt rejects", async () => {
      await recoverWithSecondCore();
      rejectSpawn?.(new Error("original spawn rejected"));
      await settleOriginalSpawn();
      ctx.control.spawnHandler = async () => ({ id: "thr_retry" });
      time = 200;

      const [recovered] = await secondCore.recoverRuns();

      expect(recovered).toMatchObject({ state: "done", threadId: "thr_retry" });
      expect(ctx.spawnCalls).toHaveLength(2);
    });
  });

  describe("multiple triggers for one transition", () => {
    let ctx: CoreTestContext;
    let created: QuickAddResult;

    beforeEach(async () => {
      ctx = await setup({
        maxRunAttempts: 1,
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({ id: "good", name: "Good" }),
              makeTrigger({ id: "broken", name: "Broken" }),
            ],
          },
        }),
      });
      ctx.control.failSpawn = (args) =>
        String((args as { title?: string }).title).includes("Broken")
          ? new Error("provider unavailable")
          : null;
      created = await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Durable work",
        status: "todo",
        triggerIds: ["good", "broken"],
      });
      ctx.control.failSpawn = null;
    });

    it("retries only the failed trigger", async () => {
      const failed = created.runs.find((run) => run.triggerId === "broken")!;
      const retried = await ctx.core.retryRun({ runId: failed.id });
      const board = await ctx.core.getBoard({ projectId: "proj_1" });

      expect(retried).toMatchObject({ state: "done", threadId: "thr_3" });
      expect(board.tasks[0]?.runs.map((run) => [run.triggerId, run.state])).toEqual([
        ["good", "done"],
        ["broken", "done"],
      ]);
      expect(new Set(created.runs.map((run) => run.id)).size).toBe(2);
      expect(ctx.spawnCalls).toHaveLength(3);
    });
  });
});

describe("model overrides", () => {
  const customModel = makeModelSelection({
    providerId: "opencode",
    model: "gpt-5-mini",
    reasoningLevel: "low",
    serviceTier: "default",
  });

  describe("automatic triggers", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        planProviders: ["codex", "opencode", "pi"],
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({ id: "s1", name: "Default model" }),
              makeTrigger({
                id: "s2",
                name: "Custom model",
                mode: "build",
                model: customModel,
                prompt: { text: "Build it", mentions: [] },
              }),
            ],
          },
        }),
        tasks: [makeTask({ id: "t1", status: "todo" })],
      });
      await ctx.core.reconcile();
      ctx.pushTask(
        makeTask({
          id: "t2",
          number: 2,
          key: "TFT-2",
          title: "New work",
          description: "Do it",
          status: "todo",
          position: 2,
        }),
      );
      await ctx.core.reconcile();
    });

    it("uses the configured defaults for triggers without a model override", () => {
      expect(ctx.spawnCalls[0]).toMatchObject({
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "high",
        serviceTier: "fast",
        permissionMode: "auto",
      });
    });

    it("uses each trigger's model override", () => {
      expect(ctx.spawnCalls[1]).toMatchObject({
        providerId: "opencode",
        model: "gpt-5-mini",
        reasoningLevel: "low",
        serviceTier: "default",
        permissionMode: "auto",
      });
    });
  });

  describe("automatic triggers without global thread defaults", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        planProviders: ["opencode"],
        config: makeConfig({
          defaults: { providerId: "", model: "" },
          triggers: {
            todo: [
              makeTrigger({
                id: "s1",
                mode: "build",
                model: customModel,
                prompt: { text: "Build it", mentions: [] },
              }),
            ],
          },
        }),
        tasks: [makeTask({ id: "t1", status: "todo" })],
      });
      await ctx.core.reconcile();
      ctx.pushTask(
        makeTask({
          id: "t2",
          number: 2,
          key: "TFT-2",
          title: "New work",
          description: "Do it",
          status: "todo",
          position: 2,
        }),
      );
      await ctx.core.reconcile();
    });

    it("runs a trigger that has its own model override", () => {
      expect(ctx.spawnCalls).toHaveLength(1);
      expect(ctx.spawnCalls[0]).toMatchObject({
        providerId: "opencode",
        model: "gpt-5-mini",
        reasoningLevel: "low",
        serviceTier: "default",
        permissionMode: "auto",
      });
    });
  });

  describe("moveTask", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({
                id: "s1",
                mode: "build",
                model: customModel,
                prompt: { text: "Build it", mentions: [] },
              }),
            ],
          },
        }),
        tasks: [makeTask({ id: "t1", status: "backlog" })],
      });
      await ctx.core.reconcile();
      await ctx.core.moveTask({ taskId: "t1", status: "todo" });
    });

    it("uses the trigger's model override", () => {
      expect(ctx.spawnCalls[0]).toMatchObject({
        providerId: "opencode",
        model: "gpt-5-mini",
        reasoningLevel: "low",
        serviceTier: "default",
        permissionMode: "auto",
      });
    });
  });

  describe("quickAdd", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        planProviders: ["codex", "opencode", "pi"],
        config: makeConfig({
          triggers: {
            todo: [
              makeTrigger({
                id: "s1",
                name: "Default model",
                mode: "build",
                prompt: { text: "Build it", mentions: [] },
              }),
              makeTrigger({
                id: "s2",
                name: "Trigger model",
                mode: "build",
                model: customModel,
                prompt: { text: "Test it", mentions: [] },
              }),
            ],
          },
        }),
      });
      await ctx.core.reconcile();
    });

    it("uses each trigger's model without a quick-add override", async () => {
      await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Fix checkout",
        status: "todo",
        triggerIds: ["s1", "s2"],
      });

      expect(ctx.spawnCalls[0]).toMatchObject({
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "high",
        serviceTier: "fast",
      });
      expect(ctx.spawnCalls[1]).toMatchObject({
        providerId: "opencode",
        model: "gpt-5-mini",
        reasoningLevel: "low",
        serviceTier: "default",
      });
    });

    it("applies an explicit quick-add model override to selected triggers", async () => {
      const quickAddModel = makeModelSelection({
        providerId: "pi",
        model: "claude-sonnet",
        reasoningLevel: "medium",
        serviceTier: "fast",
      });
      await ctx.core.quickAdd({
        projectId: "proj_1",
        prompt: "Fix checkout",
        status: "todo",
        triggerIds: ["s1", "s2"],
        model: quickAddModel,
      });

      expect(ctx.spawnCalls).toHaveLength(2);
      for (const call of ctx.spawnCalls) {
        expect(call).toMatchObject({
          providerId: "pi",
          model: "claude-sonnet",
          reasoningLevel: "medium",
          serviceTier: "fast",
          permissionMode: "auto",
        });
      }
    });
  });

  describe("runTask", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setup({
        planProviders: ["codex", "opencode"],
        config: makeConfig(),
        tasks: [makeTask()],
      });
      await ctx.core.reconcile();
    });

    it("uses the selected model override and persists it for recovery", async () => {
      const result = await ctx.core.runTask({
        taskId: "task_1",
        name: "Review",
        prompt: { text: "Review it", mentions: [] },
        model: customModel,
      });

      expect(ctx.spawnCalls[0]).toMatchObject({
        providerId: "opencode",
        model: "gpt-5-mini",
        reasoningLevel: "low",
        serviceTier: "default",
        permissionMode: "auto",
      });
      const stored = openStore(ctx.host.bb).getRun(result.runs[0]!.id)!;
      expect(stored.launch?.trigger.model).toEqual(customModel);
      expect(stored.launch?.defaults).toMatchObject({
        providerId: "opencode",
        model: "gpt-5-mini",
        reasoningLevel: "low",
        serviceTier: "default",
        permissionMode: "auto",
      });
    });

    it("runs with a model override when global thread defaults are missing", async () => {
      ctx = await setup({
        planProviders: ["codex", "opencode"],
        config: makeConfig({ defaults: { providerId: "", model: "" } }),
        tasks: [makeTask()],
      });
      await ctx.core.reconcile();

      const result = await ctx.core.runTask({
        taskId: "task_1",
        prompt: { text: "Review it", mentions: [] },
        model: customModel,
      });

      expect(result.runs[0]).toMatchObject({ state: "done", threadId: "thr_1" });
      expect(ctx.spawnCalls[0]).toMatchObject({
        providerId: "opencode",
        model: "gpt-5-mini",
        reasoningLevel: "low",
        serviceTier: "default",
        permissionMode: "auto",
      });
    });

    describe("when the spawn fails and the run is retried", () => {
      let runId: string;

      beforeEach(async () => {
        ctx.control.failSpawn = () => new Error("provider unavailable");
        const result = await ctx.core.runTask({
          taskId: "task_1",
          name: "Review",
          prompt: { text: "Review it", mentions: [] },
          model: customModel,
        });
        runId = result.runs[0]!.id;
        ctx.control.failSpawn = null;
      });

      it("keeps the model override on retry", async () => {
        const retried = await ctx.core.retryRun({ runId });

        expect(retried).toMatchObject({ state: "done", threadId: "thr_2" });
        expect(ctx.spawnCalls[1]).toMatchObject({
          providerId: "opencode",
          model: "gpt-5-mini",
          reasoningLevel: "low",
          serviceTier: "default",
          permissionMode: "auto",
        });
      });
    });
  });

  describe("configuration", () => {
    it("allows trigger model overrides without global defaults", async () => {
      const ctx = await setup();
      const saved = await ctx.core.saveConfig(
        makeConfig({
          defaults: { providerId: "", model: "" },
          triggers: {
            todo: [makeTrigger({ id: "s1", model: customModel })],
          },
        }),
      );

      expect(saved.triggers.todo[0]?.model).toEqual(customModel);
    });

    it("rejects an incomplete trigger model override", async () => {
      const ctx = await setup();
      const error = await captureError(
        ctx.core.saveConfig(
          makeConfig({
            triggers: {
              todo: [
                makeTrigger({
                  id: "s1",
                  model: { ...customModel, model: " " },
                  prompt: { text: "Do it", mentions: [] },
                }),
              ],
            },
          }),
        ),
      );
      expect(error?.message).toMatch(/Choose a model/);
    });
  });
});
