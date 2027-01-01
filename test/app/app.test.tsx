// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import {
  loadPluginApp,
  renderSlot,
  type CapturedPluginApp,
  type RenderedSlot,
  type RenderSlotOptions,
} from "@get-bb/plugin-sdk/testing/app";
import type { ExperimentalThreadState } from "@get-bb/plugin-sdk/app";
import { configSchema, rpcContract } from "../../server/contract";
import { taskTitleFromPrompt } from "../../shared/prompt";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_LIMIT_LABEL,
  TASK_TYPES,
  type BoardProject,
  type BoardTask,
  type SkillOption,
  type TaskStatus,
  type ThinFactoryConfig,
} from "../../shared/model";
import {
  makeBoardProject,
  makeBoardRun,
  makeBoardTask,
  makeConfig,
  makeModelSelection,
  makeSkill,
  makeTrigger,
} from "../fixtures";

type TestRpc = NonNullable<RenderSlotOptions<typeof rpcContract>["rpc"]>;

let app: CapturedPluginApp;
let slots: RenderedSlot[] = [];

beforeAll(async () => {
  app = await loadPluginApp(() => import("../../app"));
});

afterEach(() => {
  for (const slot of slots) slot.lifecycle.unmount();
  slots = [];
  window.localStorage.clear();
});

function mountNav(
  rpc: TestRpc,
  contextProjectId: string | null = "proj_ctx",
  options: Partial<Pick<RenderSlotOptions<typeof rpcContract>, "threads" | "sdk">> = {},
) {
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      context: { projectId: contextProjectId },
      experimental_rpcContract: rpcContract,
      rpc,
      sdk: { threads: { list: async () => [] } },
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

function makeThreadListItem(id: string, title: string, projectId = "proj_1") {
  return { id, title, titleFallback: null, projectId } as never;
}

function makeRpc(overrides: Partial<TestRpc> = {}): TestRpc {
  return {
    config_get: () => ({ config: makeConfig() }),
    skills_list: () => ({ skills: [] }),
    board_get: () => ({ projects: [makeBoardProject()], selectedProjectId: "proj_1", tasks: [] }),
    quick_add: (input) => ({
      task: {
        id: "t1",
        key: "TFT-1",
        title: "Fix login",
        status: input.status,
        taskType: input.taskType ?? "task",
      },
      runs: [],
    }),
    run_task: (input) => ({
      task: {
        id: input.taskId,
        key: "TFT-1",
        title: "Fix login",
        status: "todo",
        taskType: "task",
      },
      runs: [],
    }),
    retry_run: (input) => ({
      run: makeBoardRun({ id: input.runId, state: "done" }),
    }),
    move_task: (input) => ({
      task: {
        id: input.taskId,
        key: "TFT-1",
        title: "Fix login",
        status: input.status,
        taskType: "task",
      },
      runs: [],
    }),
    edit_task: (input) => ({
      task: {
        id: input.taskId,
        key: "TFT-1",
        title: input.prompt.text,
        status: "todo",
        taskType: "task",
      },
    }),
    set_task_type: (input) => ({
      task: {
        id: input.taskId,
        key: "TFT-1",
        title: "Fix login",
        status: "todo",
        taskType: input.taskType,
      },
    }),
    unarchive_task: (input) => ({
      task: {
        id: input.taskId,
        key: "TFT-1",
        title: "Fix login",
        status: "done",
        taskType: "task",
      },
    }),
    config_set: (input) => ({ config: configSchema.parse(input.config) }),
    ...overrides,
  };
}

function mountBoard(options: {
  config?: ThinFactoryConfig;
  projects?: BoardProject[];
  selectedProjectId?: string | null;
  tasks?: BoardTask[];
  rpc?: Partial<TestRpc>;
  contextProjectId?: string | null;
  threads?: NonNullable<RenderSlotOptions<typeof rpcContract>["threads"]>;
  sdk?: NonNullable<RenderSlotOptions<typeof rpcContract>["sdk"]>;
} = {}): RenderedSlot {
  const config = options.config ?? makeConfig();
  const projects = options.projects ?? [makeBoardProject()];
  const defaultSelectedProjectId = projects[0]?.id ?? null;
  const selectedProjectId =
    options.selectedProjectId === undefined
      ? defaultSelectedProjectId
      : options.selectedProjectId;

  return mountNav(
    makeRpc({
      config_get: () => ({ config }),
      board_get: (input) => ({
        projects,
        selectedProjectId: input.projectId ?? selectedProjectId,
        tasks: options.tasks ?? [],
      }),
      ...options.rpc,
    }),
    options.contextProjectId ?? "proj_ctx",
    {
      ...(options.threads === undefined ? {} : { threads: options.threads }),
      ...(options.sdk === undefined ? {} : { sdk: options.sdk }),
    },
  );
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

function mountSettingsWith(
  config: ThinFactoryConfig,
  options: {
    skills?: SkillOption[];
    onSave?: (config: ThinFactoryConfig) => void;
  } = {},
) {
  return mountSettings(
    makeRpc({
      config_get: () => ({ config }),
      skills_list: () => ({ skills: options.skills ?? [] }),
      config_set: (input) => {
        const saved = configSchema.parse(input.config);
        options.onSave?.(saved);
        return { config: saved };
      },
    }),
  );
}

describe("Thin Factory page", () => {
  describe("project selection", () => {
    const projects = [
      makeBoardProject({
        id: "proj_ctx",
        name: "Payments",
        prefix: "PAY",
        tasksProjectId: "tp_ctx",
      }),
      makeBoardProject({
        id: "proj_other",
        name: "Other",
        prefix: null,
        tasksProjectId: null,
      }),
    ];

    describe("when the context BB project is active", () => {
      let slot: RenderedSlot;
      let projectSelect: HTMLSelectElement;
      let boardCalls: Array<Record<string, unknown>>;

      beforeEach(async () => {
        boardCalls = [];
        slot = mountNav(
          makeRpc({
            board_get: (input) => {
              boardCalls.push(input as Record<string, unknown>);
              return {
                projects,
                selectedProjectId:
                  input.projectId ??
                  (input.preferredBbProjectId === "proj_ctx" ? "proj_ctx" : "proj_ctx"),
                tasks: [],
              };
            },
          }),
        );
        projectSelect = (await slot.findByRole("combobox", {
          name: "BB project",
        })) as HTMLSelectElement;
        await waitFor(() => expect(projectSelect.value).toBe("proj_ctx"));
      });

      it("requests the board with the active BB project preference", () => {
        expect(boardCalls[0]).toMatchObject({
          projectId: null,
          preferredBbProjectId: "proj_ctx",
        });
      });

      it("lists all active BB projects", () => {
        expect(Array.from(projectSelect.options).map((option) => option.value)).toEqual([
          "proj_ctx",
          "proj_other",
        ]);
      });

      it("selects the preferred BB project", () => {
        expect(projectSelect.value).toBe("proj_ctx");
      });
    });
  });

  describe("quick add", () => {
    let config: ThinFactoryConfig;

    beforeEach(() => {
      config = makeConfig({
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
    });

    describe("with the todo triggers configured", () => {
      const projects = [
        makeBoardProject({
          id: "proj_ctx",
          name: "Payments",
          prefix: "PAY",
          tasksProjectId: "tp_ctx",
        }),
        makeBoardProject({
          id: "proj_other",
          name: "Other",
          prefix: null,
          tasksProjectId: null,
        }),
        makeBoardProject({
          id: "proj_conflict",
          name: "Conflicted",
          prefix: null,
          tasksProjectId: null,
          conflictingTasksProjects: ["Darkknight (DAR)", "Default (DEF)"],
        }),
      ];

      let slot: RenderedSlot;
      let projectSelect: HTMLSelectElement;
      let statusSelect: HTMLSelectElement;
      let boardCalls: Array<Record<string, unknown>>;
      let quickAddCalls: Array<Record<string, unknown>>;

      async function mountLinkedProject() {
        boardCalls = [];
        quickAddCalls = [];
        slot = mountNav(
          makeRpc({
            config_get: () => ({ config }),
            board_get: (input) => {
              boardCalls.push(input as Record<string, unknown>);
              return {
                projects,
                selectedProjectId: input.projectId ?? "proj_ctx",
                tasks: [],
              };
            },
            quick_add: (input) => {
              quickAddCalls.push(input as Record<string, unknown>);
              return {
                task: {
                  id: `task_${quickAddCalls.length}`,
                  key: input.projectId === "proj_other" ? "OTH-1" : "PAY-1",
                  title: "Fix checkout",
                  status: input.status,
                  taskType: input.taskType ?? "task",
                },
                runs: [],
              };
            },
          }),
        );
        projectSelect = (await slot.findByRole("combobox", {
          name: "BB project",
        })) as HTMLSelectElement;
        await waitFor(() => expect(projectSelect.value).toBe("proj_ctx"));
        statusSelect = slot.getByRole("combobox", { name: "Initial status" }) as HTMLSelectElement;
      }

      beforeEach(async () => {
        await mountLinkedProject();
      });

      it("initializes the initial status to backlog", () => {
        expect(statusSelect.value).toBe("backlog");
      });

      describe("after selecting todo", () => {
        beforeEach(() => {
          fireEvent.change(statusSelect, { target: { value: "todo" } });
        });

        it("checks the triggers configured for the status", () => {
          const planCheckbox = slot.getByRole("checkbox", {
            name: "Plan the work",
          }) as HTMLInputElement;
          const buildCheckbox = slot.getByRole("checkbox", {
            name: "Build it",
          }) as HTMLInputElement;
          expect(planCheckbox.checked).toBe(true);
          expect(buildCheckbox.checked).toBe(true);
        });

        it("unchecks a trigger when clicked", () => {
          const buildCheckbox = slot.getByRole("checkbox", {
            name: "Build it",
          }) as HTMLInputElement;
          fireEvent.click(buildCheckbox);
          expect(buildCheckbox.checked).toBe(false);
        });

        describe("when submitting a task", () => {
          let prompt: HTMLTextAreaElement;

          beforeEach(async () => {
            const buildCheckbox = slot.getByRole("checkbox", {
              name: "Build it",
            }) as HTMLInputElement;
            fireEvent.click(buildCheckbox);
            prompt = slot.getByRole("textbox", { name: "Task prompt" }) as HTMLTextAreaElement;
            fireEvent.change(prompt, { target: { value: "Fix checkout\nDetails here" } });
            fireEvent.click(slot.getByRole("button", { name: "Create task" }));
            await waitFor(() => expect(quickAddCalls).toHaveLength(1));
          });

          it("sends the prompt, selected status, and checked triggers", () => {
            expect(quickAddCalls[0]).toEqual({
              projectId: "proj_ctx",
              prompt: { text: "Fix checkout\nDetails here", mentions: [] },
              status: "todo",
              taskType: "task",
              triggerIds: ["plan"],
              attachments: [],
            });
          });

          it("clears the prompt after creating the task", async () => {
            await waitFor(() => expect(prompt.value).toBe(""));
          });

          it("announces the created task", async () => {
            expect(await slot.findByText(/Created PAY-1/)).toBeTruthy();
          });

          it("refreshes the board for the selected project", async () => {
            await waitFor(() =>
              expect(boardCalls.some((call) => call.projectId === "proj_ctx")).toBe(true),
            );
          });
        });
      });

      describe("after switching to a BB project without a linked Tasks project", () => {
        beforeEach(async () => {
          fireEvent.change(statusSelect, { target: { value: "todo" } });
          fireEvent.change(projectSelect, { target: { value: "proj_other" } });
          await waitFor(() => expect(projectSelect.value).toBe("proj_other"));
          fireEvent.change(slot.getByRole("textbox", { name: "Task prompt" }), {
            target: { value: "Fix checkout" },
          });
        });

        it("enables triggers for the unlinked project", () => {
          const planCheckbox = slot.getByRole("checkbox", {
            name: "Plan the work",
          }) as HTMLInputElement;
          expect(planCheckbox.disabled).toBe(false);
        });

        it("enables task creation for the unlinked project", () => {
          const createButton = slot.getByRole("button", {
            name: "Create task",
          }) as HTMLButtonElement;
          expect(createButton.disabled).toBe(false);
        });

        describe("when submitting a task", () => {
          beforeEach(async () => {
            fireEvent.click(slot.getByRole("button", { name: "Create task" }));
            await waitFor(() => expect(quickAddCalls).toHaveLength(1));
          });

          it("quick-adds to the unlinked BB project with its selected triggers", () => {
            expect(quickAddCalls[0]).toEqual({
              projectId: "proj_other",
              prompt: { text: "Fix checkout", mentions: [] },
              status: "todo",
              taskType: "task",
              triggerIds: ["plan", "build"],
              attachments: [],
            });
          });
        });
      });

      describe("after switching to a BB project with multiple linked Tasks projects", () => {
        beforeEach(async () => {
          fireEvent.change(statusSelect, { target: { value: "todo" } });
          fireEvent.change(projectSelect, { target: { value: "proj_conflict" } });
          await slot.findByText(/multiple linked Tasks projects/);
          await waitFor(() => expect(projectSelect.value).toBe("proj_conflict"));
          fireEvent.change(slot.getByRole("textbox", { name: "Task prompt" }), {
            target: { value: "Fix checkout" },
          });
        });

        it("names the conflicting trackers", () => {
          expect(
            slot.getByText(/Darkknight \(DAR\), Default \(DEF\)\. Unlink all but one/),
          ).toBeTruthy();
        });

        it("disables triggers for the ambiguous project", () => {
          const planCheckbox = slot.getByRole("checkbox", {
            name: "Plan the work",
          }) as HTMLInputElement;
          expect(planCheckbox.disabled).toBe(true);
        });

        it("disables task creation for the ambiguous project", () => {
          const createButton = slot.getByRole("button", {
            name: "Create task",
          }) as HTMLButtonElement;
          expect(createButton.disabled).toBe(true);
        });
      });
    });
  });

  describe("quick add model override", () => {
    let slot: RenderedSlot;
    let quickAddCalls: Array<Record<string, unknown>>;

    async function mountQuickAdd(config: ThinFactoryConfig) {
      quickAddCalls = [];
      slot = mountBoard({
        config,
        rpc: {
          quick_add: (input) => {
            quickAddCalls.push(input as Record<string, unknown>);
            return {
              task: {
                id: "t1",
                key: "TFT-1",
                title: "Fix checkout",
                status: input.status,
                taskType: input.taskType ?? "task",
              },
              runs: [],
            };
          },
        },
      });
      await waitFor(() =>
        expect(
          (slot.getByRole("combobox", { name: "Initial status" }) as HTMLSelectElement)
            .disabled,
        ).toBe(false),
      );
      return slot;
    }

    function fillModel(
      group: HTMLElement,
      overrides: {
        providerId?: string;
        model?: string;
        reasoningLevel?: string;
        serviceTier?: string;
      },
    ) {
      if (overrides.providerId !== undefined) {
        fireEvent.change(within(group).getByLabelText("Provider ID"), {
          target: { value: overrides.providerId },
        });
      }
      if (overrides.model !== undefined) {
        fireEvent.change(within(group).getByLabelText("Model"), {
          target: { value: overrides.model },
        });
      }
      if (overrides.reasoningLevel !== undefined) {
        fireEvent.change(within(group).getByLabelText("Reasoning level"), {
          target: { value: overrides.reasoningLevel },
        });
      }
      if (overrides.serviceTier !== undefined) {
        fireEvent.change(within(group).getByLabelText("Service tier"), {
          target: { value: overrides.serviceTier },
        });
      }
      fireEvent.click(
        within(group).getByRole("button", { name: "Apply execution selection" }),
      );
    }

    describe("with thread defaults", () => {
      beforeEach(async () => {
        await mountQuickAdd(
          makeConfig({
            enabledStatuses: ["todo"],
            triggers: {
              todo: [
                makeTrigger({
                  id: "plan",
                  name: "Plan it",
                  prompt: { text: "Plan it", mentions: [] },
                }),
              ],
            },
          }),
        );
      });

      it("defaults the model picker to the thread defaults", async () => {
        const group = slot.getByRole("group", { name: "Model for new task" });
        await waitFor(() =>
          expect(
            (within(group).getByLabelText("Model") as HTMLInputElement).value,
          ).toBe("gpt-5"),
        );
        expect(
          (within(group).getByLabelText("Provider ID") as HTMLInputElement).value,
        ).toBe("codex");
      });

      describe("when changing the model and creating a task", () => {
        beforeEach(async () => {
          fireEvent.change(slot.getByRole("combobox", { name: "Initial status" }), {
            target: { value: "todo" },
          });
          const group = slot.getByRole("group", { name: "Model for new task" });
          fillModel(group, {
            providerId: "opencode",
            model: "gpt-5-mini",
            reasoningLevel: "low",
            serviceTier: "default",
          });
          fireEvent.change(slot.getByRole("textbox", { name: "Task prompt" }), {
            target: { value: "Fix checkout" },
          });
          fireEvent.click(slot.getByRole("button", { name: "Create task" }));
          await waitFor(() => expect(quickAddCalls).toHaveLength(1));
        });

        it("submits the selected model override", () => {
          expect(quickAddCalls[0]).toMatchObject({
            model: {
              providerId: "opencode",
              model: "gpt-5-mini",
              reasoningLevel: "low",
              serviceTier: "default",
            },
          });
        });

        it("starts the selected trigger", () => {
          expect(quickAddCalls[0]?.triggerIds).toEqual(["plan"]);
        });

        it("does not require a Use default action", () => {
          const group = slot.getByRole("group", { name: "Model for new task" });
          expect(
            within(group).queryByRole("button", { name: "Use default model" }),
          ).toBeNull();
        });
      });
    });

    describe("without global thread defaults", () => {
      beforeEach(async () => {
        await mountQuickAdd(
          makeConfig({
            enabledStatuses: ["todo"],
            defaults: { providerId: "", model: "" },
            triggers: {
              todo: [
                makeTrigger({
                  id: "plan",
                  name: "Plan it",
                  model: makeModelSelection(),
                  prompt: { text: "Plan it", mentions: [] },
                }),
              ],
            },
          }),
        );
      });

      it("starts a trigger after choosing a model override", async () => {
        fireEvent.change(slot.getByRole("combobox", { name: "Initial status" }), {
          target: { value: "todo" },
        });
        const group = slot.getByRole("group", { name: "Model for new task" });
        fillModel(group, {
          providerId: "opencode",
          model: "different-model",
        });
        fireEvent.change(slot.getByRole("textbox", { name: "Task prompt" }), {
          target: { value: "Fix checkout" },
        });
        fireEvent.click(slot.getByRole("button", { name: "Create task" }));
        await waitFor(() => expect(quickAddCalls).toHaveLength(1));

        expect(quickAddCalls[0]).toMatchObject({
          model: { providerId: "opencode", model: "different-model" },
          triggerIds: ["plan"],
        });
      });
    });
  });

  describe("quick add mentions", () => {
    let slot: RenderedSlot;
    let prompt: HTMLTextAreaElement;
    let quickAddCalls: Array<Record<string, unknown>>;
    let mountQuickAddBoard: () => RenderedSlot;

    beforeEach(async () => {
      quickAddCalls = [];
      mountQuickAddBoard = () => mountBoard({
        rpc: {
          skills_list: () => ({
            skills: [makeSkill("plan-the-work", "project", "Plan the work")],
          }),
          quick_add: (input) => {
            quickAddCalls.push(input as Record<string, unknown>);
            return {
              task: {
                id: "task_1",
                key: "TFT-1",
                title: "Fix checkout",
                status: input.status,
                taskType: input.taskType ?? "task",
              },
              runs: [],
            };
          },
        },
        sdk: {
          threads: {
            list: async () => [
              makeThreadListItem("thr_review", "Review thread"),
              makeThreadListItem("thr_other", "Other thread"),
            ],
          },
        },
      });
      slot = mountQuickAddBoard();
      prompt = (await slot.findByLabelText("Task prompt")) as HTMLTextAreaElement;
    });

    it("filters skill suggestions from the task prompt", async () => {
      fireEvent.change(prompt, { target: { value: "Check /plan" } });

      expect(await slot.findByRole("option", { name: /\/plan-the-work/ })).toBeTruthy();
    });

    it("filters thread suggestions by title", async () => {
      fireEvent.change(prompt, { target: { value: "Check @rev" } });

      expect(await slot.findByRole("option", { name: /@Review thread/ })).toBeTruthy();
      expect(slot.queryByRole("option", { name: /@Other thread/ })).toBeNull();
    });

    it("allows Enter to insert a newline without creating a task", () => {
      fireEvent.change(prompt, { target: { value: "First line" } });

      const notPrevented = fireEvent.keyDown(prompt, { key: "Enter" });

      expect(notPrevented).toBe(true);
      expect(quickAddCalls).toHaveLength(0);
    });

    describe("when a skill is selected", () => {
      beforeEach(async () => {
        fireEvent.change(prompt, { target: { value: "Check /plan" } });
        const option = await slot.findByRole("option", { name: /\/plan-the-work/ });
        fireEvent.pointerDown(option);
        await slot.findByRole("button", { name: "Remove skill plan-the-work" });
      });

      it("inserts the skill token", () => {
        expect(prompt.value).toBe("Check /plan-the-work ");
      });

      it("submits the skill resource metadata", async () => {
        fireEvent.click(slot.getByRole("button", { name: "Create task" }));
        await waitFor(() => expect(quickAddCalls).toHaveLength(1));

        expect(quickAddCalls[0]).toMatchObject({
          prompt: {
            text: "Check /plan-the-work ",
            mentions: [
              {
                start: 6,
                end: 6 + "/plan-the-work".length,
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
        });
      });
    });

    describe("when a thread is selected", () => {
      beforeEach(async () => {
        fireEvent.change(prompt, { target: { value: "Check @rev" } });
        const option = await slot.findByRole("option", { name: /@Review thread/ });
        fireEvent.pointerDown(option);
        await slot.findByRole("button", { name: "Remove thread Review thread" });
      });

      it("inserts the serialized thread token", () => {
        expect(prompt.value).toBe("Check @thread:thr_review ");
      });

      it("displays the thread name on its mention chip", () => {
        const removeButton = slot.getByRole("button", { name: "Remove thread Review thread" });

        expect(removeButton.parentElement?.textContent).toBe("@Review thread×");
      });

      it("displays the thread name inline without changing the raw value", () => {
        const inline = slot.getByText("@Review thread", {
          selector: "[data-inline-thread-mention]",
        });

        expect(inline.getAttribute("data-inline-thread-mention")).toBe("thr_review");
        expect(inline.previousSibling?.textContent).toBe("@thread:thr_review");
        expect(prompt.value).toBe("Check @thread:thr_review ");
        expect(prompt.style.color).toBe("transparent");
        expect(prompt.style.backgroundColor).toBe("transparent");
      });

      it("synchronizes the inline display scroll position", () => {
        const overlay = slot
          .getByText("@Review thread", { selector: "[data-inline-thread-mention]" })
          .closest("[data-mention-overlay]") as HTMLDivElement;
        prompt.scrollTop = 24;
        prompt.scrollLeft = 4;

        fireEvent.scroll(prompt);

        expect(overlay.scrollTop).toBe(24);
        expect(overlay.scrollLeft).toBe(4);
      });

      it("submits the thread resource metadata", async () => {
        fireEvent.click(slot.getByRole("button", { name: "Create task" }));
        await waitFor(() => expect(quickAddCalls).toHaveLength(1));

        expect(quickAddCalls[0]).toMatchObject({
          prompt: {
            text: "Check @thread:thr_review ",
            mentions: [
              {
                start: 6,
                end: 6 + "@thread:thr_review".length,
                resource: {
                  kind: "thread",
                  threadId: "thr_review",
                  projectId: "proj_1",
                  label: "Review thread",
                },
              },
            ],
          },
        });
      });

      it("removes the thread mention with its chip", () => {
        fireEvent.click(slot.getByRole("button", { name: "Remove thread Review thread" }));

        expect(slot.queryByRole("button", { name: "Remove thread Review thread" })).toBeNull();
        expect(prompt.value).toBe("Check  ");
      });

      describe("when returning to the page", () => {
        beforeEach(async () => {
          slot.lifecycle.unmount();
          slots = slots.filter((entry) => entry !== slot);
          slot = mountQuickAddBoard();
          prompt = (await slot.findByLabelText("Task prompt")) as HTMLTextAreaElement;
        });

        it("restores the prompt text", () => {
          expect(prompt.value).toBe("Check @thread:thr_review ");
        });

        it("restores the thread mention chip", () => {
          expect(slot.getByRole("button", { name: "Remove thread Review thread" })).toBeTruthy();
        });

        it("restores the inline thread name", () => {
          expect(
            slot.getByText("@Review thread", { selector: "[data-inline-thread-mention]" }),
          ).toBeTruthy();
        });

        it("submits the restored thread metadata", async () => {
          fireEvent.click(slot.getByRole("button", { name: "Create task" }));
          await waitFor(() => expect(quickAddCalls).toHaveLength(1));

          expect(quickAddCalls[0]).toMatchObject({
            prompt: {
              text: "Check @thread:thr_review ",
              mentions: [
                {
                  resource: {
                    kind: "thread",
                    threadId: "thr_review",
                    projectId: "proj_1",
                    label: "Review thread",
                  },
                },
              ],
            },
          });
        });
      });
    });

    it("uses Enter to select a thread instead of submitting the task", async () => {
      fireEvent.change(prompt, { target: { value: "Check @rev" } });
      await slot.findByRole("listbox", { name: "Thread suggestions" });

      fireEvent.keyDown(prompt, { key: "Enter" });

      expect(prompt.value).toBe("Check @thread:thr_review ");
      expect(quickAddCalls).toHaveLength(0);
    });
  });

  describe("quick add attachments", () => {
    let slot: RenderedSlot;
    let prompt: HTMLTextAreaElement;
    let fileInput: HTMLInputElement;
    let quickAddCalls: Array<Record<string, unknown>>;
    let uploadCalls: Array<{ projectId: string; fileName: string }>;
    let failUpload: Error | null;
    let attachmentErrors: Array<{ name: string; error: string }>;

    function makeFile(name = "spec.txt", content = "hello", type = "text/plain") {
      return new File([content], name, { type });
    }

    function chooseFile(file: File) {
      fireEvent.change(fileInput, { target: { files: [file] } });
    }

    function submitTask(value = "Fix checkout") {
      fireEvent.change(prompt, { target: { value } });
      fireEvent.click(slot.getByRole("button", { name: "Create task" }));
    }

    async function mountAttachmentBoard() {
      slot = mountBoard({
        rpc: {
          quick_add: (input) => {
            quickAddCalls.push(input as Record<string, unknown>);
            return {
              task: {
                id: "t1",
                key: "TFT-1",
                title: "Fix checkout",
                status: input.status,
                taskType: input.taskType ?? "task",
              },
              runs: [],
              ...(attachmentErrors.length === 0 ? {} : { attachmentErrors }),
            };
          },
        },
        sdk: {
          threads: { list: async () => [] },
          projects: {
            attachments: {
              upload: async (args) => {
                const file = args.clientFile as File;
                uploadCalls.push({ projectId: args.projectId, fileName: file.name });
                if (failUpload !== null) throw failUpload;
                return {
                  type: "localFile" as const,
                  path: `/attachments/${file.name}`,
                  name: file.name,
                  mimeType: file.type || "application/octet-stream",
                  sizeBytes: file.size,
                  sourceProjectId: args.projectId,
                };
              },
            },
          },
        },
      });
      prompt = (await slot.findByLabelText("Task prompt")) as HTMLTextAreaElement;
      fileInput = slot.getByLabelText("Attach files") as HTMLInputElement;
    }

    beforeEach(async () => {
      quickAddCalls = [];
      uploadCalls = [];
      failUpload = null;
      attachmentErrors = [];
      await mountAttachmentBoard();
    });

    describe("attachment picker", () => {
      it("offers Attach files from the attachment menu", () => {
        fireEvent.click(slot.getByRole("button", { name: "Add attachment" }));

        expect(slot.getByRole("menuitem", { name: "Attach files" })).toBeTruthy();
      });

      it("shows a chip for a selected file", () => {
        chooseFile(makeFile());

        expect(slot.getByText("spec.txt")).toBeTruthy();
        expect(slot.getByRole("button", { name: "Remove spec.txt" })).toBeTruthy();
      });

      it("removes a selected file", () => {
        chooseFile(makeFile());

        fireEvent.click(slot.getByRole("button", { name: "Remove spec.txt" }));

        expect(slot.queryByRole("button", { name: "Remove spec.txt" })).toBeNull();
      });

      it("rejects files over the size limit", () => {
        const largeFile = makeFile("large.bin", "", "application/octet-stream");
        Object.defineProperty(largeFile, "size", { value: MAX_ATTACHMENT_BYTES + 1 });

        chooseFile(largeFile);

        expect(
          slot.getByText(`Files must be ${MAX_ATTACHMENT_LIMIT_LABEL} or smaller: large.bin`),
        ).toBeTruthy();
        expect(slot.queryByRole("button", { name: "Remove large.bin" })).toBeNull();
      });
    });

    describe("when submitting a task with a selected file", () => {
      beforeEach(async () => {
        chooseFile(makeFile());
        submitTask();
        await waitFor(() => expect(quickAddCalls).toHaveLength(1));
      });

      it("uploads the file to the selected BB project", () => {
        expect(uploadCalls).toEqual([{ projectId: "proj_1", fileName: "spec.txt" }]);
      });

      it("sends the uploaded attachment metadata", () => {
        expect(quickAddCalls[0]).toMatchObject({
          attachments: [
            {
              path: "/attachments/spec.txt",
              name: "spec.txt",
              mimeType: "text/plain",
              sizeBytes: 5,
            },
          ],
        });
      });

      it("clears the selected file after creating the task", () => {
        expect(slot.queryByRole("button", { name: "Remove spec.txt" })).toBeNull();
      });
    });

    describe("when the file upload fails", () => {
      beforeEach(async () => {
        failUpload = new Error("storage unavailable");
        chooseFile(makeFile());
        submitTask();
        await slot.findByText(/Could not upload "spec.txt": storage unavailable/);
      });

      it("does not quick-add a task", () => {
        expect(quickAddCalls).toHaveLength(0);
      });

      it("keeps the selected file for retry", () => {
        expect(slot.getByRole("button", { name: "Remove spec.txt" })).toBeTruthy();
      });
    });

    describe("when the server reports an attachment failure", () => {
      beforeEach(async () => {
        attachmentErrors = [{ name: "spec.txt", error: "storage unavailable" }];
        chooseFile(makeFile());
        submitTask();
        await waitFor(() => expect(quickAddCalls).toHaveLength(1));
      });

      it("announces the failed attachment", async () => {
        expect(
          await slot.findByText(
            /1 attachment failed: spec\.txt \(storage unavailable\)/,
          ),
        ).toBeTruthy();
      });

      it("clears the selected file after creating the task", () => {
        expect(slot.queryByRole("button", { name: "Remove spec.txt" })).toBeNull();
      });
    });
  });

  describe("task type filtering", () => {
    let slot: RenderedSlot;
    let taskTypeSelect: HTMLSelectElement;
    let quickAddCalls: Array<Record<string, unknown>>;

    beforeEach(async () => {
      quickAddCalls = [];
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
            makeTrigger({
              id: "any-review",
              name: "Any review",
              taskType: "any",
              prompt: { text: "Review any work", mentions: [] },
            }),
          ],
        },
      });
      slot = mountBoard({
        config,
        rpc: {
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
        },
      });
      taskTypeSelect = (await slot.findByRole("combobox", {
        name: "Task type",
      })) as HTMLSelectElement;
      await slot.findByRole("checkbox", { name: "Plan it" });
    });

    it("shows and checks triggers matching the initial task type", () => {
      expect(taskTypeSelect.value).toBe("task");
      const planCheckbox = slot.getByRole("checkbox", {
        name: "Plan it",
      }) as HTMLInputElement;
      const anyCheckbox = slot.getByRole("checkbox", {
        name: "Any review",
      }) as HTMLInputElement;
      expect(planCheckbox.checked).toBe(true);
      expect(anyCheckbox.checked).toBe(true);
      expect(slot.queryByRole("checkbox", { name: "Fix bug" })).toBeNull();
    });

    it("labels Any triggers with the Any task type", () => {
      expect(slot.getByTitle("Any task type")).toBeTruthy();
    });

    it.each(TASK_TYPES)("keeps the Any trigger available for %s tasks", (taskType) => {
      fireEvent.change(taskTypeSelect, { target: { value: taskType } });
      const anyCheckbox = slot.getByRole("checkbox", {
        name: "Any review",
      }) as HTMLInputElement;
      expect(anyCheckbox.checked).toBe(true);
    });

    it("offers investigation as a task type", () => {
      const option = within(taskTypeSelect).getByRole("option", {
        name: "Investigation",
      }) as HTMLOptionElement;
      expect(option.value).toBe("investigation");
    });

    it("offers Documentation as the first task type", () => {
      const firstOption = within(taskTypeSelect).getAllByRole("option")[0] as HTMLOptionElement;
      expect(firstOption.value).toBe("documentation");
      expect(firstOption.textContent).toBe("Documentation");
    });

    describe("when submitting a Documentation task", () => {
      beforeEach(async () => {
        fireEvent.change(taskTypeSelect, { target: { value: "documentation" } });
        fireEvent.change(slot.getByRole("textbox", { name: "Task prompt" }), {
          target: { value: "Document the plugin" },
        });
        fireEvent.click(slot.getByRole("button", { name: "Create task" }));
        await waitFor(() => expect(quickAddCalls).toHaveLength(1));
      });

      it("sends Documentation with only the Any trigger", () => {
        expect(quickAddCalls[0]).toEqual({
          projectId: "proj_1",
          prompt: { text: "Document the plugin", mentions: [] },
          status: "todo",
          taskType: "documentation",
          triggerIds: ["any-review"],
          attachments: [],
        });
      });
    });

    describe("after selecting the bug task type", () => {
      beforeEach(async () => {
        fireEvent.change(taskTypeSelect, { target: { value: "bug" } });
        await slot.findByRole("checkbox", { name: "Fix bug" });
      });

      it("shows the triggers for the selected task type checked", () => {
        const bugCheckbox = slot.getByRole("checkbox", {
          name: "Fix bug",
        }) as HTMLInputElement;
        const anyCheckbox = slot.getByRole("checkbox", {
          name: "Any review",
        }) as HTMLInputElement;
        expect(bugCheckbox.checked).toBe(true);
        expect(anyCheckbox.checked).toBe(true);
      });

      it("hides triggers for other task types", () => {
        expect(slot.queryByRole("checkbox", { name: "Plan it" })).toBeNull();
      });

      describe("when submitting a task", () => {
        beforeEach(async () => {
          fireEvent.change(slot.getByRole("textbox", { name: "Task prompt" }), {
            target: { value: "Crash on checkout" },
          });
          fireEvent.click(slot.getByRole("button", { name: "Create task" }));
          await waitFor(() => expect(quickAddCalls).toHaveLength(1));
        });

        it("sends the selected task type with matching exact and Any triggers", () => {
          expect(quickAddCalls[0]).toEqual({
            projectId: "proj_1",
            prompt: { text: "Crash on checkout", mentions: [] },
            status: "todo",
            taskType: "bug",
            triggerIds: ["bug-fix", "any-review"],
            attachments: [],
          });
        });
      });
    });
  });

  describe("board tasks", () => {
    describe("editing a task's type", () => {
      let slot: RenderedSlot;
      let tasks: BoardTask[];
      let setTypeCalls: Array<Record<string, unknown>>;
      let setTypeError: Error | null;

      beforeEach(async () => {
        setTypeCalls = [];
        setTypeError = null;
        tasks = [
          makeBoardTask({
            id: "t1",
            key: "TFT-1",
            title: "Status icons",
            status: "todo",
            taskType: "bug",
          }),
        ];
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo"] }),
          rpc: {
            board_get: () => ({
              projects: [makeBoardProject()],
              selectedProjectId: "proj_1",
              tasks,
            }),
            set_task_type: (input) => {
              setTypeCalls.push(input as Record<string, unknown>);
              if (setTypeError !== null) throw setTypeError;
              tasks = tasks.map((task) =>
                task.id === input.taskId ? { ...task, taskType: input.taskType } : task,
              );
              const task = tasks.find((entry) => entry.id === input.taskId)!;
              return {
                task: {
                  id: task.id,
                  key: task.key,
                  title: task.title,
                  status: task.status,
                  taskType: task.taskType,
                },
              };
            },
          },
        });
        await slot.findByText("Status icons");
      });

      const typeSelect = () =>
        slot.getByRole("combobox", {
          name: "Task type for TFT-1",
        }) as HTMLSelectElement;

      it("renders the current type with its color and concrete options only", () => {
        const select = typeSelect();
        expect(select.value).toBe("bug");
        expect(select.getAttribute("data-task-type")).toBe("bug");
        expect(select.parentElement?.getAttribute("style")).toContain("rgb(239, 68, 68)");
        expect(
          within(select)
            .getAllByRole("option")
            .map((option) => (option as HTMLOptionElement).value),
        ).toEqual([...TASK_TYPES]);
        expect(within(select).queryByRole("option", { name: "Any task type" })).toBeNull();
      });

      it("does not call the type RPC for the current type", () => {
        fireEvent.change(typeSelect(), { target: { value: "bug" } });
        expect(setTypeCalls).toHaveLength(0);
      });

      describe("when changing the type to documentation", () => {
        beforeEach(async () => {
          fireEvent.change(typeSelect(), { target: { value: "documentation" } });
          await waitFor(() => expect(setTypeCalls).toHaveLength(1));
          await waitFor(() => expect(typeSelect().value).toBe("documentation"));
        });

        it("calls set_task_type with the task and concrete type", () => {
          expect(setTypeCalls[0]).toEqual({ taskId: "t1", taskType: "documentation" });
        });

        it("updates the displayed task type", () => {
          expect(typeSelect().value).toBe("documentation");
          expect(typeSelect().getAttribute("data-task-type")).toBe("documentation");
        });

        it("announces the type change", () => {
          expect(slot.getByText("Changed TFT-1 type to Documentation")).toBeTruthy();
        });
      });

      describe("when the type update fails", () => {
        beforeEach(async () => {
          setTypeError = new Error("Type update failed");
          fireEvent.change(typeSelect(), { target: { value: "documentation" } });
          await slot.findByText("Type update failed");
          await waitFor(() => expect(typeSelect().value).toBe("bug"));
        });

        it("shows the error", () => {
          expect(slot.getByText("Type update failed")).toBeTruthy();
        });

        it("keeps the original type selected", () => {
          expect(typeSelect().value).toBe("bug");
        });
      });
    });

    describe("run status icons", () => {
      let slot: RenderedSlot;

      beforeEach(async () => {
        const task = makeBoardTask({
          id: "t1",
          key: "TFT-1",
          title: "Status icons",
          status: "todo",
          taskType: "bug",
          runs: [
            makeBoardRun({
              id: "run_running",
              triggerId: "s1",
              triggerName: "Working",
              threadId: "thr_running",
              createdAt: 1,
            }),
            makeBoardRun({
              id: "run_done",
              triggerId: "s2",
              triggerName: "Finished",
              threadId: "thr_done",
              createdAt: 2,
            }),
            makeBoardRun({
              id: "run_failed_thread",
              triggerId: "s3",
              triggerName: "Errored",
              threadId: "thr_failed",
              createdAt: 3,
            }),
            makeBoardRun({
              id: "run_failed_spawn",
              triggerId: "s4",
              triggerName: "Spawn failed",
              threadId: null,
              state: "failed",
              error: "spawn failed",
              createdAt: 4,
            }),
          ],
        });
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo"] }),
          tasks: [task],
          threads: {
            thr_running: makeThreadState("active"),
            thr_done: makeThreadState("idle"),
            thr_failed: makeThreadState("error"),
          },
        });
        await slot.findByText("Status icons");
      });

      it("shows a spinner for running threads", () => {
        const running = slot.getByRole("img", { name: "Running" });
        expect(running.getAttribute("data-run-status")).toBe("running");
        expect(running.className).toContain("animate-spin");
      });

      it("shows a success indicator for finished threads", () => {
        const done = slot.getByRole("img", { name: "Done" });
        expect(done.getAttribute("data-run-status")).toBe("done");
        expect(done.className).toContain("bg-success");
      });

      it("shows failure indicators for failed threads and spawn failures", () => {
        const failed = slot.getAllByRole("img", { name: "Failed" });
        expect(failed).toHaveLength(2);
        for (const icon of failed) {
          expect(icon.getAttribute("data-run-status")).toBe("failed");
          expect(icon.className).toContain("bg-destructive");
        }
      });
    });

    describe("pending runs", () => {
      let slot: RenderedSlot;

      beforeEach(async () => {
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo"] }),
          tasks: [
            makeBoardTask({
              runs: [
                makeBoardRun({
                  state: "pending",
                  threadId: null,
                  triggerName: "Waiting",
                }),
              ],
            }),
          ],
        });
        await slot.findByText("Waiting: pending");
      });

      it("shows a pending indicator instead of a launch failure", () => {
        expect(slot.getByRole("img", { name: "Pending" })).toBeTruthy();
        expect(
          slot.queryByRole("button", { name: "Show failure details for Waiting on TFT-1" }),
        ).toBeNull();
      });
    });

    describe("failed run details", () => {
      const longError = `provider unavailable\n${"stack detail ".repeat(40)}`.trim();
      let slot: RenderedSlot;
      let retryCalls: string[];

      beforeEach(async () => {
        retryCalls = [];
        const task = makeBoardTask({
          id: "t1",
          key: "TFT-1",
          title: "Status icons",
          status: "todo",
          runs: [
            makeBoardRun({
              id: "run_failed_spawn",
              taskId: "t1",
              taskKey: "TFT-1",
              taskTitle: "Status icons",
              taskStatus: "todo",
              triggerId: "s4",
              triggerName: "Spawn failed",
              threadId: null,
              state: "failed",
              error: longError,
              createdAt: 1,
            }),
            makeBoardRun({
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
              createdAt: 2,
            }),
          ],
        });
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo"] }),
          tasks: [task],
          threads: {
            thr_failed: makeThreadState("error"),
          },
          rpc: {
            retry_run: (input) => {
              retryCalls.push(input.runId);
              return {
                run: makeBoardRun({
                  id: input.runId,
                  state: "done",
                  threadId: "thr_retried",
                }),
              };
            },
          },
        });
        await slot.findByText("Status icons");
      });

      const openFailureDialog = async (triggerName: string) => {
        fireEvent.click(
          slot.getByRole("button", {
            name: `Show failure details for ${triggerName} on TFT-1`,
          }),
        );
        return slot.findByRole("dialog", {
          name: `Failure details for ${triggerName}`,
        });
      };

      it("renders failed runs as interactive buttons", () => {
        expect(
          slot.getByRole("button", {
            name: "Show failure details for Spawn failed on TFT-1",
          }).getAttribute("aria-haspopup"),
        ).toBe("dialog");
        expect(
          slot.getByRole("button", {
            name: "Show failure details for Errored on TFT-1",
          }),
        ).toBeTruthy();
      });

      it("exposes trigger, task, and error details without hover", async () => {
        const dialog = await openFailureDialog("Spawn failed");
        expect(within(dialog).getByText("Spawn failed")).toBeTruthy();
        expect(within(dialog).getByText("TFT-1")).toBeTruthy();
        expect(dialog.textContent).toContain(longError);
        expect(within(dialog).queryByRole("button", { name: "Open thread" })).toBeNull();
      });

      it("keeps long error messages readable without breaking the card layout", async () => {
        const dialog = await openFailureDialog("Spawn failed");
        const error = within(dialog).getByText(/provider unavailable/);
        expect(error.className).toContain("break-words");
        expect(error.className).toContain("whitespace-pre-wrap");
        expect(error.className).toContain("max-h-60");
        expect(error.className).toContain("overflow-y-auto");
        expect(error.textContent).toBe(longError);
      });

      it("explains a failed thread without a persisted error", async () => {
        const dialog = await openFailureDialog("Errored");
        expect(within(dialog).getByText("The thread ended with an error.")).toBeTruthy();
      });

      it("opens the failed thread from the failure details", async () => {
        const dialog = await openFailureDialog("Errored");
        fireEvent.click(within(dialog).getByRole("button", { name: "Open thread" }));
        expect(slot.inspection.navigateCalls).toEqual(
          expect.arrayContaining([
            { method: "toThread", threadId: "thr_failed", options: { split: true } },
          ]),
        );
        expect(slot.queryByRole("dialog", { name: "Failure details for Errored" })).toBeNull();
      });

      it("retries a failed launch and closes the details on success", async () => {
        const dialog = await openFailureDialog("Spawn failed");
        fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));

        await waitFor(() => expect(retryCalls).toEqual(["run_failed_spawn"]));
        await waitFor(() => {
          expect(slot.queryByRole("dialog", { name: "Failure details for Spawn failed" })).toBeNull();
        });
        expect(slot.getByText("Retried run for TFT-1 · started 1 thread")).toBeTruthy();
      });

      it("does not offer to respawn a thread that failed after launch", async () => {
        const dialog = await openFailureDialog("Errored");
        expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();
      });

      it("closes the failure details dialog", async () => {
        const dialog = await openFailureDialog("Errored");
        fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
        expect(slot.queryByRole("dialog", { name: "Failure details for Errored" })).toBeNull();
      });
    });

    describe("thread links", () => {
      let slot: RenderedSlot;

      beforeEach(async () => {
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo", "done"] }),
          tasks: [
            makeBoardTask({
              id: "t2",
              key: "TFT-2",
              title: "Ship it",
              status: "done",
              taskType: "research",
              runs: [
                makeBoardRun({
                  id: "run_1",
                  taskId: "t2",
                  taskKey: "TFT-2",
                  taskTitle: "Ship it",
                  taskStatus: "done",
                  triggerId: "s1",
                  triggerName: "Review",
                  threadId: "thr_9",
                }),
              ],
            }),
          ],
        });
        await slot.findByRole("button", {
          name: "Open thread Review for TFT-2",
        });
      });

      it("opens the thread in a split view", () => {
        fireEvent.click(
          slot.getByRole("button", {
            name: "Open thread Review for TFT-2",
          }),
        );
        expect(slot.inspection.navigateCalls).toEqual(
          expect.arrayContaining([
            { method: "toThread", threadId: "thr_9", options: { split: true } },
          ]),
        );
      });
    });

    describe("manual runs", () => {
      let slot: RenderedSlot;
      let dialog: HTMLElement;
      let prompt: HTMLTextAreaElement;
      let boardTasks: BoardTask[];
      let runCalls: Array<Record<string, unknown>>;
      let runError: Error | null;
      let spawnFailure: boolean;
      let runGate: Promise<void> | null;

      beforeEach(async () => {
        boardTasks = [
          makeBoardTask({
            id: "task_1",
            key: "TFT-1",
            title: "Fix checkout",
            status: "todo",
            runs: [
              makeBoardRun({ id: "run_execute", triggerName: "Execute", threadId: "thr_execute" }),
              makeBoardRun({ id: "run_qa", triggerName: "QA", threadId: "thr_qa" }),
            ],
          }),
        ];
        runCalls = [];
        runError = null;
        spawnFailure = false;
        runGate = null;
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo"] }),
          rpc: {
            board_get: () => ({
              projects: [makeBoardProject()],
              selectedProjectId: "proj_1",
              tasks: boardTasks,
            }),
            skills_list: () => ({
              skills: [makeSkill("review-code", "project", "Review the code")],
            }),
            run_task: async (input) => {
              runCalls.push(input as Record<string, unknown>);
              if (runError !== null) throw runError;
              if (runGate !== null) await runGate;
              const task = boardTasks.find((entry) => entry.id === input.taskId)!;
              const runNumber = runCalls.length;
              const run = makeBoardRun({
                id: `run_manual_${runNumber}`,
                taskId: task.id,
                taskKey: task.key,
                taskTitle: task.title,
                taskStatus: task.status,
                triggerId: `manual_${runNumber}`,
                triggerName: input.name || "Review it",
                threadId: spawnFailure ? null : `thr_manual_${runNumber}`,
                state: spawnFailure ? "failed" : "started",
                error: spawnFailure ? "provider unavailable" : null,
                createdAt: 100 + runNumber,
              });
              boardTasks = boardTasks.map((entry) =>
                entry.id === task.id ? { ...entry, runs: [...entry.runs, run] } : entry,
              );
              return {
                task: {
                  id: task.id,
                  key: task.key,
                  title: task.title,
                  status: task.status,
                  taskType: task.taskType,
                },
                runs: [run],
              };
            },
          },
          sdk: {
            threads: {
              list: async () => [makeThreadListItem("thr_context", "Context thread")],
            },
          },
        });
        fireEvent.click(await slot.findByRole("button", { name: "Add run to TFT-1" }));
        dialog = await slot.findByRole("dialog", { name: "Add run to TFT-1" });
        prompt = (await slot.findByLabelText("Run prompt for TFT-1")) as HTMLTextAreaElement;
      });

      it("opens a dialog from the existing run row", () => {
        expect(dialog).toBeTruthy();
        expect(slot.getByRole("button", { name: "Open thread Execute for TFT-1" })).toBeTruthy();
        expect(slot.getByRole("button", { name: "Open thread QA for TFT-1" })).toBeTruthy();
      });

      it("portals the overlay above adjacent panes", () => {
        const card = slot.getByText("Fix checkout").closest("article")!;
        const overlay = dialog.parentElement!;

        expect(card.contains(dialog)).toBe(false);
        expect(overlay.parentElement).toBe(document.body);
        expect(overlay.getAttribute("data-modal-overlay")).toBe("true");
      });

      it("scopes the portalled overlay to the plugin", () => {
        const overlay = dialog.parentElement!;

        expect(overlay.hasAttribute("data-bb-portaled-overlay")).toBe(true);
        expect(overlay.hasAttribute("data-bb-plugin-root")).toBe(true);
        expect(overlay.getAttribute("data-bb-plugin")).toBe("test-plugin");
      });

      it("stacks the overlay below host popovers so the model picker menu stays visible", () => {
        const overlay = dialog.parentElement!;

        expect(overlay.className).toContain("z-[48]");
      });

      it("disables submission while the prompt is empty", () => {
        const start = slot.getByRole("button", { name: "Start run" }) as HTMLButtonElement;
        expect(start.disabled).toBe(true);
        fireEvent.click(start);
        expect(runCalls).toHaveLength(0);
      });

      it("defaults the shared environment selector to Worktree", () => {
        const environment = slot.getByRole("combobox", {
          name: "Environment for TFT-1",
        }) as HTMLSelectElement;
        expect(environment.value).toBe("worktree");
        expect(within(environment).getByRole("option", { name: "Project checkout" })).toBeTruthy();
      });

      describe("when Project checkout is selected", () => {
        beforeEach(async () => {
          fireEvent.change(slot.getByRole("combobox", { name: "Environment for TFT-1" }), {
            target: { value: "project-checkout" },
          });
          fireEvent.change(prompt, { target: { value: "Review it" } });
          fireEvent.click(slot.getByRole("button", { name: "Start run" }));
          await waitFor(() => expect(runCalls).toHaveLength(1));
        });

        it("submits the selected environment", () => {
          expect(runCalls[0]).toMatchObject({ environment: "project-checkout" });
        });
      });

      describe("when submitting a named run", () => {
        beforeEach(async () => {
          fireEvent.change(slot.getByLabelText("Run name for TFT-1"), {
            target: { value: "  Review  " },
          });
          fireEvent.change(prompt, { target: { value: "Review the implementation" } });
          fireEvent.click(slot.getByRole("button", { name: "Start run" }));
          await waitFor(() => expect(runCalls).toHaveLength(1));
          await slot.findByRole("button", { name: "Open thread Review for TFT-1" });
        });

        it("sends the task id, trimmed name, and prompt draft", () => {
          expect(runCalls[0]).toEqual({
            taskId: "task_1",
            name: "Review",
            environment: "worktree",
            prompt: { text: "Review the implementation", mentions: [] },
          });
        });

        it("closes the dialog", () => {
          expect(slot.queryByRole("dialog", { name: "Add run to TFT-1" })).toBeNull();
        });

        it("adds a Review chip beside Execute and QA", () => {
          expect(slot.getByRole("button", { name: "Open thread Execute for TFT-1" })).toBeTruthy();
          expect(slot.getByRole("button", { name: "Open thread QA for TFT-1" })).toBeTruthy();
          expect(slot.getByRole("button", { name: "Open thread Review for TFT-1" })).toBeTruthy();
        });

        it("announces the started run", () => {
          expect(slot.getByText("Added run to TFT-1 · started 1 thread")).toBeTruthy();
        });

        it("opens the manual thread from its chip", () => {
          fireEvent.click(slot.getByRole("button", { name: "Open thread Review for TFT-1" }));
          expect(slot.inspection.navigateCalls).toEqual(
            expect.arrayContaining([
              { method: "toThread", threadId: "thr_manual_1", options: { split: true } },
            ]),
          );
        });
      });

      describe("skill mentions", () => {
        beforeEach(async () => {
          fireEvent.change(prompt, { target: { value: "Check /rev" } });
          const option = await slot.findByRole("option", { name: /\/review-code/ });
          fireEvent.pointerDown(option);
          await slot.findByRole("button", { name: "Remove skill review-code" });
        });

        it("inserts the skill token", () => {
          expect(prompt.value).toBe("Check /review-code ");
        });

        it("shows a removable mention chip", () => {
          expect(slot.getByRole("button", { name: "Remove skill review-code" })).toBeTruthy();
        });

        describe("when surrounding text is edited before submission", () => {
          beforeEach(async () => {
            fireEvent.change(prompt, {
              target: { value: "Please check /review-code carefully" },
            });
            fireEvent.click(slot.getByRole("button", { name: "Start run" }));
            await waitFor(() => expect(runCalls).toHaveLength(1));
          });

          it("submits the shifted range and structured skill resource", () => {
            expect(runCalls[0]).toMatchObject({
              prompt: {
                text: "Please check /review-code carefully",
                mentions: [
                  {
                    start: "Please check ".length,
                    end: "Please check ".length + "/review-code".length,
                    resource: {
                      kind: "command",
                      source: "skill",
                      trigger: "/",
                      name: "review-code",
                      origin: "project",
                      label: "review-code",
                      argumentHint: null,
                    },
                  },
                ],
              },
            });
          });
        });
      });

      describe("thread mentions", () => {
        beforeEach(async () => {
          fireEvent.change(prompt, { target: { value: "Check @con" } });
          const option = await slot.findByRole("option", { name: /@Context thread/ });
          fireEvent.pointerDown(option);
          await slot.findByRole("button", { name: "Remove thread Context thread" });
        });

        it("inserts the serialized thread token", () => {
          expect(prompt.value).toBe("Check @thread:thr_context ");
        });

        it("displays the thread label inline", () => {
          const inline = slot.getByText("@Context thread", {
            selector: "[data-inline-thread-mention]",
          });
          expect(inline.getAttribute("data-inline-thread-mention")).toBe("thr_context");
          expect(prompt.value).toBe("Check @thread:thr_context ");
        });

        it("displays the thread label on its mention chip", () => {
          const remove = slot.getByRole("button", { name: "Remove thread Context thread" });
          expect(remove.parentElement?.textContent).toBe("@Context thread×");
        });

        it("removes the mention with its chip", () => {
          fireEvent.click(slot.getByRole("button", { name: "Remove thread Context thread" }));
          expect(slot.queryByRole("button", { name: "Remove thread Context thread" })).toBeNull();
          expect(prompt.value).toBe("Check  ");
        });

        it("submits the structured thread resource", async () => {
          fireEvent.click(slot.getByRole("button", { name: "Start run" }));
          await waitFor(() => expect(runCalls).toHaveLength(1));

          expect(runCalls[0]).toMatchObject({
            prompt: {
              text: "Check @thread:thr_context ",
              mentions: [
                {
                  start: 6,
                  end: 6 + "@thread:thr_context".length,
                  resource: {
                    kind: "thread",
                    threadId: "thr_context",
                    projectId: "proj_1",
                    label: "Context thread",
                  },
                },
              ],
            },
          });
        });
      });

      it("uses Enter to select a mention without starting the run", async () => {
        fireEvent.change(prompt, { target: { value: "Check @con" } });
        await slot.findByRole("listbox", { name: "Thread suggestions" });

        fireEvent.keyDown(prompt, { key: "Enter" });

        expect(prompt.value).toBe("Check @thread:thr_context ");
        expect(runCalls).toHaveLength(0);
      });

      it("prevents duplicate submissions while the run is starting", async () => {
        let releaseRun!: () => void;
        runGate = new Promise<void>((resolve) => {
          releaseRun = resolve;
        });
        fireEvent.change(prompt, { target: { value: "Review it" } });
        const start = slot.getByRole("button", { name: "Start run" });

        fireEvent.click(start);
        await waitFor(() => expect(runCalls).toHaveLength(1));
        fireEvent.click(start);
        expect(runCalls).toHaveLength(1);

        releaseRun();
        await waitFor(() =>
          expect(slot.queryByRole("dialog", { name: "Add run to TFT-1" })).toBeNull(),
        );
      });

      describe("when the RPC fails", () => {
        beforeEach(async () => {
          runError = new Error("Run failed");
          fireEvent.change(prompt, { target: { value: "Keep this draft" } });
          fireEvent.click(slot.getByRole("button", { name: "Start run" }));
          await within(dialog).findByRole("alert");
        });

        it("shows the error inside the dialog", () => {
          expect(within(dialog).getByRole("alert").textContent).toBe("Run failed");
        });

        it("keeps the dialog and draft open", () => {
          expect(slot.getByRole("dialog", { name: "Add run to TFT-1" })).toBeTruthy();
          expect(prompt.value).toBe("Keep this draft");
        });
      });

      describe("when spawning fails", () => {
        beforeEach(async () => {
          spawnFailure = true;
          fireEvent.change(slot.getByLabelText("Run name for TFT-1"), {
            target: { value: "Review" },
          });
          fireEvent.change(prompt, { target: { value: "Review it" } });
          fireEvent.click(slot.getByRole("button", { name: "Start run" }));
          await slot.findByText("Review: failed");
        });

        it("closes the dialog", () => {
          expect(slot.queryByRole("dialog", { name: "Add run to TFT-1" })).toBeNull();
        });

        it("opens the persisted failure details from the run chip", async () => {
          fireEvent.click(
            slot.getByRole("button", {
              name: "Show failure details for Review on TFT-1",
            }),
          );
          const dialog = await slot.findByRole("dialog", {
            name: "Failure details for Review",
          });
          expect(within(dialog).getByText("Review")).toBeTruthy();
          expect(within(dialog).getByText("TFT-1")).toBeTruthy();
          expect(within(dialog).getByText("provider unavailable")).toBeTruthy();
          expect(within(dialog).queryByRole("button", { name: "Open thread" })).toBeNull();
        });
      });

      describe("when repeating a run with the same name", () => {
        beforeEach(async () => {
          const submit = async (expectedCalls: number) => {
            fireEvent.change(slot.getByLabelText("Run name for TFT-1"), {
              target: { value: "Review" },
            });
            fireEvent.change(prompt, { target: { value: "Review it" } });
            fireEvent.click(slot.getByRole("button", { name: "Start run" }));
            await waitFor(() => expect(runCalls).toHaveLength(expectedCalls));
            await waitFor(() =>
              expect(slot.queryByRole("dialog", { name: "Add run to TFT-1" })).toBeNull(),
            );
          };

          await submit(1);
          fireEvent.click(slot.getByRole("button", { name: "Add run to TFT-1" }));
          dialog = await slot.findByRole("dialog", { name: "Add run to TFT-1" });
          prompt = (await slot.findByLabelText("Run prompt for TFT-1")) as HTMLTextAreaElement;
          await submit(2);
        });

        it("submits two independent runs", () => {
          expect(runCalls.map((call) => call.name)).toEqual(["Review", "Review"]);
        });

        it("shows both same-name chips", () => {
          expect(slot.getAllByRole("button", { name: "Open thread Review for TFT-1" })).toHaveLength(
            2,
          );
        });
      });
    });

    describe("manual runs without thread defaults", () => {
      let slot: RenderedSlot;

      beforeEach(async () => {
        slot = mountBoard({
          config: makeConfig({
            enabledStatuses: ["todo"],
            defaults: { providerId: "", model: "" },
          }),
          tasks: [makeBoardTask({ id: "task_1", key: "TFT-1", title: "Fix checkout" })],
        });
        fireEvent.click(await slot.findByRole("button", { name: "Add run to TFT-1" }));
        await slot.findByRole("dialog", { name: "Add run to TFT-1" });
        fireEvent.change(slot.getByLabelText("Run prompt for TFT-1"), {
          target: { value: "Review it" },
        });
      });

      it("explains that defaults are required", () => {
        const dialog = slot.getByRole("dialog", { name: "Add run to TFT-1" });
        expect(
          within(dialog).getByText(
            "Choose a default provider and model in Settings before starting threads.",
          ),
        ).toBeTruthy();
      });

      it("disables the Start run button", () => {
        expect((slot.getByRole("button", { name: "Start run" }) as HTMLButtonElement).disabled).toBe(
          true,
        );
      });
    });

    describe("manual runs with model overrides", () => {
      let slot: RenderedSlot;
      let runCalls: Array<Record<string, unknown>>;

      function mountManualRun(config: ThinFactoryConfig) {
        runCalls = [];
        slot = mountBoard({
          config,
          tasks: [
            makeBoardTask({
              id: "task_1",
              key: "TFT-1",
              title: "Fix checkout",
            }),
          ],
          rpc: {
            run_task: (input) => {
              runCalls.push(input as Record<string, unknown>);
              return {
                task: {
                  id: input.taskId,
                  key: "TFT-1",
                  title: "Fix checkout",
                  status: "todo",
                  taskType: "task",
                },
                runs: [],
              };
            },
          },
        });
      }

      async function openDialog() {
        fireEvent.click(await slot.findByRole("button", { name: "Add run to TFT-1" }));
        await slot.findByRole("dialog", { name: "Add run to TFT-1" });
        fireEvent.change(slot.getByLabelText("Run prompt for TFT-1"), {
          target: { value: "Review it" },
        });
      }

      function fillModel(group: HTMLElement, providerId: string, model: string) {
        fireEvent.change(within(group).getByLabelText("Provider ID"), {
          target: { value: providerId },
        });
        fireEvent.change(within(group).getByLabelText("Model"), {
          target: { value: model },
        });
        fireEvent.change(within(group).getByLabelText("Reasoning level"), {
          target: { value: "low" },
        });
        fireEvent.change(within(group).getByLabelText("Service tier"), {
          target: { value: "default" },
        });
        fireEvent.click(
          within(group).getByRole("button", { name: "Apply execution selection" }),
        );
      }

      describe("with thread defaults", () => {
        beforeEach(async () => {
          mountManualRun(makeConfig({ enabledStatuses: ["todo"] }));
          await openDialog();
        });

        it("defaults the model picker to the thread defaults", () => {
          const group = slot.getByRole("group", { name: "Model for TFT-1" });
          expect((within(group).getByLabelText("Model") as HTMLInputElement).value).toBe(
            "gpt-5",
          );
        });

        describe("when changing the model", () => {
          let group: HTMLElement;

          beforeEach(() => {
            group = slot.getByRole("group", { name: "Model for TFT-1" });
            fillModel(group, "opencode", "gpt-5-mini");
          });

          it("does not require a Use default action", () => {
            expect(
              within(group).queryByRole("button", { name: "Use default model" }),
            ).toBeNull();
          });

          it("submits the selected model override", async () => {
            fireEvent.click(slot.getByRole("button", { name: "Start run" }));
            await waitFor(() => expect(runCalls).toHaveLength(1));

            expect(runCalls[0]).toMatchObject({
              model: {
                providerId: "opencode",
                model: "gpt-5-mini",
                reasoningLevel: "low",
                serviceTier: "default",
              },
            });
          });
        });
      });

      describe("without global thread defaults", () => {
        beforeEach(async () => {
          mountManualRun(
            makeConfig({
              enabledStatuses: ["todo"],
              defaults: { providerId: "", model: "" },
            }),
          );
          await openDialog();
        });

        it("allows starting with a model override", async () => {
          const group = slot.getByRole("group", { name: "Model for TFT-1" });
          fillModel(group, "opencode", "gpt-5-mini");
          fireEvent.click(slot.getByRole("button", { name: "Start run" }));
          await waitFor(() => expect(runCalls).toHaveLength(1));

          expect(runCalls[0]).toMatchObject({
            model: { providerId: "opencode", model: "gpt-5-mini" },
          });
        });
      });
    });

    describe("task links", () => {
      let slot: RenderedSlot;
      let link: HTMLAnchorElement;

      beforeEach(async () => {
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo"] }),
          tasks: [
            makeBoardTask({
              id: "t3",
              key: "TFT-3",
              title: "Reference task",
              status: "todo",
            }),
          ],
        });
        link = (await slot.findByRole("link", {
          name: "Open TFT-3 in Tasks",
        })) as HTMLAnchorElement;
      });

      it("shows the task key as the link", () => {
        expect(link.textContent).toBe("TFT-3");
      });

      it("links to the task in the Tasks panel", () => {
        expect(link.getAttribute("href")).toBe("/plugins/tasks/tasks/task/TFT-3");
      });

      it("opens the task in a right split on click", () => {
        const splitClicks: MouseEvent[] = [];
        link.addEventListener("click", (event) => {
          if (event.ctrlKey) {
            splitClicks.push(event);
            event.preventDefault();
          }
        });
        fireEvent.click(link);
        expect(splitClicks).toHaveLength(1);
      });
    });

    describe("moving a task", () => {
      let slot: RenderedSlot;
      let moveCalls: Array<Record<string, unknown>>;
      let boardCalls: number;
      let boardTasks: BoardTask[];
      let moveGate: Promise<void> | null;
      let releaseMove: (() => void) | null;
      let moveError: Error | null;

      beforeEach(async () => {
        moveCalls = [];
        boardCalls = 0;
        moveGate = null;
        releaseMove = null;
        moveError = null;
        boardTasks = [
          makeBoardTask({
            id: "t1",
            key: "TFT-1",
            title: "Fix checkout",
            status: "todo",
            taskType: "task",
          }),
        ];
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo", "done"] }),
          rpc: {
            board_get: () => {
              boardCalls += 1;
              return {
                projects: [makeBoardProject()],
                selectedProjectId: "proj_1",
                tasks: boardTasks,
              };
            },
            move_task: async (input) => {
              moveCalls.push(input as Record<string, unknown>);
              if (moveGate !== null) await moveGate;
              if (moveError !== null) throw moveError;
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
          },
        });
        await slot.findByText("Fix checkout");
      });

      const taskCard = () =>
        slot.getByText("Fix checkout").closest("article") as HTMLElement;

      const statusSelect = () =>
        slot.getByRole("combobox", { name: "Status for TFT-1" }) as HTMLSelectElement;

      const selectStatus = (status: TaskStatus) => {
        fireEvent.change(statusSelect(), { target: { value: status } });
      };

      const dragTaskTo = (columnName: string) => {
        const dataTransfer = {
          effectAllowed: "",
          dropEffect: "",
          setData: () => {},
        };
        fireEvent.dragStart(taskCard(), { dataTransfer });
        const column = slot.getByRole("region", { name: `${columnName} tasks` });
        fireEvent.dragOver(column, { dataTransfer });
        fireEvent.drop(column, { dataTransfer });
      };

      it("makes the task card draggable", () => {
        expect(taskCard().draggable).toBe(true);
      });

      it("renders a labelled native status select", () => {
        const select = statusSelect();
        expect(select.tagName).toBe("SELECT");
        expect(select.disabled).toBe(false);
        expect(select.value).toBe("todo");
      });

      it("moves the task from a keyboard-focused status select", async () => {
        const select = statusSelect();
        select.focus();
        expect(document.activeElement).toBe(select);
        expect(select.tabIndex).toBe(0);
        selectStatus("done");
        await waitFor(() => expect(moveCalls).toHaveLength(1));
        expect(moveCalls[0]).toEqual({ taskId: "t1", status: "done" });
        await waitFor(() => {
          const doneColumn = slot.getByRole("region", { name: "Done tasks" });
          expect(within(doneColumn).getByText("TFT-1")).toBeTruthy();
        });
      });

      it("offers only enabled statuses and disables the current one", () => {
        const options = Array.from(statusSelect().options);
        expect(options.map((option) => option.value)).toEqual(["todo", "done"]);
        expect(options[0]!.disabled).toBe(true);
        expect(options[1]!.disabled).toBe(false);
      });

      describe("when selecting done from the status select", () => {
        beforeEach(async () => {
          selectStatus("done");
          await waitFor(() => expect(moveCalls).toHaveLength(1));
          await waitFor(() => {
            const doneColumn = slot.getByRole("region", { name: "Done tasks" });
            expect(within(doneColumn).getByText("TFT-1")).toBeTruthy();
          });
        });

        it("calls move_task with the task and target status", () => {
          expect(moveCalls[0]).toEqual({ taskId: "t1", status: "done" });
        });

        it("moves the task card into the done column", () => {
          const doneColumn = slot.getByRole("region", { name: "Done tasks" });
          expect(within(doneColumn).getByText("TFT-1")).toBeTruthy();
          expect(statusSelect().value).toBe("done");
        });

        it("announces the move", () => {
          expect(slot.getByText("Moved TFT-1 to Done")).toBeTruthy();
        });
      });

      describe("when selecting the current status", () => {
        beforeEach(() => {
          selectStatus("todo");
        });

        it("does not move the task", () => {
          expect(moveCalls).toHaveLength(0);
        });
      });

      describe("when changing the status while a move is in flight", () => {
        beforeEach(async () => {
          moveGate = new Promise<void>((resolve) => {
            releaseMove = resolve;
          });
          selectStatus("done");
          selectStatus("done");
          await waitFor(() => expect(moveCalls).toHaveLength(1));
        });

        it("does not issue a duplicate move", () => {
          expect(moveCalls).toHaveLength(1);
        });

        it("disables the status select until the move finishes", () => {
          expect(statusSelect().disabled).toBe(true);
        });

        it("re-enables the status select after the move finishes", async () => {
          releaseMove!();
          await waitFor(() => expect(statusSelect().value).toBe("done"));
          expect(statusSelect().disabled).toBe(false);
        });
      });

      describe("when the move RPC fails", () => {
        beforeEach(async () => {
          moveError = new Error("Move failed");
          selectStatus("done");
          await slot.findByRole("alert");
          await waitFor(() => expect(boardCalls).toBeGreaterThan(1));
        });

        it("shows the move failure", () => {
          expect(slot.getByRole("alert").textContent).toBe("Move failed");
        });

        it("keeps the task in its original column", () => {
          const todoColumn = slot.getByRole("region", { name: "To do tasks" });
          expect(within(todoColumn).getByText("TFT-1")).toBeTruthy();
        });

        it("resynchronizes the status select from the board", () => {
          expect(statusSelect().value).toBe("todo");
          expect(statusSelect().disabled).toBe(false);
        });
      });

      describe("when dragging the task to done", () => {
        beforeEach(async () => {
          dragTaskTo("Done");
          await waitFor(() => expect(moveCalls).toHaveLength(1));
        });

        it("calls move_task with the task and target status", () => {
          expect(moveCalls[0]).toEqual({ taskId: "t1", status: "done" });
        });

        it("moves the task card into the done column", async () => {
          await waitFor(() => {
            const doneColumn = slot.getByRole("region", { name: "Done tasks" });
            expect(within(doneColumn).getByText("TFT-1")).toBeTruthy();
          });
        });
      });

      describe("when dropping the task on its current column", () => {
        beforeEach(() => {
          dragTaskTo("To do");
        });

        it("does not move the task", () => {
          expect(moveCalls).toHaveLength(0);
        });
      });
    });

    describe("editing a task", () => {
      let slot: RenderedSlot;
      let editCalls: Array<Record<string, unknown>>;
      let boardTasks: BoardTask[];
      let editError: Error | null;

      beforeEach(async () => {
        editCalls = [];
        editError = null;
        boardTasks = [
          makeBoardTask({
            id: "t1",
            key: "TFT-1",
            title: "Fix checkout",
            prompt: { text: "Fix checkout", mentions: [] },
            status: "todo",
          }),
        ];
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo"] }),
          rpc: {
            skills_list: () => ({
              skills: [makeSkill("review-code", "project", "Review the code")],
            }),
            board_get: () => ({
              projects: [makeBoardProject()],
              selectedProjectId: "proj_1",
              tasks: boardTasks,
            }),
            edit_task: (input) => {
              editCalls.push(input as Record<string, unknown>);
              if (editError !== null) throw editError;
              const text = input.prompt.text.trim();
              boardTasks = boardTasks.map((task) =>
                task.id === input.taskId
                  ? {
                      ...task,
                      title: taskTitleFromPrompt(text)!,
                      prompt: { ...input.prompt, text },
                    }
                  : task,
              );
              const task = boardTasks.find((entry) => entry.id === input.taskId)!;
              return {
                task: {
                  id: task.id,
                  key: task.key,
                  title: task.title,
                  status: task.status,
                  taskType: task.taskType,
                },
              };
            },
          },
          sdk: {
            threads: {
              list: async () => [makeThreadListItem("thr_context", "Context thread")],
            },
          },
        });
        await slot.findByText("Fix checkout");
      });

      const openEditor = async () => {
        fireEvent.click(slot.getByRole("button", { name: "Edit task TFT-1" }));
        return (await slot.findByRole("textbox", {
          name: "Task prompt for TFT-1",
        })) as HTMLTextAreaElement;
      };

      it("shows an icon-only edit action", () => {
        const button = slot.getByRole("button", { name: "Edit task TFT-1" });
        expect(button.textContent).toBe("");
        expect(button.querySelector("svg")).not.toBeNull();
      });

      describe("when the editor opens", () => {
        let input: HTMLTextAreaElement;

        beforeEach(async () => {
          input = await openEditor();
        });

        it("opens an edit dialog", () => {
          expect(slot.getByRole("dialog", { name: "Edit task TFT-1" })).toBeTruthy();
        });

        it("prefills the current prompt", () => {
          expect(input.value).toBe("Fix checkout");
        });

        it("shows three lines in a full-width textarea", () => {
          expect(input.rows).toBe(3);
          expect(input.className).toContain("w-full");
        });

        it("disables dragging for the task card", () => {
          const card = slot.getByRole("link", { name: "Open TFT-1 in Tasks" }).closest("article")!;
          expect(card.draggable).toBe(false);
        });
      });

      describe("when inserting a newline", () => {
        let input: HTMLTextAreaElement;

        beforeEach(async () => {
          input = await openEditor();
        });

        it.each([
          { label: "Enter", shiftKey: false },
          { label: "Shift+Enter", shiftKey: true },
        ])("allows $label without saving", ({ shiftKey }) => {
          const event = new KeyboardEvent("keydown", {
            key: "Enter",
            shiftKey,
            bubbles: true,
            cancelable: true,
          });

          fireEvent(input, event);

          expect(event.defaultPrevented).toBe(false);
          expect(editCalls).toHaveLength(0);
        });
      });

      describe("when saving a changed multiline prompt", () => {
        beforeEach(async () => {
          const input = await openEditor();
          fireEvent.change(input, {
            target: { value: "  Fix checkout redirect\nMore details  " },
          });
          fireEvent.click(slot.getByRole("button", { name: "Save" }));
          await waitFor(() => expect(editCalls).toHaveLength(1));
          await slot.findByText("Fix checkout redirect");
        });

        it("sends the trimmed prompt draft", () => {
          expect(editCalls[0]).toEqual({
            taskId: "t1",
            prompt: { text: "Fix checkout redirect\nMore details", mentions: [] },
          });
        });

        it("shows the refreshed title", () => {
          expect(slot.getByText("Fix checkout redirect")).toBeTruthy();
        });

        it("closes the editor", () => {
          expect(slot.queryByRole("textbox", { name: "Task prompt for TFT-1" })).toBeNull();
        });

        it("announces the update", () => {
          expect(slot.getByText("Updated TFT-1")).toBeTruthy();
        });
      });

      it("saves a changed prompt with the Save button", async () => {
        const input = await openEditor();
        fireEvent.change(input, { target: { value: "Fix checkout redirect" } });
        fireEvent.click(slot.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(editCalls).toHaveLength(1));
        expect(editCalls[0]).toEqual({
          taskId: "t1",
          prompt: { text: "Fix checkout redirect", mentions: [] },
        });
      });

      describe("when saving the unchanged prompt", () => {
        beforeEach(async () => {
          await openEditor();
          fireEvent.click(slot.getByRole("button", { name: "Save" }));
          await waitFor(() =>
            expect(slot.queryByRole("textbox", { name: "Task prompt for TFT-1" })).toBeNull(),
          );
        });

        it("does not call the edit RPC", () => {
          expect(editCalls).toHaveLength(0);
        });
      });

      describe("with a blank prompt", () => {
        let input: HTMLTextAreaElement;

        beforeEach(async () => {
          input = await openEditor();
          fireEvent.change(input, { target: { value: "   " } });
        });

        it("disables the Save button", () => {
          expect((slot.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
            true,
          );
        });

        it("does not submit with Enter", () => {
          fireEvent.keyDown(input, { key: "Enter" });
          expect(editCalls).toHaveLength(0);
        });
      });

      describe("when pressing Escape", () => {
        beforeEach(async () => {
          const input = await openEditor();
          fireEvent.change(input, { target: { value: "Discard this draft" } });
          fireEvent.keyDown(input, { key: "Escape" });
        });

        it("restores the title view", () => {
          expect(slot.getByText("Fix checkout")).toBeTruthy();
          expect(slot.queryByRole("textbox", { name: "Task prompt for TFT-1" })).toBeNull();
        });

        it("does not edit the task", () => {
          expect(editCalls).toHaveLength(0);
        });
      });

      it("cancels with the Cancel button", async () => {
        const input = await openEditor();
        fireEvent.change(input, { target: { value: "Discard this draft" } });
        fireEvent.click(slot.getByRole("button", { name: "Cancel" }));
        expect(slot.queryByRole("textbox", { name: "Task prompt for TFT-1" })).toBeNull();
        expect(editCalls).toHaveLength(0);
      });

      describe("skill mentions", () => {
        let input: HTMLTextAreaElement;

        beforeEach(async () => {
          input = await openEditor();
          fireEvent.change(input, { target: { value: "Check /rev" } });
          const option = await slot.findByRole("option", { name: /\/review-code/ });
          fireEvent.pointerDown(option);
          await slot.findByRole("button", { name: "Remove skill review-code" });
        });

        it("inserts the skill token", () => {
          expect(input.value).toBe("Check /review-code ");
        });

        it("shows a removable mention chip", () => {
          expect(slot.getByRole("button", { name: "Remove skill review-code" })).toBeTruthy();
        });

        it("submits the structured skill resource", async () => {
          fireEvent.click(slot.getByRole("button", { name: "Save" }));
          await waitFor(() => expect(editCalls).toHaveLength(1));

          expect(editCalls[0]).toMatchObject({
            prompt: {
              text: "Check /review-code",
              mentions: [
                {
                  start: 6,
                  end: 6 + "/review-code".length,
                  resource: {
                    kind: "command",
                    source: "skill",
                    trigger: "/",
                    name: "review-code",
                    origin: "project",
                    label: "review-code",
                    argumentHint: null,
                  },
                },
              ],
            },
          });
        });
      });

      describe("thread mentions", () => {
        let input: HTMLTextAreaElement;

        beforeEach(async () => {
          input = await openEditor();
          fireEvent.change(input, { target: { value: "Check @con" } });
          const option = await slot.findByRole("option", { name: /@Context thread/ });
          fireEvent.pointerDown(option);
          await slot.findByRole("button", { name: "Remove thread Context thread" });
        });

        it("inserts the serialized thread token", () => {
          expect(input.value).toBe("Check @thread:thr_context ");
        });

        it("displays the thread label inline", () => {
          const inline = slot.getByText("@Context thread", {
            selector: "[data-inline-thread-mention]",
          });
          expect(inline.getAttribute("data-inline-thread-mention")).toBe("thr_context");
          expect(input.value).toBe("Check @thread:thr_context ");
        });

        it("removes the mention with its chip", () => {
          fireEvent.click(slot.getByRole("button", { name: "Remove thread Context thread" }));
          expect(slot.queryByRole("button", { name: "Remove thread Context thread" })).toBeNull();
          expect(input.value).toBe("Check  ");
        });

        it("submits the structured thread resource", async () => {
          fireEvent.click(slot.getByRole("button", { name: "Save" }));
          await waitFor(() => expect(editCalls).toHaveLength(1));

          expect(editCalls[0]).toMatchObject({
            prompt: {
              text: "Check @thread:thr_context",
              mentions: [
                {
                  start: 6,
                  end: 6 + "@thread:thr_context".length,
                  resource: {
                    kind: "thread",
                    threadId: "thr_context",
                    projectId: "proj_1",
                    label: "Context thread",
                  },
                },
              ],
            },
          });
        });
      });

      it("uses Enter to select a mention without saving the task", async () => {
        const input = await openEditor();
        fireEvent.change(input, { target: { value: "Check @con" } });
        await slot.findByRole("listbox", { name: "Thread suggestions" });

        fireEvent.keyDown(input, { key: "Enter" });

        expect(input.value).toBe("Check @thread:thr_context ");
        expect(editCalls).toHaveLength(0);
      });

      describe("when editing fails", () => {
        let input: HTMLTextAreaElement;

        beforeEach(async () => {
          editError = new Error("Edit failed");
          input = await openEditor();
          fireEvent.change(input, { target: { value: "Keep this draft" } });
          fireEvent.click(slot.getByRole("button", { name: "Save" }));
          await slot.findByText("Edit failed");
          await waitFor(() => expect(input.disabled).toBe(false));
        });

        it("shows the error", () => {
          expect(slot.getByText("Edit failed")).toBeTruthy();
        });

        it("keeps the draft open", () => {
          expect(input.value).toBe("Keep this draft");
        });
      });
    });

    describe("archived tasks", () => {
      const activeTask = makeBoardTask({
        id: "t_active",
        key: "TFT-1",
        title: "Active work",
        status: "todo",
      });
      const archivedTask = makeBoardTask({
        id: "t_archived",
        key: "TFT-9",
        title: "Archived work",
        status: "done",
      });
      let slot: RenderedSlot;
      let archived: boolean;
      let boardCalls: Array<Record<string, unknown>>;
      let unarchiveCalls: Array<Record<string, unknown>>;

      beforeEach(async () => {
        archived = true;
        boardCalls = [];
        unarchiveCalls = [];
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo", "done"] }),
          rpc: {
            board_get: (input) => {
              boardCalls.push(input as Record<string, unknown>);
              return {
                projects: [makeBoardProject()],
                selectedProjectId: "proj_1",
                tasks: input.showArchived
                  ? archived
                    ? [archivedTask]
                    : []
                  : [activeTask, ...(archived ? [] : [archivedTask])],
              };
            },
            unarchive_task: (input) => {
              unarchiveCalls.push(input as Record<string, unknown>);
              archived = false;
              return {
                task: {
                  id: archivedTask.id,
                  key: archivedTask.key,
                  title: archivedTask.title,
                  status: archivedTask.status,
                  taskType: archivedTask.taskType,
                },
              };
            },
          },
        });
        await slot.findByText("Active work");
      });

      it("requests the active board by default", () => {
        expect(boardCalls[0]).toMatchObject({ showArchived: false });
      });

      describe("when showing archived tasks", () => {
        beforeEach(async () => {
          fireEvent.click(slot.getByRole("button", { name: "Show archived" }));
          await slot.findByText("Archived work");
        });

        it("requests the archived board", () => {
          expect(boardCalls[boardCalls.length - 1]).toMatchObject({ showArchived: true });
        });

        it("hides active tasks from the archived view", () => {
          expect(slot.queryByText("Active work")).toBeNull();
        });

        it("makes the archived task card read-only", () => {
          const card = slot.getByText("Archived work").closest("article") as HTMLElement;

          expect(card.draggable).toBe(false);
          expect(slot.queryByRole("button", { name: "Edit task TFT-9" })).toBeNull();
          expect(slot.queryByRole("combobox", { name: "Status for TFT-9" })).toBeNull();
          expect(slot.queryByRole("combobox", { name: "Task type for TFT-9" })).toBeNull();
          expect(within(card).getByRole("img", { name: "Task task type" })).toBeTruthy();
        });

        it("does not offer manual runs", () => {
          expect(slot.queryByRole("button", { name: "Add run to TFT-9" })).toBeNull();
        });

        describe("when unarchiving the task", () => {
          beforeEach(async () => {
            fireEvent.click(slot.getByRole("button", { name: "Unarchive TFT-9" }));
            await waitFor(() => expect(unarchiveCalls).toHaveLength(1));
          });

          it("calls the unarchive RPC", () => {
            expect(unarchiveCalls[0]).toEqual({ taskId: "t_archived" });
          });

          it("removes the task from the archived view", async () => {
            expect(await slot.findByText("No archived tasks.")).toBeTruthy();
          });

          it("restores the task when returning to the active board", async () => {
            fireEvent.click(slot.getByRole("button", { name: "Show active" }));

            expect(await slot.findByText("Archived work")).toBeTruthy();
          });
        });
      });
    });

    describe("realtime updates", () => {
      let slot: RenderedSlot;
      let boardCalls: number;

      beforeEach(async () => {
        boardCalls = 0;
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo", "done"] }),
          rpc: {
            board_get: () => {
              boardCalls += 1;
              return {
                projects: [makeBoardProject()],
                selectedProjectId: "proj_1",
                tasks: [],
              };
            },
          },
        });
        await waitFor(() => expect(boardCalls).toBeGreaterThan(0));
      });

      it("refreshes the board when board-changed is emitted", async () => {
        const callsBeforeRealtime = boardCalls;
        await slot.behavior.emitRealtime("board-changed", { projectId: "proj_1" });
        await waitFor(() => expect(boardCalls).toBeGreaterThan(callsBeforeRealtime));
      });

      it("refreshes when board-changed names the linked Tasks project", async () => {
        const callsBeforeRealtime = boardCalls;
        await slot.behavior.emitRealtime("board-changed", { projectId: "tp_1" });
        await waitFor(() => expect(boardCalls).toBeGreaterThan(callsBeforeRealtime));
      });

      it("ignores board-changed signals for another project", async () => {
        const callsBeforeRealtime = boardCalls;
        await slot.behavior.emitRealtime("board-changed", { projectId: "proj_other" });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(boardCalls).toBe(callsBeforeRealtime);
      });
    });

    describe("refresh coalescing", () => {
      let slot: RenderedSlot;
      let boardCalls: number;
      let boardTasks: BoardTask[];
      let boardGate: Promise<void> | null;
      let releaseBoard: (() => void) | null;
      let moveHandlerFinished: boolean;

      beforeEach(async () => {
        boardCalls = 0;
        boardGate = null;
        releaseBoard = null;
        moveHandlerFinished = false;
        boardTasks = [
          makeBoardTask({
            id: "t1",
            key: "TFT-1",
            title: "Fix checkout",
            status: "todo",
          }),
        ];
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo", "done"] }),
          rpc: {
            board_get: async () => {
              boardCalls += 1;
              const snapshot = boardTasks;
              if (boardGate !== null) await boardGate;
              return {
                projects: [makeBoardProject()],
                selectedProjectId: "proj_1",
                tasks: snapshot,
              };
            },
            move_task: async (input) => {
              boardTasks = boardTasks.map((task) =>
                task.id === input.taskId ? { ...task, status: input.status } : task,
              );
              await slot.behavior.emitRealtime("board-changed", { projectId: "tp_1" });
              moveHandlerFinished = true;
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
          },
        });
        await slot.findByText("Fix checkout");
      });

      it("coalesces the mutation refresh with a matching board-changed signal", async () => {
        const callsBeforeMove = boardCalls;
        boardGate = new Promise<void>((resolve) => {
          releaseBoard = resolve;
        });
        const statusSelect = slot.getByRole("combobox", {
          name: "Status for TFT-1",
        }) as HTMLSelectElement;
        fireEvent.change(statusSelect, { target: { value: "done" } });
        await waitFor(() => expect(boardCalls).toBe(callsBeforeMove + 1));
        releaseBoard!();
        await waitFor(() => {
          const doneColumn = slot.getByRole("region", { name: "Done tasks" });
          expect(within(doneColumn).getByText("TFT-1")).toBeTruthy();
        });
        expect(boardCalls).toBe(callsBeforeMove + 1);
      });

      it("ignores an older response that started before the mutation", async () => {
        const callsBeforeSignal = boardCalls;
        boardGate = new Promise<void>((resolve) => {
          releaseBoard = resolve;
        });
        await slot.behavior.emitRealtime("board-changed", { projectId: "tp_1" });
        await waitFor(() => expect(boardCalls).toBe(callsBeforeSignal + 1));
        const statusSelect = slot.getByRole("combobox", {
          name: "Status for TFT-1",
        }) as HTMLSelectElement;
        fireEvent.change(statusSelect, { target: { value: "done" } });
        await waitFor(() => expect(moveHandlerFinished).toBe(true));
        releaseBoard!();
        await waitFor(() => {
          const doneColumn = slot.getByRole("region", { name: "Done tasks" });
          expect(within(doneColumn).getByText("TFT-1")).toBeTruthy();
        });
        expect(boardCalls).toBe(callsBeforeSignal + 2);
      });
    });

    describe("realtime task type refresh", () => {
      let slot: RenderedSlot;
      let taskType: BoardTask["taskType"];

      beforeEach(async () => {
        taskType = "task";
        slot = mountBoard({
          config: makeConfig({ enabledStatuses: ["todo"] }),
          rpc: {
            board_get: () => ({
              projects: [makeBoardProject()],
              selectedProjectId: "proj_1",
              tasks: [
                makeBoardTask({
                  id: "t1",
                  key: "TFT-1",
                  title: "Fix login",
                  status: "todo",
                  taskType,
                }),
              ],
            }),
          },
        });
        await slot.findByText("Fix login");
      });

      it("refreshes the task type editor when board-changed is emitted", async () => {
        taskType = "bug";
        await slot.behavior.emitRealtime("board-changed", { projectId: "proj_1" });
        await waitFor(() => {
          const select = slot.getByRole("combobox", {
            name: "Task type for TFT-1",
          }) as HTMLSelectElement;
          expect(select.value).toBe("bug");
        });
      });
    });
  });

  describe("settings navigation", () => {
    let slot: RenderedSlot;

    beforeEach(async () => {
      slot = mountBoard();
      await slot.findByRole("button", { name: "Settings" });
    });

    it("opens settings from the header button", () => {
      fireEvent.click(slot.getByRole("button", { name: "Settings" }));
      expect(slot.inspection.navigateCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ method: "experimental_toSettings" }),
        ]),
      );
    });
  });

  describe("settings hint", () => {
    describe("without a default model", () => {
      let slot: RenderedSlot;

      beforeEach(async () => {
        slot = mountBoard({
          config: makeConfig({
            defaults: { providerId: "", model: "" },
            enabledStatuses: ["backlog"],
          }),
        });
        await slot.findByText(
          /Choose a default provider and model in Settings before starting threads/,
        );
      });

      it("shows a hint to configure defaults", () => {
        expect(
          slot.getByText(
            /Choose a default provider and model in Settings before starting threads/,
          ),
        ).toBeTruthy();
      });

      it("opens settings from the hint", () => {
        const settingsButtons = slot.getAllByRole("button", {
          name: /Settings|Open settings/i,
        });
        expect(settingsButtons.length).toBeGreaterThan(0);
        fireEvent.click(settingsButtons[settingsButtons.length - 1]!);
        expect(slot.inspection.navigateCalls).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ method: "experimental_toSettings" }),
          ]),
        );
      });
    });
  });
});

describe("Thin Factory settings", () => {
  describe("thread defaults", () => {
    let slot: RenderedSlot;
    let saved: ThinFactoryConfig | null;

    beforeEach(async () => {
      saved = null;
      slot = mountSettingsWith(makeConfig(), {
        onSave: (config) => {
          saved = config;
        },
      });
      await slot.findByLabelText("Model");
      await act(async () => {});
    });

    describe("when saving updated model and permission defaults", () => {
      beforeEach(async () => {
        const modelInput = slot.getByLabelText("Model") as HTMLInputElement;
        fireEvent.change(modelInput, { target: { value: "gpt-5.5" } });
        await waitFor(() => expect(modelInput.value).toBe("gpt-5.5"));
        fireEvent.click(slot.getByRole("button", { name: "Apply execution selection" }));
        fireEvent.change(slot.getByLabelText("Permission mode"), { target: { value: "full" } });
        fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        await waitFor(() => expect(saved).not.toBeNull());
      });

      it("shows a saved confirmation", async () => {
        expect(await slot.findByText("Saved.")).toBeTruthy();
      });

      it("saves the updated defaults", () => {
        expect(saved!.defaults).toMatchObject({
          providerId: "codex",
          model: "gpt-5.5",
          permissionMode: "full",
          serviceTier: "fast",
        });
      });
    });
  });

  describe("status toggles", () => {
    let slot: RenderedSlot;
    let saved: ThinFactoryConfig | null;

    beforeEach(async () => {
      saved = null;
      slot = mountSettingsWith(
        makeConfig({
          triggers: {
            done: [
              makeTrigger({
                id: "done-trigger",
                name: "Done check",
                prompt: { text: "Verify it", mentions: [] },
              }),
            ],
          },
        }),
        {
          onSave: (config) => {
            saved = config;
          },
        },
      );
      await slot.findByRole("checkbox", { name: "Done" });
    });

    it("checks enabled statuses by default", () => {
      const doneCheckbox = slot.getByRole("checkbox", { name: "Done" }) as HTMLInputElement;
      expect(doneCheckbox.checked).toBe(true);
    });

    it("enables first-entry-only by default for existing triggers", () => {
      const doneFirstEntry = slot.getByRole("checkbox", {
        name: "Done trigger 1 only create a thread on first entry",
      }) as HTMLInputElement;
      expect(doneFirstEntry.checked).toBe(true);
    });

    describe("when an existing status trigger is edited and the status is disabled", () => {
      beforeEach(async () => {
        fireEvent.click(
          slot.getByRole("checkbox", {
            name: "Done trigger 1 only create a thread on first entry",
          }),
        );
        fireEvent.click(slot.getByRole("checkbox", { name: "Done" }));
        fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        await waitFor(() => expect(saved).not.toBeNull());
      });

      it("removes the status from enabled statuses", () => {
        expect(saved!.enabledStatuses).not.toContain("done");
        expect(saved!.enabledStatuses).toHaveLength(5);
      });

      it("preserves the hidden status triggers", () => {
        expect(saved!.triggers.done).toHaveLength(1);
        expect(saved!.triggers.done[0]).toMatchObject({
          id: "done-trigger",
          name: "Done check",
          taskType: "task",
          prompt: { text: "Verify it", mentions: [] },
          firstEntryOnly: false,
        });
      });
    });
  });

  describe("auto-archive settings", () => {
    let slot: RenderedSlot;
    let saved: ThinFactoryConfig | null;

    beforeEach(async () => {
      saved = null;
      slot = mountSettingsWith(makeConfig({ autoArchiveDays: 14 }), {
        onSave: (config) => {
          saved = config;
        },
      });
      await slot.findByLabelText("Auto-archive after (days)");
    });

    it("loads the configured threshold", () => {
      const input = slot.getByLabelText("Auto-archive after (days)") as HTMLInputElement;

      expect(input.value).toBe("14");
    });

    describe("when saving zero days", () => {
      beforeEach(async () => {
        fireEvent.change(slot.getByLabelText("Auto-archive after (days)"), {
          target: { value: "0" },
        });
        fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        await waitFor(() => expect(saved).not.toBeNull());
      });

      it("disables auto-archive in the saved config", () => {
        expect(saved!.autoArchiveDays).toBe(0);
      });
    });

    describe("with a negative threshold", () => {
      beforeEach(async () => {
        fireEvent.change(slot.getByLabelText("Auto-archive after (days)"), {
          target: { value: "-1" },
        });
        fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        await slot.findByText("Auto-archive days must be a whole number of 0 or more.");
      });

      it("does not save the invalid config", () => {
        expect(saved).toBeNull();
      });
    });
  });

  describe("trigger status blocks", () => {
    let slot: RenderedSlot;

    beforeEach(async () => {
      slot = mountSettingsWith(makeConfig());
      await slot.findByText("Triggers");
    });

    it("uses larger headings to identify each status", () => {
      for (const status of ["Backlog", "To do", "In progress", "In review", "Done", "Canceled"]) {
        const addButton = slot.getByRole("button", { name: `Add trigger for ${status}` });
        const heading = addButton.previousElementSibling as HTMLElement;

        expect(heading.textContent).toBe(status);
        expect(heading.className).toContain("text-lg");
        expect(heading.className).toContain("font-semibold");
      }
    });
  });

  describe("trigger editing", () => {
    describe("adding a trigger", () => {
      let slot: RenderedSlot;

      beforeEach(async () => {
        slot = mountSettingsWith(makeConfig());
        await slot.findByText("Triggers");
        fireEvent.click(slot.getByRole("button", { name: "Add trigger for To do" }));
        await slot.findByLabelText("To do trigger 1 name");
      });

      it("uses the task type by default", () => {
        const taskType = slot.getByLabelText("To do trigger 1 task type") as HTMLSelectElement;
        expect(taskType.value).toBe("task");
      });

      it("offers investigation as a task type", () => {
        const taskType = slot.getByLabelText("To do trigger 1 task type") as HTMLSelectElement;
        const option = within(taskType).getByRole("option", {
          name: "Investigation",
        }) as HTMLOptionElement;
        expect(option.value).toBe("investigation");
      });

      it("offers Any task type as a trigger filter", () => {
        const taskType = slot.getByLabelText("To do trigger 1 task type") as HTMLSelectElement;
        const option = within(taskType).getByRole("option", {
          name: "Any task type",
        }) as HTMLOptionElement;
        expect(option.value).toBe("any");
      });

      it("uses plan thread mode by default", () => {
        const mode = slot.getByLabelText("To do trigger 1 thread mode") as HTMLSelectElement;
        expect(mode.value).toBe("plan");
      });

      it("uses worktree environment by default", () => {
        const environment = slot.getByLabelText(
          "To do trigger 1 environment",
        ) as HTMLSelectElement;
        expect(environment.value).toBe("worktree");
      });

      it("checks first-entry-only by default", () => {
        const firstEntry = slot.getByRole("checkbox", {
          name: "To do trigger 1 only create a thread on first entry",
        }) as HTMLInputElement;
        expect(firstEntry.checked).toBe(true);
      });
    });

    describe("trigger model", () => {
      let slot: RenderedSlot;
      let saved: ThinFactoryConfig | null;

      function changeModel(group: HTMLElement) {
        fireEvent.change(within(group).getByLabelText("Provider ID"), {
          target: { value: "opencode" },
        });
        fireEvent.change(within(group).getByLabelText("Model"), {
          target: { value: "gpt-5-mini" },
        });
        fireEvent.change(within(group).getByLabelText("Reasoning level"), {
          target: { value: "low" },
        });
        fireEvent.change(within(group).getByLabelText("Service tier"), {
          target: { value: "default" },
        });
        fireEvent.click(
          within(group).getByRole("button", { name: "Apply execution selection" }),
        );
      }

      beforeEach(async () => {
        saved = null;
        slot = mountSettingsWith(
          makeConfig({
            triggers: {
              todo: [
                makeTrigger({
                  id: "todo-trigger",
                  name: "Plan",
                  prompt: { text: "Plan it", mentions: [] },
                }),
              ],
            },
          }),
          {
            onSave: (config) => {
              saved = config;
            },
          },
        );
        await slot.findByLabelText("To do trigger 1 task type");
      });

      it("defaults the trigger model to the thread defaults", () => {
        const group = slot.getByRole("group", { name: "To do trigger 1 model" });
        expect((within(group).getByLabelText("Model") as HTMLInputElement).value).toBe(
          "gpt-5",
        );
        expect(within(group).queryByRole("button", { name: "Use default model" })).toBeNull();
      });

      describe("when changing the trigger model", () => {
        let group: HTMLElement;

        beforeEach(() => {
          group = slot.getByRole("group", { name: "To do trigger 1 model" });
          changeModel(group);
        });

        it("shows the reset to default action", () => {
          expect(
            within(group).getByRole("button", { name: "Use default model" }),
          ).toBeTruthy();
        });

        it("saves the model override", async () => {
          fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
          await waitFor(() => expect(saved).not.toBeNull());

          expect(saved!.triggers.todo[0]?.model).toEqual({
            providerId: "opencode",
            model: "gpt-5-mini",
            reasoningLevel: "low",
            serviceTier: "default",
          });
        });

        it("omits the model after resetting to the default", async () => {
          fireEvent.click(within(group).getByRole("button", { name: "Use default model" }));
          fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
          await waitFor(() => expect(saved).not.toBeNull());

          expect(saved!.triggers.todo[0]).not.toHaveProperty("model");
        });
      });

    });

    describe("trigger model without global thread defaults", () => {
      let saved: ThinFactoryConfig | null;

      beforeEach(async () => {
        saved = null;
        const slot = mountSettingsWith(
          makeConfig({
            defaults: { providerId: "", model: "" },
            enabledStatuses: ["backlog"],
          }),
          {
            onSave: (config) => {
              saved = config;
            },
          },
        );
        await slot.findByText("Triggers");
        fireEvent.click(slot.getByRole("button", { name: "Add trigger for Backlog" }));
        await slot.findByLabelText("Backlog trigger 1 prompt");
        fireEvent.change(slot.getByLabelText("Backlog trigger 1 prompt"), {
          target: { value: "Do the work" },
        });
        const group = slot.getByRole("group", { name: "Backlog trigger 1 model" });
        fireEvent.change(within(group).getByLabelText("Provider ID"), {
          target: { value: "opencode" },
        });
        fireEvent.change(within(group).getByLabelText("Model"), {
          target: { value: "gpt-5-mini" },
        });
        fireEvent.change(within(group).getByLabelText("Reasoning level"), {
          target: { value: "low" },
        });
        fireEvent.change(within(group).getByLabelText("Service tier"), {
          target: { value: "default" },
        });
        fireEvent.click(
          within(group).getByRole("button", { name: "Apply execution selection" }),
        );
        fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        await waitFor(() => expect(saved).not.toBeNull());
      });

      it("saves the trigger's model override", () => {
        expect(saved!.triggers.backlog[0]?.model).toEqual({
          providerId: "opencode",
          model: "gpt-5-mini",
          reasoningLevel: "low",
          serviceTier: "default",
        });
      });
    });

    describe("saving an edited trigger", () => {
      let saved: ThinFactoryConfig | null;

      beforeEach(async () => {
        saved = null;
        const slot = mountSettingsWith(
          makeConfig({
            triggers: {
              done: [
                makeTrigger({
                  id: "done-trigger",
                  name: "Done check",
                  prompt: { text: "Verify it", mentions: [] },
                }),
              ],
            },
          }),
          {
            onSave: (config) => {
              saved = config;
            },
          },
        );
        await slot.findByRole("button", { name: "Add trigger for To do" });
        fireEvent.click(slot.getByRole("button", { name: "Add trigger for To do" }));
        await slot.findByLabelText("To do trigger 1 task type");
        fireEvent.change(slot.getByLabelText("To do trigger 1 task type"), {
          target: { value: "bug" },
        });
        fireEvent.change(slot.getByLabelText("To do trigger 1 environment"), {
          target: { value: "project-checkout" },
        });
        fireEvent.change(slot.getByLabelText("To do trigger 1 thread mode"), {
          target: { value: "build" },
        });
        fireEvent.change(slot.getByLabelText("To do trigger 1 name"), {
          target: { value: "Triage" },
        });
        fireEvent.click(
          slot.getByRole("checkbox", {
            name: "To do trigger 1 only create a thread on first entry",
          }),
        );
        fireEvent.change(slot.getByLabelText("To do trigger 1 prompt"), {
          target: { value: "Check the issue" },
        });
        fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        await waitFor(() => expect(saved).not.toBeNull());
      });

      it("saves trigger type, environment, thread mode, name, and first-entry flag", () => {
        expect(saved!.triggers.todo[0]).toMatchObject({
          name: "Triage",
          taskType: "bug",
          environment: "project-checkout",
          mode: "build",
          firstEntryOnly: false,
        });
      });

      it("saves the edited prompt text", () => {
        expect(saved!.triggers.todo[0]!.prompt.text).toBe("Check the issue");
      });
    });

    describe("saving an Any task type trigger", () => {
      let saved: ThinFactoryConfig | null;

      beforeEach(async () => {
        saved = null;
        const slot = mountSettingsWith(makeConfig(), {
          onSave: (config) => {
            saved = config;
          },
        });
        await slot.findByRole("button", { name: "Add trigger for To do" });
        fireEvent.click(slot.getByRole("button", { name: "Add trigger for To do" }));
        await slot.findByLabelText("To do trigger 1 task type");
        fireEvent.change(slot.getByLabelText("To do trigger 1 task type"), {
          target: { value: "any" },
        });
        fireEvent.change(slot.getByLabelText("To do trigger 1 prompt"), {
          target: { value: "Review any task" },
        });
        fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        await waitFor(() => expect(saved).not.toBeNull());
      });

      it("saves Any as the trigger task type", () => {
        expect(saved!.triggers.todo[0]).toMatchObject({
          taskType: "any",
          prompt: { text: "Review any task" },
        });
      });
    });

    describe("with an existing Any task type trigger", () => {
      let slot: RenderedSlot;

      beforeEach(async () => {
        slot = mountSettingsWith(
          makeConfig({
            triggers: {
              todo: [
                makeTrigger({
                  id: "any-trigger",
                  name: "Any review",
                  taskType: "any",
                  prompt: { text: "Review any task", mentions: [] },
                }),
              ],
            },
          }),
        );
        await slot.findByLabelText("To do trigger 1 task type");
      });

      it("loads the Any trigger task type", () => {
        const taskType = slot.getByLabelText("To do trigger 1 task type") as HTMLSelectElement;
        expect(taskType.value).toBe("any");
      });
    });

    describe("skill mentions", () => {
      let slot: RenderedSlot;
      let prompt: HTMLTextAreaElement;
      let saved: ThinFactoryConfig | null;

      beforeEach(async () => {
        saved = null;
        slot = mountSettingsWith(makeConfig(), {
          skills: [
            makeSkill("plan-the-work", "project", "Plan the work"),
            makeSkill("review", "user", null),
          ],
          onSave: (config) => {
            saved = config;
          },
        });
        await slot.findByText("Triggers");
        fireEvent.click(slot.getByRole("button", { name: "Add trigger for To do" }));
        prompt = (await slot.findByLabelText("To do trigger 1 prompt")) as HTMLTextAreaElement;
      });

      describe("skill suggestions", () => {
        it("removes the separate skill select", () => {
          expect(slot.queryByLabelText("Add skill to To do trigger 1")).toBeNull();
        });

        it("filters skills using the typed slash query", async () => {
          fireEvent.change(prompt, { target: { value: "Check /plan" } });

          expect(await slot.findByRole("option", { name: /\/plan-the-work/ })).toBeTruthy();
          expect(slot.queryByRole("option", { name: /\/review/ })).toBeNull();
        });

        it("selects the highlighted skill with the keyboard", async () => {
          fireEvent.change(prompt, { target: { value: "Check /" } });
          await slot.findByRole("listbox", { name: "Skill suggestions" });

          fireEvent.keyDown(prompt, { key: "ArrowDown" });
          fireEvent.keyDown(prompt, { key: "Enter" });

          await slot.findByRole("button", { name: "Remove skill review" });
          expect(prompt.value).toBe("Check /review ");
        });

        it("dismisses suggestions with Escape", async () => {
          fireEvent.change(prompt, { target: { value: "Check /" } });
          await slot.findByRole("listbox", { name: "Skill suggestions" });

          fireEvent.keyDown(prompt, { key: "Escape" });

          expect(slot.queryByRole("listbox", { name: "Skill suggestions" })).toBeNull();
        });
      });

      describe("when a skill is selected", () => {
        beforeEach(async () => {
          fireEvent.change(prompt, { target: { value: "Check the issue /plan" } });
          const option = await slot.findByRole("option", { name: /\/plan-the-work/ });
          fireEvent.pointerDown(option);
          await slot.findByRole("button", { name: "Remove skill plan-the-work" });
        });

        it("replaces the typed query with the skill mention", () => {
          expect(prompt.value).toBe("Check the issue /plan-the-work ");
        });

        it("shows a remove control for the inserted skill", () => {
          expect(slot.getByRole("button", { name: "Remove skill plan-the-work" })).toBeTruthy();
        });

        describe("when surrounding text is edited", () => {
          beforeEach(() => {
            fireEvent.change(prompt, { target: { value: `Please ${prompt.value}` } });
          });

          it("keeps the skill mention after editing the text", () => {
            expect(slot.getByRole("button", { name: "Remove skill plan-the-work" })).toBeTruthy();
          });

          describe("when saving", () => {
            beforeEach(async () => {
              fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
              await waitFor(() => expect(saved).not.toBeNull());
            });

            it("saves the shifted mention range", () => {
              const trigger = saved!.triggers.todo[0]!;
              expect(trigger.prompt.text.startsWith("Please ")).toBe(true);
              expect(trigger.prompt.mentions).toHaveLength(1);
              const mention = trigger.prompt.mentions[0]!;
              expect(trigger.prompt.text.slice(mention.start, mention.end)).toBe("/plan-the-work");
            });

            it("saves the mention resource metadata", () => {
              const trigger = saved!.triggers.todo[0]!;
              expect(trigger.prompt.mentions[0]!.resource).toEqual({
                kind: "command",
                source: "skill",
                trigger: "/",
                name: "plan-the-work",
                origin: "project",
                label: "plan-the-work",
                argumentHint: null,
              });
            });
          });
        });
      });

      describe("when selecting immediately before a newline", () => {
        beforeEach(async () => {
          const caret = "Check /plan".length;
          fireEvent.change(prompt, {
            target: { value: "Check /plan\nnext", selectionStart: caret, selectionEnd: caret },
          });
          const option = await slot.findByRole("option", { name: /\/plan-the-work/ });
          fireEvent.pointerDown(option);
          await slot.findByRole("button", { name: "Remove skill plan-the-work" });
          await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
          });
        });

        it("keeps suggestions closed", () => {
          expect(slot.queryByRole("listbox", { name: "Skill suggestions" })).toBeNull();
        });

        it("restores the caret to the end of the mention", () => {
          expect(prompt.selectionStart).toBe("Check /plan-the-work".length);
          expect(prompt.selectionEnd).toBe("Check /plan-the-work".length);
        });

        it("preserves the following newline", () => {
          expect(prompt.value).toBe("Check /plan-the-work\nnext");
        });
      });
    });

    describe("save validation", () => {
      let slot: RenderedSlot;
      let saveCount: number;

      beforeEach(() => {
        saveCount = 0;
      });

      describe("with an empty trigger prompt", () => {
        beforeEach(async () => {
          slot = mountSettingsWith(
            makeConfig({
              defaults: { providerId: "", model: "" },
              enabledStatuses: ["backlog"],
            }),
            {
              onSave: () => {
                saveCount += 1;
              },
            },
          );
          await slot.findByText("Triggers");
          fireEvent.click(slot.getByRole("button", { name: "Add trigger for Backlog" }));
          fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        });

        it("shows the empty prompt error", async () => {
          expect(
            await slot.findByText(/Fill in or remove empty trigger prompts before saving/),
          ).toBeTruthy();
        });

        it("does not save the config", () => {
          expect(saveCount).toBe(0);
        });
      });

      describe("with an enabled trigger but no default model", () => {
        beforeEach(async () => {
          slot = mountSettingsWith(
            makeConfig({
              defaults: { providerId: "", model: "" },
              enabledStatuses: ["backlog"],
            }),
            {
              onSave: () => {
                saveCount += 1;
              },
            },
          );
          await slot.findByText("Triggers");
          fireEvent.click(slot.getByRole("button", { name: "Add trigger for Backlog" }));
          fireEvent.change(slot.getByLabelText("Backlog trigger 1 prompt"), {
            target: { value: "Do the work" },
          });
          fireEvent.click(slot.getByRole("button", { name: "Save settings" }));
        });

        it("shows the missing defaults error", async () => {
          expect(
            await slot.findByText(/Choose a default provider and model before saving triggers/),
          ).toBeTruthy();
        });

        it("does not save the config", () => {
          expect(saveCount).toBe(0);
        });
      });
    });
  });
});
