import { afterEach, describe, expect, it } from "vitest";
import { createFakePluginHost, type FakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createCore } from "../core";
import {
  TASK_STATUSES,
  type SkillOption,
  type TaskStatus,
  type ThinFactoryConfig,
} from "../shared";
import { TASKS_UNAVAILABLE_MESSAGE, type TasksProject, type TasksTask } from "../tasks";
import { makeConfig, makeProject, makeTrigger, makeTask } from "./fixtures";

let hosts: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of hosts) await host.harness.lifecycle.dispose();
  hosts = [];
});

interface Control {
  failSpawn: ((args: unknown) => Error | null) | null;
  failAttach: boolean;
  failListProjects: unknown;
  failListAll: unknown;
}

async function setup(
  options: {
    config?: ThinFactoryConfig;
    projects?: TasksProject[];
    tasks?: TasksTask[];
  } = {},
) {
  const projects = options.projects ? [...options.projects] : [makeProject()];
  let taskList = options.tasks ? [...options.tasks] : [];
  const attachCalls: Array<{ taskId: string; threadId: string }> = [];
  const createInputs: Array<Record<string, unknown>> = [];
  const updateInputs: Array<Record<string, unknown>> = [];
  const spawnCalls: Array<Record<string, unknown>> = [];
  const rpcCalls: Array<{ method: string; input: Record<string, unknown> }> = [];
  const control: Control = {
    failSpawn: null,
    failAttach: false,
    failListProjects: null,
    failListAll: null,
  };

  const host = createFakePluginHost({
    pluginId: "thin-factory",
    sdk: {
      plugins: {
        callRpc: async (args) => {
          const input = (args.input ?? {}) as Record<string, unknown>;
          rpcCalls.push({ method: args.method, input });
          if (args.method === "listProjects") {
            if (control.failListProjects !== null) throw control.failListProjects;
            return { projects };
          }
          if (args.method === "listAllTasks") {
            if (control.failListAll !== null) throw control.failListAll;
            const projectId = input.projectId;
            return {
              tasks:
                projectId === undefined
                  ? taskList
                  : taskList.filter((task) => task.projectId === projectId),
            };
          }
          if (args.method === "getTask") {
            return { task: taskList.find((task) => task.id === input.taskId) ?? null };
          }
          if (args.method === "createTask") {
            createInputs.push(input);
            const project = projects.find((entry) => entry.id === input.projectId);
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
            taskList.push(task);
            return { ok: true, task };
          }
          if (args.method === "updateTask") {
            updateInputs.push(input);
            const existing = taskList.find((task) => task.id === input.taskId);
            if (existing === undefined) {
              return {
                ok: false,
                error: { code: "task_not_found", message: "Task not found" },
              };
            }
            const updated: TasksTask = {
              ...existing,
              status: input.status as TaskStatus,
              updatedAt: "2026-01-02T00:00:00.000Z",
            };
            taskList = taskList.map((task) => (task.id === updated.id ? updated : task));
            return { ok: true, task: updated };
          }
          if (args.method === "taskThreadsAttach") {
            if (control.failAttach) throw new Error("attach failed");
            attachCalls.push({
              taskId: String(input.taskId),
              threadId: String(input.threadId),
            });
            return { threadId: String(input.threadId) };
          }
          throw new Error(`unexpected tasks rpc method: ${args.method}`);
        },
      },
      threads: {
        spawn: async (args) => {
          spawnCalls.push(args as unknown as Record<string, unknown>);
          const failure = control.failSpawn?.(args);
          if (failure) throw failure;
          return { id: `thr_${spawnCalls.length}` };
        },
      },
    },
  });
  hosts.push(host);
  const core = createCore(host.bb);
  if (options.config !== undefined) await core.saveConfig(options.config);

  return {
    host,
    core,
    control,
    projects,
    attachCalls,
    createInputs,
    updateInputs,
    spawnCalls,
    rpcCalls,
    get tasks() {
      return taskList;
    },
    pushTask(task: TasksTask) {
      taskList.push(task);
    },
    setTaskStatus(taskId: string, status: TaskStatus) {
      taskList = taskList.map((task) => (task.id === taskId ? { ...task, status } : task));
    },
  };
}

describe("reconcile", () => {
  it("seeds the baseline without spawning, then starts enabled triggers for a new task", async () => {
    const ctx = await setup({
      config: makeConfig({
        triggers: {
          todo: [
            makeTrigger({ id: "s1", name: "Plan it" }),
            makeTrigger({ id: "s2", name: "Build it", prompt: { text: "Build it", mentions: [] } }),
          ],
        },
      }),
      tasks: [makeTask({ id: "t1", status: "todo" })],
    });

    const first = await ctx.core.reconcile();
    expect(first).toEqual({ seeded: true, transitions: 0, runs: [] });
    expect(ctx.spawnCalls).toHaveLength(0);

    const unchanged = await ctx.core.reconcile();
    expect(unchanged).toEqual({ seeded: false, transitions: 0, runs: [] });
    expect(ctx.spawnCalls).toHaveLength(0);

    const newTask = makeTask({
      id: "t2",
      number: 2,
      key: "TFT-2",
      title: "New work",
      description: "Do it",
      status: "todo",
      position: 2,
    });
    ctx.pushTask(newTask);
    const third = await ctx.core.reconcile();
    expect(third.seeded).toBe(false);
    expect(third.transitions).toBe(1);
    expect(third.runs.map((run) => [run.state, run.threadId, run.triggerId])).toEqual([
      ["started", "thr_1", "s1"],
      ["started", "thr_2", "s2"],
    ]);
    expect(ctx.spawnCalls).toHaveLength(2);

    const spawnArgs = ctx.spawnCalls[0]!;
    expect(spawnArgs).toMatchObject({
      projectId: "proj_1",
      environment: { type: "project-default" },
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      serviceTier: "fast",
      permissionMode: "auto",
      title: "TFT-2 · Plan it",
    });
    const input = spawnArgs.input as Array<{
      type: string;
      text: string;
      mentions: Array<Record<string, unknown>>;
    }>;
    expect(input).toHaveLength(1);
    expect(input[0]).toEqual({
      type: "text",
      text: expect.stringContaining("/plan-the-work do the work\n\nTask TFT-2 — New work"),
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
    });
    expect(input[0]!.text).toContain("Do it");
    expect(input[0]!.text).toContain("bb tasks show TFT-2");
    expect(input[0]!.text).toContain("bb tasks comment TFT-2");
    expect(input[0]!.text).not.toContain("bb tasks update TFT-2 --status");
    expect(input[0]!.text).toContain("Do not change the task's status");
    expect(ctx.attachCalls).toEqual([
      { taskId: "t2", threadId: "thr_1" },
      { taskId: "t2", threadId: "thr_2" },
    ]);

    const fourth = await ctx.core.reconcile();
    expect(fourth).toMatchObject({ transitions: 0, runs: [] });
    expect(ctx.spawnCalls).toHaveLength(2);
    expect(
      ctx.host.harness.inspection.realtimeSignals.filter(
        (signal) => signal.channel === "board-changed",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("spawns on status changes only for enabled statuses and skips unlinked projects", async () => {
    const unlinked = makeProject({ id: "tp_2", name: "Unlinked", prefix: "UNL", linkedBbProjectId: null });
    const ctx = await setup({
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
    expect(ctx.spawnCalls).toHaveLength(0);

    ctx.pushTask(makeTask({ id: "t2", projectId: "tp_2", key: "UNL-1", status: "todo" }));
    ctx.setTaskStatus("t1", "in_review");
    const disabledTransition = await ctx.core.reconcile();
    expect(disabledTransition.transitions).toBe(2);
    expect(disabledTransition.runs).toHaveLength(0);
    expect(ctx.spawnCalls).toHaveLength(0);

    ctx.setTaskStatus("t1", "in_progress");
    const enabledTransition = await ctx.core.reconcile();
    expect(enabledTransition.runs.map((run) => run.triggerId)).toEqual(["s_ip"]);

    ctx.setTaskStatus("t1", "in_progress");
    const unchangedStatus = await ctx.core.reconcile();
    expect(unchangedStatus.runs).toEqual([]);

    ctx.setTaskStatus("t1", "done");
    const doneTransition = await ctx.core.reconcile();
    expect(doneTransition.runs.map((run) => run.triggerId)).toEqual(["s_done"]);
    expect(ctx.spawnCalls.map((call) => call.title)).toEqual([
      "TFT-1 · Plan it",
      "TFT-1 · Plan it",
    ]);
  });

  it("only starts first-entry-only triggers on the first entry into a status", async () => {
    const ctx = await setup({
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

    ctx.setTaskStatus("t1", "todo");
    const first = await ctx.core.reconcile();
    expect(first.runs.map((run) => run.triggerId)).toEqual(["once", "always"]);

    ctx.setTaskStatus("t1", "backlog");
    await ctx.core.reconcile();
    ctx.setTaskStatus("t1", "todo");
    const second = await ctx.core.reconcile();
    expect(second.runs.map((run) => run.triggerId)).toEqual(["always"]);
    expect(ctx.spawnCalls).toHaveLength(3);
  });

  it("filters triggers on status transitions by the stored task type", async () => {
    const ctx = await setup({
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

    const created = await ctx.core.quickAdd({
      projectId: "tp_1",
      prompt: "Crash",
      status: "backlog",
      taskType: "bug",
      triggerIds: [],
    });
    ctx.setTaskStatus(created.task.id, "todo");
    const bugTransition = await ctx.core.reconcile();
    expect(bugTransition.runs.map((run) => run.triggerId)).toEqual(["bug-fix"]);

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
    const directTransition = await ctx.core.reconcile();
    expect(directTransition.runs.map((run) => run.triggerId)).toEqual(["task-plan"]);
  });

  it("records a status entry even when no trigger could run", async () => {
    const ctx = await setup({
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
    const disabled = await ctx.core.reconcile();
    expect(disabled.runs).toEqual([]);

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
    const reentry = await ctx.core.reconcile();
    expect(reentry.runs).toEqual([]);
    expect(ctx.spawnCalls).toHaveLength(0);
  });
});

describe("quickAdd", () => {
  it("creates a task with checked triggers only and does not double-spawn on reconcile", async () => {
    const ctx = await setup({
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

    const result = await ctx.core.quickAdd({
      projectId: "tp_1",
      prompt: "Fix the checkout bug\nMore detail here",
      status: "todo",
      triggerIds: ["s2"],
    });
    expect(ctx.createInputs).toEqual([
      {
        projectId: "tp_1",
        title: "Fix the checkout bug",
        description: "Fix the checkout bug\nMore detail here",
        status: "todo",
      },
    ]);
    expect(result.runs.map((run) => [run.triggerId, run.state, run.threadId])).toEqual([
      ["s2", "started", "thr_1"],
    ]);
    expect(ctx.spawnCalls).toHaveLength(1);
    expect(ctx.spawnCalls[0]).toMatchObject({ title: "TFT-1 · Build" });

    const after = await ctx.core.reconcile();
    expect(after).toMatchObject({ transitions: 0, runs: [] });
    expect(ctx.spawnCalls).toHaveLength(1);
    expect(ctx.attachCalls).toEqual([{ taskId: result.task.id, threadId: "thr_1" }]);
  });

  it("stores the chosen task type and presents it on the board", async () => {
    const ctx = await setup();
    await ctx.core.reconcile();

    const created = await ctx.core.quickAdd({
      projectId: "tp_1",
      prompt: "Fix the crash",
      status: "todo",
      taskType: "bug",
      triggerIds: [],
    });
    expect(created.task).toMatchObject({ key: "TFT-1", status: "todo", taskType: "bug" });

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
    const board = await ctx.core.getBoard({ projectId: "tp_1" });
    expect(board.tasks.find((task) => task.id === created.task.id)).toMatchObject({
      taskType: "bug",
    });
    expect(board.tasks.find((task) => task.id === "t_direct")).toMatchObject({
      taskType: "task",
    });
  });

  it("only starts quick-add triggers matching the task type", async () => {
    const ctx = await setup({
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

    await expect(
      ctx.core.quickAdd({
        projectId: "tp_1",
        prompt: "Crash",
        status: "todo",
        taskType: "bug",
        triggerIds: ["task-plan"],
      }),
    ).rejects.toThrow("no longer configured");
    expect(ctx.createInputs).toHaveLength(0);

    const created = await ctx.core.quickAdd({
      projectId: "tp_1",
      prompt: "Crash",
      status: "todo",
      taskType: "bug",
      triggerIds: ["bug-fix"],
    });
    expect(created.task.taskType).toBe("bug");
    expect(created.runs.map((run) => run.triggerId)).toEqual(["bug-fix"]);
    expect(ctx.spawnCalls).toHaveLength(1);
  });

  it("counts quick-add as the task's first entry into its initial status", async () => {
    const ctx = await setup({
      config: makeConfig({
        enabledStatuses: ["backlog", "todo"],
        triggers: {
          todo: [makeTrigger({ id: "once", name: "Once", firstEntryOnly: true })],
        },
      }),
    });
    await ctx.core.reconcile();

    const created = await ctx.core.quickAdd({
      projectId: "tp_1",
      prompt: "Do work",
      status: "todo",
      triggerIds: ["once"],
    });
    expect(created.runs.map((run) => run.triggerId)).toEqual(["once"]);

    await ctx.core.moveTask({ taskId: created.task.id, status: "backlog" });
    const back = await ctx.core.moveTask({ taskId: created.task.id, status: "todo" });
    expect(back.runs).toEqual([]);
    expect(ctx.spawnCalls).toHaveLength(1);
  });

  it("rejects disabled statuses, unknown triggers, and unlinked trigger projects", async () => {
    const unlinked = makeProject({ id: "tp_2", name: "Unlinked", prefix: "UNL", linkedBbProjectId: null });
    const ctx = await setup({
      config: makeConfig({
        enabledStatuses: ["backlog", "todo"],
        triggers: {
          todo: [makeTrigger({ id: "s1" })],
          canceled: [makeTrigger({ id: "s_canceled" })],
        },
      }),
      projects: [makeProject(), unlinked],
    });

    await expect(
      ctx.core.quickAdd({
        projectId: "tp_1",
        prompt: "Do work",
        status: "canceled",
        triggerIds: [],
      }),
    ).rejects.toThrow("not enabled");

    await expect(
      ctx.core.quickAdd({
        projectId: "tp_1",
        prompt: "Do work",
        status: "todo",
        triggerIds: ["missing"],
      }),
    ).rejects.toThrow("no longer configured");

    await expect(
      ctx.core.quickAdd({
        projectId: "tp_2",
        prompt: "Do work",
        status: "todo",
        triggerIds: ["s1"],
      }),
    ).rejects.toThrow("Link this Tasks project to a BB project");

    expect(ctx.createInputs).toHaveLength(0);
  });

  it("still creates a task for an unlinked project with no triggers selected", async () => {
    const unlinked = makeProject({ id: "tp_2", name: "Unlinked", prefix: "UNL", linkedBbProjectId: null });
    const ctx = await setup({ projects: [unlinked] });
    const result = await ctx.core.quickAdd({
      projectId: "tp_2",
      prompt: "Write docs",
      status: "backlog",
      triggerIds: [],
    });
    expect(result.task).toMatchObject({ key: "UNL-1", status: "backlog" });
    expect(result.runs).toEqual([]);
    expect(ctx.spawnCalls).toHaveLength(0);
  });

  it("records spawn failures per trigger and treats attach failures as non-fatal", async () => {
    const ctx = await setup({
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
    const result = await ctx.core.quickAdd({
      projectId: "tp_1",
      prompt: "Do work",
      status: "todo",
      triggerIds: ["s1", "s2"],
    });
    expect(result.runs.map((run) => [run.triggerName, run.state, run.threadId, run.error])).toEqual([
      ["Good", "started", "thr_1", null],
      ["Broken", "failed", null, "provider unavailable"],
    ]);
    expect(ctx.attachCalls).toEqual([{ taskId: result.task.id, threadId: "thr_1" }]);

    const ctx2 = await setup({
      config: makeConfig({
        triggers: {
          todo: [makeTrigger({ id: "s1", name: "Good", prompt: { text: "Good", mentions: [] } })],
        },
      }),
    });
    ctx2.control.failAttach = true;
    const attached = await ctx2.core.quickAdd({
      projectId: "tp_1",
      prompt: "Do work",
      status: "todo",
      triggerIds: ["s1"],
    });
    expect(attached.runs).toMatchObject([{ state: "started", threadId: "thr_1", error: null }]);
    expect(
      ctx2.host.harness.inspection.logEntries.some(
        (entry) => entry.level === "warn" && entry.message.includes("could not attach"),
      ),
    ).toBe(true);
  });

  it("serializes with reconcile so concurrent work does not double-spawn", async () => {
    const ctx = await setup({
      config: makeConfig({
        triggers: {
          todo: [makeTrigger({ id: "s1", name: "Plan", prompt: { text: "Plan", mentions: [] } })],
        },
      }),
    });
    await ctx.core.reconcile();
    const [result, reconciled] = await Promise.all([
      ctx.core.quickAdd({
        projectId: "tp_1",
        prompt: "Do work",
        status: "todo",
        triggerIds: ["s1"],
      }),
      ctx.core.reconcile(),
    ]);
    expect(result.runs).toHaveLength(1);
    expect(reconciled.runs).toEqual([]);
    expect(ctx.spawnCalls).toHaveLength(1);
  });
});

describe("moveTask", () => {
  it("moves via Tasks, starts enabled triggers once, and skips disabled or unlinked targets", async () => {
    const unlinked = makeProject({ id: "tp_2", name: "Unlinked", prefix: "UNL", linkedBbProjectId: null });
    const ctx = await setup({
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

    const moved = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
    expect(ctx.updateInputs).toEqual([
      { taskId: "t1", status: "in_progress", authorName: "Thin Factory" },
    ]);
    expect(moved.task).toMatchObject({ id: "t1", status: "in_progress" });
    expect(moved.runs.map((run) => [run.triggerId, run.state])).toEqual([["s_ip", "started"]]);
    expect(ctx.spawnCalls).toHaveLength(1);

    const same = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
    expect(same.runs).toEqual([]);
    expect(ctx.updateInputs).toHaveLength(1);
    expect(ctx.spawnCalls).toHaveLength(1);

    const disabled = await ctx.core.moveTask({ taskId: "t1", status: "canceled" });
    expect(disabled.task.status).toBe("canceled");
    expect(disabled.runs).toEqual([]);
    expect(ctx.updateInputs).toHaveLength(2);
    expect(ctx.spawnCalls).toHaveLength(1);

    const unlinkedMove = await ctx.core.moveTask({ taskId: "t2", status: "in_progress" });
    expect(unlinkedMove.task.status).toBe("in_progress");
    expect(unlinkedMove.runs).toEqual([]);
    expect(ctx.spawnCalls).toHaveLength(1);
  });

  it("filters moved task triggers by the task's stored type", async () => {
    const ctx = await setup({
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

    const created = await ctx.core.quickAdd({
      projectId: "tp_1",
      prompt: "Crash",
      status: "backlog",
      taskType: "bug",
      triggerIds: [],
    });
    const moved = await ctx.core.moveTask({ taskId: created.task.id, status: "todo" });
    expect(moved.task).toMatchObject({ id: created.task.id, taskType: "bug", status: "todo" });
    expect(moved.runs.map((run) => run.triggerId)).toEqual(["bug-fix"]);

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
    const movedDirect = await ctx.core.moveTask({ taskId: "t_direct", status: "todo" });
    expect(movedDirect.task.taskType).toBe("task");
    expect(movedDirect.runs.map((run) => run.triggerId)).toEqual(["task-plan"]);
  });

  it("rejects an unknown task", async () => {
    const ctx = await setup();
    await expect(ctx.core.moveTask({ taskId: "missing", status: "done" })).rejects.toThrow(
      "Task not found",
    );
  });

  it("respects first-entry-only triggers when moving tasks", async () => {
    const ctx = await setup({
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

    const first = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
    expect(first.runs.map((run) => run.triggerId)).toEqual(["once", "always"]);

    await ctx.core.moveTask({ taskId: "t1", status: "todo" });
    const second = await ctx.core.moveTask({ taskId: "t1", status: "in_progress" });
    expect(second.runs.map((run) => run.triggerId)).toEqual(["always"]);
    expect(ctx.spawnCalls).toHaveLength(3);
  });
});

describe("config", () => {
  it("starts with all statuses enabled and persists validated config", async () => {
    const ctx = await setup();
    const initial = await ctx.core.getConfig();
    expect(initial.enabledStatuses).toEqual([...TASK_STATUSES]);
    expect(initial.triggers.todo).toEqual([]);
    expect(initial.defaults).toMatchObject({ providerId: "", model: "", permissionMode: "auto" });

    const config = makeConfig({
      enabledStatuses: ["todo", "done"],
      triggers: { todo: [makeTrigger({ id: "s1" })] },
    });
    await ctx.core.saveConfig(config);
    const reloaded = createCore(ctx.host.bb);
    expect(await reloaded.getConfig()).toEqual(config);
    expect(
      ctx.host.harness.inspection.realtimeSignals.some(
        (signal) => signal.channel === "config-changed",
      ),
    ).toBe(true);
  });

  it("defaults first-entry-only to true for stored configs from before the attribute", async () => {
    const ctx = await setup();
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

    const loaded = await ctx.core.getConfig();
    expect(loaded.triggers.todo[0]).toMatchObject({ id: "s1", firstEntryOnly: true });
  });

  it("defaults trigger task type to task for stored configs from before the attribute", async () => {
    const ctx = await setup();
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

    const loaded = await ctx.core.getConfig();
    expect(loaded.triggers.todo[0]).toMatchObject({ id: "s1", taskType: "task" });
  });

  it("validates enabled statuses, trigger prompts, mentions, and defaults", async () => {
    const ctx = await setup();

    await expect(
      ctx.core.saveConfig(makeConfig({ enabledStatuses: [] })),
    ).rejects.toThrow(/Enable at least one status/);

    await expect(
      ctx.core.saveConfig(
        makeConfig({
          enabledStatuses: ["todo", "todo"],
        }),
      ),
    ).rejects.toThrow(/only be enabled once/);

    await expect(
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
    ).rejects.toThrow(/Trigger prompt cannot be empty/);

    await expect(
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
    ).rejects.toThrow(/must match/);

    await expect(
      ctx.core.saveConfig(
        makeConfig({
          defaults: { providerId: "", model: "" },
          triggers: { backlog: [makeTrigger({ id: "s1" })] },
        }),
      ),
    ).rejects.toThrow(/Choose a default provider and model/);

    await expect(
      ctx.core.saveConfig(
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
      ),
    ).resolves.toMatchObject({ enabledStatuses: ["todo"] });
  });
});

describe("watcher", () => {
  it("runs an initial reconcile and stops cleanly when aborted", async () => {
    const ctx = await setup({
      tasks: [makeTask({ id: "t1", status: "todo" })],
    });
    const controller = new AbortController();
    const done = ctx.core.startWatcher(controller.signal);
    await ctx.core.getBoard({ projectId: null });
    expect(ctx.rpcCalls.filter((call) => call.method === "listAllTasks")).toHaveLength(2);
    expect(ctx.spawnCalls).toHaveLength(0);
    controller.abort();
    await expect(done).resolves.toBeUndefined();
  });
});

describe("getBoard", () => {
  it("selects the matching linked project and includes task runs", async () => {
    const ctx = await setup({
      config: makeConfig({
        triggers: {
          todo: [makeTrigger({ id: "s1", name: "Plan", prompt: { text: "Plan", mentions: [] } })],
        },
      }),
      projects: [
        makeProject({ id: "tp_0", name: "Unlinked", prefix: "UNL", linkedBbProjectId: null }),
        makeProject({ id: "tp_2", name: "Other", prefix: "OTH", linkedBbProjectId: "proj_2" }),
        makeProject({ id: "tp_1", name: "Thin Tracker", prefix: "TFT", linkedBbProjectId: "proj_ctx" }),
      ],
    });
    await ctx.core.reconcile();
    const added = await ctx.core.quickAdd({
      projectId: "tp_1",
      prompt: "Do work",
      status: "todo",
      triggerIds: ["s1"],
    });

    const preferred = await ctx.core.getBoard({
      projectId: null,
      preferredBbProjectId: "proj_ctx",
    });
    expect(preferred.selectedProjectId).toBe("tp_1");
    expect(preferred.projects).toHaveLength(3);
    expect(preferred.tasks).toHaveLength(1);
    expect(preferred.tasks[0]).toMatchObject({
      id: added.task.id,
      key: "TFT-1",
      status: "todo",
      runs: [{ triggerId: "s1", state: "started", threadId: "thr_1" }],
    });

    const fallback = await ctx.core.getBoard({ projectId: null });
    expect(fallback.selectedProjectId).toBe("tp_2");

    const explicit = await ctx.core.getBoard({ projectId: "tp_0" });
    expect(explicit.selectedProjectId).toBe("tp_0");
    expect(explicit.tasks).toEqual([]);

    await expect(ctx.core.getBoard({ projectId: "missing" })).rejects.toThrow(
      "Tasks project not found",
    );
  });

  it("translates an unavailable Tasks plugin into a clear error", async () => {
    const ctx = await setup();
    ctx.control.failListProjects = Object.assign(new Error("Plugin tasks is not running"), {
      code: "plugin_not_running",
    });
    await expect(ctx.core.getBoard({ projectId: null })).rejects.toThrow(
      TASKS_UNAVAILABLE_MESSAGE,
    );
  });
});

describe("listSkills", () => {
  it("uses a linked project, maps scopes, dedupes, and sorts skills", async () => {
    const ctx = await setup();
    const rawSkills = [
      { name: "zeta", description: null, scope: "provider-project" },
      { name: "alpha", description: "A", scope: "bb-user" },
      { name: "alpha", description: "duplicate", scope: "bb-user" },
      { name: "beta", description: "B", scope: "shared-user" },
      { name: "gamma", description: "G", scope: "plugin" },
      { name: "shared", description: null, scope: "shared-project" },
    ];
    let skillCall: unknown;
    ctx.host.harness.sdk.stub("skills.list", async (args) => {
      skillCall = args;
      return { skills: rawSkills };
    });
    const result = await ctx.core.listSkills();
    expect(skillCall).toEqual({ projectId: "proj_1", environmentId: null });
    expect(result.skills).toEqual<SkillOption[]>([
      { name: "alpha", description: "A", origin: "user" },
      { name: "beta", description: "B", origin: "user" },
      { name: "gamma", description: "G", origin: "user" },
      { name: "shared", description: null, origin: "project" },
      { name: "zeta", description: null, origin: "project" },
    ]);
  });

  it("falls back to the personal BB project when Tasks is unavailable or unlinked", async () => {
    const ctx = await setup({ projects: [makeProject({ linkedBbProjectId: null })] });
    let skillCall: unknown;
    ctx.host.harness.sdk.stub("projects.list", async () => [
      { id: "proj_other", kind: "standard" },
      { id: "proj_personal", kind: "personal" },
    ]);
    ctx.host.harness.sdk.stub("skills.list", async (args) => {
      skillCall = args;
      return { skills: [] };
    });
    const result = await ctx.core.listSkills();
    expect(result).toEqual({ skills: [] });
    expect(skillCall).toEqual({ projectId: "proj_personal", environmentId: null });
  });
});
