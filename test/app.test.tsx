// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/react";
import {
  loadPluginApp,
  renderSlot,
  type CapturedPluginApp,
  type RenderedSlot,
  type RenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import type { ExperimentalThreadState } from "@get-bb/plugin-sdk/app";
import { configSchema, rpcContract } from "../contract";
import type { BoardTask, ThinFactoryConfig } from "../shared";
import { makeConfig, makeProject, makeSkill, makeTrigger } from "./fixtures";

type TestRpc = NonNullable<RenderSlotOptions<typeof rpcContract>["rpc"]>;

let app: CapturedPluginApp;
let slots: RenderedSlot[] = [];

beforeAll(async () => {
  app = await loadPluginApp(() => import("../app"));
});

afterEach(() => {
  for (const slot of slots) slot.lifecycle.unmount();
  slots = [];
});

function mountNav(
  rpc: TestRpc,
  contextProjectId: string | null = "proj_ctx",
  options: Partial<Pick<RenderSlotOptions<typeof rpcContract>, "threads">> = {},
) {
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      context: { projectId: contextProjectId },
      experimental_rpcContract: rpcContract,
      rpc,
      ...options,
    },
  );
  slots.push(slot);
  return slot;
}

function makeThreadState(
  status: "active" | "idle" | "error" | "pending" | "starting" | "stopping",
  displayStatus: "active" | "idle" | "error" | "pending" | "starting" | "stopping" = status,
): ExperimentalThreadState {
  return {
    status: "ready",
    thread: {
      id: "thr_test",
      projectId: "proj_ctx",
      providerId: "codex",
      title: "Thread",
      titleFallback: null,
      status,
      runtime: { displayStatus, failure: null },
      archivedAt: null,
      createdAt: 1,
      deletedAt: null,
      environmentId: null,
      lastReadAt: null,
      latestAttentionAt: 0,
      lifecycleOwnerThreadId: null,
      originKind: null,
      originPluginId: null,
      parentNotifications: "auto",
      parentThreadId: null,
      pinnedAt: null,
      sectionId: null,
      sourceThreadId: null,
      updatedAt: 1,
      visibility: "visible",
      workEnvironmentIds: [],
    },
  };
}

function mountSettings(rpc: TestRpc) {
  const slot = renderSlot(
    app.settingsSections[0]!,
    {},
    { experimental_rpcContract: rpcContract, rpc },
  );
  slots.push(slot);
  return slot;
}

describe("Thin Factory page", () => {
  it("quick-adds a task with the checked triggers and sends none for an unlinked project", async () => {
    const config = makeConfig({
      triggers: {
        todo: [
          makeTrigger({ id: "plan", name: "Plan the work" }),
          makeTrigger({
            id: "build",
            name: "Build it",
            prompt: { text: "Build it", mentions: [] },
          }),
        ],
      },
    });
    const projects = [
      makeProject({ id: "tp_ctx", name: "Payments", prefix: "PAY", linkedBbProjectId: "proj_ctx" }),
      makeProject({ id: "tp_other", name: "Other", prefix: "OTH", linkedBbProjectId: null }),
    ];
    const boardCalls: Array<Record<string, unknown>> = [];
    const quickAddCalls: Array<Record<string, unknown>> = [];

    const slot = mountNav({
      config_get: () => ({ config }),
      skills_list: () => ({ skills: [] }),
      board_get: (input) => {
        boardCalls.push(input as Record<string, unknown>);
        return {
          projects,
          selectedProjectId:
            input.projectId ?? (input.preferredBbProjectId === "proj_ctx" ? "tp_ctx" : "tp_ctx"),
          tasks: [],
        };
      },
      quick_add: (input) => {
        quickAddCalls.push(input as Record<string, unknown>);
        return {
          task: {
            id: `task_${quickAddCalls.length}`,
            key: input.projectId === "tp_other" ? "OTH-1" : "PAY-1",
            title: "Fix checkout",
            status: input.status,
            taskType: input.taskType ?? "task",
          },
          runs: [],
        };
      },
      move_task: (input) => ({
        task: {
          id: input.taskId,
          key: "PAY-1",
          title: "Fix checkout",
          status: input.status,
          taskType: "task",
        },
        runs: [],
      }),
      config_set: (input) => ({ config: configSchema.parse(input.config) }),
    });

    const projectSelect = await slot.findByRole("combobox", { name: "Tasks project" });
    await waitFor(() => expect((projectSelect as HTMLSelectElement).value).toBe("tp_ctx"));
    expect(boardCalls[0]).toMatchObject({
      projectId: null,
      preferredBbProjectId: "proj_ctx",
    });

    const statusSelect = slot.getByRole("combobox", { name: "Initial status" });
    expect((statusSelect as HTMLSelectElement).value).toBe("backlog");
    fireEvent.change(statusSelect, { target: { value: "todo" } });

    const planCheckbox = slot.getByRole("checkbox", {
      name: "Plan the work",
    }) as HTMLInputElement;
    const buildCheckbox = slot.getByRole("checkbox", { name: "Build it" }) as HTMLInputElement;
    expect(planCheckbox.checked).toBe(true);
    expect(buildCheckbox.checked).toBe(true);
    fireEvent.click(buildCheckbox);
    expect(buildCheckbox.checked).toBe(false);

    const prompt = slot.getByRole("textbox", { name: "Task prompt" }) as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "Fix checkout\nDetails here" } });
    fireEvent.click(slot.getByRole("button", { name: "Create task" }));

    await waitFor(() => expect(quickAddCalls).toHaveLength(1));
    expect(quickAddCalls[0]).toEqual({
      projectId: "tp_ctx",
      prompt: "Fix checkout\nDetails here",
      status: "todo",
      taskType: "task",
      triggerIds: ["plan"],
    });
    await waitFor(() => expect(prompt.value).toBe(""));
    expect(await slot.findByText(/Created PAY-1/)).toBeTruthy();
    await waitFor(() =>
      expect(boardCalls.some((call) => call.projectId === "tp_ctx")).toBe(true),
    );

    fireEvent.change(projectSelect, { target: { value: "tp_other" } });
    expect(
      await slot.findByText(/Link this Tasks project to a BB project in Tasks/),
    ).toBeTruthy();
    await waitFor(() =>
      expect((projectSelect as HTMLSelectElement).value).toBe("tp_other"),
    );
    expect((slot.getByRole("checkbox", { name: "Plan the work" }) as HTMLInputElement).disabled).toBe(
      true,
    );

    fireEvent.change(prompt, { target: { value: "Write docs" } });
    fireEvent.click(slot.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(quickAddCalls).toHaveLength(2));
    expect(quickAddCalls[1]).toMatchObject({
      projectId: "tp_other",
      prompt: "Write docs",
      status: "todo",
      taskType: "task",
      triggerIds: [],
    });
  });

  it("filters triggers by task type and sends the selected type on quick-add", async () => {
    const config = makeConfig({
      enabledStatuses: ["todo"],
      triggers: {
        todo: [
          makeTrigger({ id: "task-plan", name: "Plan it", taskType: "task" }),
          makeTrigger({
            id: "bug-fix",
            name: "Fix bug",
            taskType: "bug",
            prompt: { text: "Fix bug", mentions: [] },
          }),
        ],
      },
    });
    const quickAddCalls: Array<Record<string, unknown>> = [];
    const slot = mountNav({
      config_get: () => ({ config }),
      skills_list: () => ({ skills: [] }),
      board_get: () => ({
        projects: [makeProject()],
        selectedProjectId: "tp_1",
        tasks: [],
      }),
      quick_add: (input) => {
        quickAddCalls.push(input as Record<string, unknown>);
        return {
          task: {
            id: "t1",
            key: "TFT-1",
            title: "Crash",
            status: input.status,
            taskType: input.taskType ?? "task",
          },
          runs: [],
        };
      },
      move_task: (input) => ({
        task: { id: input.taskId, key: "TFT-1", title: "Crash", status: input.status, taskType: "task" },
        runs: [],
      }),
      config_set: (input) => ({ config: configSchema.parse(input.config) }),
    });

    const taskTypeSelect = (await slot.findByRole("combobox", {
      name: "Task type",
    })) as HTMLSelectElement;
    expect(taskTypeSelect.value).toBe("task");
    const planCheckbox = (await slot.findByRole("checkbox", {
      name: "Plan it",
    })) as HTMLInputElement;
    expect(planCheckbox.checked).toBe(true);
    expect(slot.queryByRole("checkbox", { name: "Fix bug" })).toBeNull();

    fireEvent.change(taskTypeSelect, { target: { value: "bug" } });
    const bugCheckbox = (await slot.findByRole("checkbox", {
      name: "Fix bug",
    })) as HTMLInputElement;
    expect(bugCheckbox.checked).toBe(true);
    expect(slot.queryByRole("checkbox", { name: "Plan it" })).toBeNull();

    fireEvent.change(slot.getByRole("textbox", { name: "Task prompt" }), {
      target: { value: "Crash on checkout" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(quickAddCalls).toHaveLength(1));
    expect(quickAddCalls[0]).toEqual({
      projectId: "tp_1",
      prompt: "Crash on checkout",
      status: "todo",
      taskType: "bug",
      triggerIds: ["bug-fix"],
    });
  });

  it("shows a spinner for running threads, red for failed ones, and green for finished ones", async () => {
    const config = makeConfig({ enabledStatuses: ["todo"] });
    const task: BoardTask = {
      id: "t1",
      projectId: "tp_1",
      key: "TFT-1",
      title: "Status icons",
      status: "todo",
      taskType: "bug",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      runs: [
        {
          id: "run_running",
          taskId: "t1",
          taskKey: "TFT-1",
          taskTitle: "Status icons",
          taskStatus: "todo",
          triggerId: "s1",
          triggerName: "Working",
          threadId: "thr_running",
          state: "started",
          error: null,
          createdAt: 1,
        },
        {
          id: "run_done",
          taskId: "t1",
          taskKey: "TFT-1",
          taskTitle: "Status icons",
          taskStatus: "todo",
          triggerId: "s2",
          triggerName: "Finished",
          threadId: "thr_done",
          state: "started",
          error: null,
          createdAt: 2,
        },
        {
          id: "run_failed_thread",
          taskId: "t1",
          taskKey: "TFT-1",
          taskTitle: "Status icons",
          taskStatus: "todo",
          triggerId: "s3",
          triggerName: "Errored",
          threadId: "thr_failed",
          state: "started",
          error: null,
          createdAt: 3,
        },
        {
          id: "run_failed_spawn",
          taskId: "t1",
          taskKey: "TFT-1",
          taskTitle: "Status icons",
          taskStatus: "todo",
          triggerId: "s4",
          triggerName: "Spawn failed",
          threadId: null,
          state: "failed",
          error: "spawn failed",
          createdAt: 4,
        },
      ],
    };

    const slot = mountNav(
      {
        config_get: () => ({ config }),
        skills_list: () => ({ skills: [] }),
        board_get: () => ({
          projects: [makeProject()],
          selectedProjectId: "tp_1",
          tasks: [task],
        }),
        quick_add: () => ({
          task: { id: "t1", key: "TFT-1", title: "Status icons", status: "todo", taskType: "bug" },
          runs: [],
        }),
        move_task: () => ({
          task: { id: "t1", key: "TFT-1", title: "Status icons", status: "todo", taskType: "bug" },
          runs: [],
        }),
        config_set: (input) => ({ config: configSchema.parse(input.config) }),
      },
      "proj_ctx",
      {
        threads: {
          thr_running: makeThreadState("active"),
          thr_done: makeThreadState("idle"),
          thr_failed: makeThreadState("error"),
        },
      },
    );

    await slot.findByText("Status icons");
    const typeBadge = slot.getByRole("img", { name: "Bug task type" });
    expect(typeBadge.getAttribute("data-task-type")).toBe("bug");
    expect(typeBadge.getAttribute("style")).toContain("rgb(239, 68, 68)");
    const running = slot.getByRole("img", { name: "Running" });
    expect(running.getAttribute("data-run-status")).toBe("running");
    expect(running.className).toContain("animate-spin");

    const done = slot.getByRole("img", { name: "Done" });
    expect(done.getAttribute("data-run-status")).toBe("done");
    expect(done.className).toContain("bg-success");

    const failed = slot.getAllByRole("img", { name: "Failed" });
    expect(failed).toHaveLength(2);
    for (const icon of failed) {
      expect(icon.getAttribute("data-run-status")).toBe("failed");
      expect(icon.className).toContain("bg-destructive");
    }
  });

  it("shows a settings hint when no default model is configured", async () => {
    const config = makeConfig({
      defaults: { providerId: "", model: "" },
      enabledStatuses: ["backlog"],
    });
    const slot = mountNav({
      config_get: () => ({ config }),
      skills_list: () => ({ skills: [] }),
      board_get: () => ({
        projects: [makeProject()],
        selectedProjectId: "tp_1",
        tasks: [],
      }),
      quick_add: () => ({
        task: { id: "t1", key: "TFT-1", title: "x", status: "todo", taskType: "task" },
        runs: [],
      }),
      move_task: () => ({
        task: { id: "t1", key: "TFT-1", title: "x", status: "todo", taskType: "task" },
        runs: [],
      }),
      config_set: (input) => ({ config: configSchema.parse(input.config) }),
    });
    expect(
      await slot.findByText(/Choose a default provider and model in Settings before starting threads/),
    ).toBeTruthy();
    const settingsButtons = slot.getAllByRole("button", { name: /Settings|Open settings/i });
    expect(settingsButtons.length).toBeGreaterThan(0);
    fireEvent.click(settingsButtons[settingsButtons.length - 1]!);
    expect(slot.inspection.navigateCalls).toEqual(
      expect.arrayContaining([expect.objectContaining({ method: "experimental_toSettings" })]),
    );
  });

  it("renders board links, moves tasks, refreshes on realtime, and opens settings", async () => {
    const config = makeConfig({
      enabledStatuses: ["todo", "done"],
    });
    const projects = [makeProject()];
    let boardTasks: BoardTask[] = [
      {
        id: "t1",
        projectId: "tp_1",
        key: "TFT-1",
        title: "Fix checkout",
        status: "todo",
        taskType: "task",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        runs: [],
      },
      {
        id: "t2",
        projectId: "tp_1",
        key: "TFT-2",
        title: "Ship it",
        status: "done",
        taskType: "research",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        runs: [
          {
            id: "run_1",
            taskId: "t2",
            taskKey: "TFT-2",
            taskTitle: "Ship it",
            taskStatus: "done",
            triggerId: "s1",
            triggerName: "Review",
            threadId: "thr_9",
            state: "started",
            error: null,
            createdAt: 1,
          },
        ],
      },
    ];
    let boardCalls = 0;
    const moveCalls: Array<Record<string, unknown>> = [];

    const slot = mountNav({
      config_get: () => ({ config }),
      skills_list: () => ({ skills: [] }),
      board_get: () => {
        boardCalls += 1;
        return { projects, selectedProjectId: "tp_1", tasks: boardTasks };
      },
      quick_add: () => ({
        task: { id: "t3", key: "TFT-3", title: "x", status: "todo", taskType: "task" },
        runs: [],
      }),
      move_task: (input) => {
        moveCalls.push(input as Record<string, unknown>);
        boardTasks = boardTasks.map((task) =>
          task.id === input.taskId ? { ...task, status: input.status } : task,
        );
        return {
          task: {
            id: input.taskId,
            key: "TFT-1",
            title: "Fix checkout",
            status: input.status,
            taskType: "task",
          },
          runs: [],
        };
      },
      config_set: (input) => ({ config: configSchema.parse(input.config) }),
    });

    const link = await slot.findByRole("button", {
      name: "Open thread Review for TFT-2",
    });
    fireEvent.click(link);
    expect(slot.inspection.navigateCalls).toEqual(
      expect.arrayContaining([
        { method: "toThread", threadId: "thr_9", options: { split: true } },
      ]),
    );

    const statusSelect = slot.getByRole("combobox", { name: "Status for TFT-1" });
    fireEvent.change(statusSelect, { target: { value: "done" } });
    await waitFor(() => expect(moveCalls).toHaveLength(1));
    expect(moveCalls[0]).toEqual({ taskId: "t1", status: "done" });
    await waitFor(() => {
      const doneColumn = slot.getByRole("region", { name: "Done tasks" });
      expect(within(doneColumn).getByText("TFT-1")).toBeTruthy();
    });

    const callsBeforeRealtime = boardCalls;
    await slot.behavior.emitRealtime("board-changed", { projectId: "tp_1" });
    await waitFor(() => expect(boardCalls).toBeGreaterThan(callsBeforeRealtime));

    fireEvent.click(slot.getByRole("button", { name: "Settings" }));
    expect(slot.inspection.navigateCalls).toEqual(
      expect.arrayContaining([expect.objectContaining({ method: "experimental_toSettings" })]),
    );
  });
});

describe("Thin Factory settings", () => {
  it("edits defaults, statuses, and triggers with skill mentions, preserving hidden triggers", async () => {
    const initial = makeConfig({
      triggers: {
        done: [
          makeTrigger({
            id: "done-trigger",
            name: "Done check",
            prompt: { text: "Verify it", mentions: [] },
          }),
        ],
      },
    });
    const skills = [
      makeSkill("plan-the-work", "project", "Plan the work"),
      makeSkill("review", "user", null),
    ];
    const savedRef: { value: { config: ThinFactoryConfig } | null } = { value: null };

    const slot = mountSettings({
      config_get: () => ({ config: initial }),
      skills_list: () => ({ skills }),
      config_set: (input) => {
        const config = configSchema.parse(input.config);
        savedRef.value = { config };
        return { config };
      },
      board_get: () => ({ projects: [], selectedProjectId: null, tasks: [] }),
      quick_add: () => ({
        task: { id: "t1", key: "TFT-1", title: "x", status: "todo", taskType: "task" },
        runs: [],
      }),
      move_task: () => ({
        task: { id: "t1", key: "TFT-1", title: "x", status: "todo", taskType: "task" },
        runs: [],
      }),
    });

    const modelInput = await slot.findByLabelText("Model");
    fireEvent.change(modelInput, { target: { value: "gpt-5.5" } });
    fireEvent.click(slot.getByRole("button", { name: "Apply execution selection" }));
    fireEvent.change(slot.getByLabelText("Permission mode"), { target: { value: "full" } });

    const doneCheckbox = slot.getByRole("checkbox", { name: "Done" }) as HTMLInputElement;
    expect(doneCheckbox.checked).toBe(true);
    const doneFirstEntry = slot.getByRole("checkbox", {
      name: "Done trigger 1 only create a thread on first entry",
    }) as HTMLInputElement;
    expect(doneFirstEntry.checked).toBe(true);
    fireEvent.click(doneFirstEntry);
    expect(doneFirstEntry.checked).toBe(false);
    fireEvent.click(doneCheckbox);
    expect(doneCheckbox.checked).toBe(false);

    fireEvent.click(slot.getByRole("button", { name: "Add trigger for To do" }));
    const toDoTaskType = slot.getByLabelText("To do trigger 1 task type") as HTMLSelectElement;
    expect(toDoTaskType.value).toBe("task");
    fireEvent.change(toDoTaskType, { target: { value: "bug" } });
    fireEvent.change(slot.getByLabelText("To do trigger 1 name"), {
      target: { value: "Triage" },
    });
    const toDoFirstEntry = slot.getByRole("checkbox", {
      name: "To do trigger 1 only create a thread on first entry",
    }) as HTMLInputElement;
    expect(toDoFirstEntry.checked).toBe(true);
    fireEvent.click(toDoFirstEntry);
    expect(toDoFirstEntry.checked).toBe(false);
    const prompt = slot.getByLabelText("To do trigger 1 prompt") as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: "Check the issue" } });
    fireEvent.change(slot.getByLabelText("Add skill to To do trigger 1"), {
      target: { value: "project:plan-the-work" },
    });
    expect(prompt.value).toContain("/plan-the-work");
    expect(
      slot.getByRole("button", { name: "Remove skill plan-the-work" }),
    ).toBeTruthy();

    fireEvent.change(prompt, { target: { value: `Please ${prompt.value}` } });
    expect(
      slot.getByRole("button", { name: "Remove skill plan-the-work" }),
    ).toBeTruthy();

    fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(savedRef.value).not.toBeNull());
    expect(await slot.findByText("Saved.")).toBeTruthy();

    const config = savedRef.value!.config;
    expect(config.defaults).toMatchObject({
      providerId: "codex",
      model: "gpt-5.5",
      permissionMode: "full",
      serviceTier: "fast",
    });
    expect(config.enabledStatuses).not.toContain("done");
    expect(config.enabledStatuses).toHaveLength(5);
    expect(config.triggers.done).toHaveLength(1);
    expect(config.triggers.done[0]).toMatchObject({
      id: "done-trigger",
      name: "Done check",
      taskType: "task",
      prompt: { text: "Verify it", mentions: [] },
      firstEntryOnly: false,
    });

    const trigger = config.triggers.todo[0]!;
    expect(trigger.name).toBe("Triage");
    expect(trigger.taskType).toBe("bug");
    expect(trigger.firstEntryOnly).toBe(false);
    expect(trigger.prompt.text.startsWith("Please ")).toBe(true);
    expect(trigger.prompt.mentions).toHaveLength(1);
    const mention = trigger.prompt.mentions[0]!;
    expect(mention.resource).toEqual({
      kind: "command",
      source: "skill",
      trigger: "/",
      name: "plan-the-work",
      origin: "project",
      label: "plan-the-work",
      argumentHint: null,
    });
    expect(trigger.prompt.text.slice(mention.start, mention.end)).toBe("/plan-the-work");
  });

  it("blocks saving an empty trigger prompt or enabled triggers without defaults", async () => {
    const config = makeConfig({
      defaults: { providerId: "", model: "" },
      enabledStatuses: ["backlog"],
    });
    let saveCount = 0;
    const slot = mountSettings({
      config_get: () => ({ config }),
      skills_list: () => ({ skills: [] }),
      config_set: (input) => {
        saveCount += 1;
        return { config: configSchema.parse(input.config) };
      },
      board_get: () => ({ projects: [], selectedProjectId: null, tasks: [] }),
      quick_add: () => ({
        task: { id: "t1", key: "TFT-1", title: "x", status: "backlog", taskType: "task" },
        runs: [],
      }),
      move_task: () => ({
        task: { id: "t1", key: "TFT-1", title: "x", status: "backlog", taskType: "task" },
        runs: [],
      }),
    });

    await slot.findByText("Triggers");
    fireEvent.click(slot.getByRole("button", { name: "Add trigger for Backlog" }));
    const firstEntry = slot.getByRole("checkbox", {
      name: "Backlog trigger 1 only create a thread on first entry",
    }) as HTMLInputElement;
    expect(firstEntry.checked).toBe(true);
    fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
    expect(
      await slot.findByText(/Fill in or remove empty trigger prompts before saving/),
    ).toBeTruthy();
    expect(saveCount).toBe(0);

    const prompt = slot.getByLabelText("Backlog trigger 1 prompt");
    fireEvent.change(prompt, { target: { value: "Do the work" } });
    fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
    expect(
      await slot.findByText(/Choose a default provider and model before saving triggers/),
    ).toBeTruthy();
    expect(saveCount).toBe(0);
  });
});
