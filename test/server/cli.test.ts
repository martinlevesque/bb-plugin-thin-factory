import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerThinFactoryCli } from "../../server/cli";
import { openStore } from "../../server/store";
import {
  type BoardProject,
  type BoardRun,
  type MutationResult,
  type PromptDraft,
  type TaskDetail,
  type TaskSummary,
  type ThinFactoryConfig,
} from "../../shared/model";
import {
  makeBbProject,
  makeConfig,
  makeModelSelection,
  makeProject,
  makeTask,
  makeTrigger,
} from "../fixtures";
import {
  cleanupHosts,
  setup,
  type CoreTestContext,
  type SetupOptions,
} from "./thin-factory-harness";

const DUPLICATE_LINK_ERROR =
  "This BB project has multiple linked Tasks projects: Darkknight (DAR), Default (DEF). Unlink all but one in Tasks.";

interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface CliErrorBody {
  ok: false;
  error: { code: string; message: string; hint?: string };
}

async function setupCli(options: SetupOptions = {}): Promise<CoreTestContext> {
  const ctx = await setup(options);
  registerThinFactoryCli(ctx.host.bb, ctx.core);
  return ctx;
}

async function cli(
  ctx: CoreTestContext,
  argv: string[],
  cliCtx?: { projectId?: string; threadId?: string },
): Promise<CliResult> {
  return ctx.host.harness.behavior.runCli(argv, cliCtx);
}

async function cliJson<T>(
  ctx: CoreTestContext,
  argv: string[],
  cliCtx?: { projectId?: string; threadId?: string },
): Promise<T> {
  const result = await cli(ctx, argv, cliCtx);
  expect(result.exitCode, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as T;
}

function expectCliError(result: CliResult): CliErrorBody["error"] {
  expect(result.exitCode).toBe(1);
  const body = JSON.parse(result.stdout) as CliErrorBody;
  expect(body.ok).toBe(false);
  expect(result.stderr).not.toBe("");
  return body.error;
}

function makeMentionedPrompt(text = "Fix checkout\nRead /review and @thread:thr_source"): PromptDraft {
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

function archiveTask(ctx: CoreTestContext, taskId: string): void {
  openStore(ctx.host.bb).archiveTask(taskId, 123);
}

function makeDuplicateLinkedProjects() {
  return [
    makeProject({ name: "Darkknight", prefix: "DAR" }),
    makeProject({ id: "tp_2", name: "Default", prefix: "DEF" }),
  ];
}

afterEach(async () => {
  await cleanupHosts();
});

describe("CLI help and usage", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli();
  });

  it("renders full top-level help with every command", async () => {
    const result = await cli(ctx, ["--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("bb thin-factory projects");
    expect(result.stdout).toContain("bb thin-factory list");
    expect(result.stdout).toContain("bb thin-factory show");
    expect(result.stdout).toContain("bb thin-factory runs");
    expect(result.stdout).toContain("bb thin-factory config get");
    expect(result.stdout).toContain("bb thin-factory create");
    expect(result.stdout).toContain("bb thin-factory move");
    expect(result.stdout).toContain("bb thin-factory edit");
    expect(result.stdout).toContain("bb thin-factory set-type");
    expect(result.stdout).toContain("bb thin-factory run");
    expect(result.stdout).toContain("bb thin-factory retry");
    expect(result.stdout).toContain("bb thin-factory unarchive");
  });

  it("documents create defaults, limits, constraints, and stdin prompts", async () => {
    const result = await cli(ctx, ["create", "--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("--prompt-stdin");
    expect(result.stdout).toContain("default: backlog");
    expect(result.stdout).toContain("default: task");
    expect(result.stdout).toContain("At most one of:");
    expect(result.stdout).toContain("--trigger");
    expect(result.stdout).toContain("--no-triggers");
  });

  it("returns a JSON error envelope for a missing command", async () => {
    const result = await cli(ctx, ["--json"]);
    expect(expectCliError(result).code).toBe("missing_command");
  });

  it("reports missing required options in the JSON error envelope", async () => {
    const result = await cli(ctx, ["create", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("missing_required");
    expect(error.message).toContain("--prompt");
  });

  it("suggests the nearest option for an unknown option", async () => {
    const result = await cli(ctx, [
      "list",
      "--project",
      "proj_1",
      "--statuz",
      "todo",
      "--json",
    ]);
    const error = expectCliError(result);
    expect(error.code).toBe("unknown_option");
    expect(error.hint).toContain("--status");
  });

  it("rejects list limits outside 1-500", async () => {
    const result = await cli(ctx, [
      "list",
      "--project",
      "proj_1",
      "--limit",
      "501",
      "--json",
    ]);
    const error = expectCliError(result);
    expect(error.code).toBe("invalid_value");
    expect(error.message).toContain("between 1 and 500");
  });

  it("rejects runs limits outside 1-200", async () => {
    const result = await cli(ctx, ["runs", "--limit", "201", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("invalid_value");
    expect(error.message).toContain("between 1 and 200");
  });
});

describe("projects", () => {
  describe("with a linked Tasks tracker", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setupCli({ tasks: [makeTask()] });
    });

    it("lists BB projects with tracker links as JSON", async () => {
      const body = await cliJson<{ projects: BoardProject[] }>(ctx, [
        "projects",
        "--json",
      ]);
      expect(body.projects).toEqual([
        {
          id: "proj_1",
          name: "Thin Tracker",
          prefix: "TFT",
          tasksProjectId: "tp_1",
          conflictingTasksProjects: [],
        },
      ]);
    });

    it("prints project fields in human output", async () => {
      const result = await cli(ctx, ["projects"]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("proj_1");
      expect(result.stdout).toContain("Thin Tracker");
      expect(result.stdout).toContain("prefix=TFT");
      expect(result.stdout).toContain("tasksProjectId=tp_1");
    });
  });

  describe("with conflicting Tasks trackers", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setupCli({ projects: makeDuplicateLinkedProjects() });
    });

    it("lists conflicting trackers on the project", async () => {
      const body = await cliJson<{ projects: BoardProject[] }>(ctx, [
        "projects",
        "--json",
      ]);
      expect(body.projects[0]).toMatchObject({
        prefix: null,
        tasksProjectId: null,
        conflictingTasksProjects: ["Darkknight (DAR)", "Default (DEF)"],
      });
    });

    it("mentions conflicts in human output", async () => {
      const result = await cli(ctx, ["projects"]);
      expect(result.stdout).toContain("conflicting=Darkknight (DAR); Default (DEF)");
    });
  });

  describe("with an unlinked BB project", () => {
    let ctx: CoreTestContext;

    beforeEach(async () => {
      ctx = await setupCli({ projects: [] });
    });

    it("shows null tracker fields", async () => {
      const body = await cliJson<{ projects: BoardProject[] }>(ctx, [
        "projects",
        "--json",
      ]);
      expect(body.projects[0]).toMatchObject({
        id: "proj_1",
        prefix: null,
        tasksProjectId: null,
      });
    });
  });
});

describe("list", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      config: makeConfig(),
      tasks: [
        makeTask({ id: "task_1", key: "TFT-1", title: "Fix login", status: "todo" }),
        makeTask({
          id: "task_2",
          key: "TFT-2",
          number: 2,
          title: "Fix signup",
          status: "in_progress",
        }),
        makeTask({
          id: "task_3",
          key: "TFT-3",
          number: 3,
          title: "Old work",
          status: "done",
        }),
      ],
    });
    await ctx.core.setTaskType({ taskId: "task_2", taskType: "bug" });
    await ctx.core.setTaskType({ taskId: "task_3", taskType: "research" });
    archiveTask(ctx, "task_3");
  });

  it("lists active non-archived tasks by default", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
      "list",
      "--project",
      "proj_1",
      "--json",
    ]);
    expect(body.tasks.map((task) => task.key)).toEqual(["TFT-1", "TFT-2"]);
    expect(body.tasks.every((task) => !task.archived)).toBe(true);
    expect(body.tasks[0]).toMatchObject({
      projectId: "proj_1",
      tasksProjectId: "tp_1",
      runs: [],
    });
  });

  it("lists only archived tasks with --archived", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
      "list",
      "--project",
      "proj_1",
      "--archived",
      "--json",
    ]);
    expect(body.tasks.map((task) => task.key)).toEqual(["TFT-3"]);
    expect(body.tasks[0]!.archived).toBe(true);
  });

  it("filters by repeated task statuses", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
      "list",
      "--project",
      "proj_1",
      "--status",
      "todo",
      "--status",
      "in_progress",
      "--json",
    ]);
    expect(body.tasks.map((task) => task.key)).toEqual(["TFT-1", "TFT-2"]);
  });

  it("filters by repeated task types", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
      "list",
      "--project",
      "proj_1",
      "--type",
      "bug",
      "--type",
      "task",
      "--json",
    ]);
    expect(body.tasks.map((task) => task.key)).toEqual(["TFT-1", "TFT-2"]);
  });

  it("applies --limit after filters", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
      "list",
      "--project",
      "proj_1",
      "--status",
      "todo",
      "--limit",
      "1",
      "--json",
    ]);
    expect(body.tasks.map((task) => task.key)).toEqual(["TFT-1"]);
  });

  it("resolves the project by id, name, or prefix", async () => {
    for (const project of ["proj_1", "Thin Tracker", "tft"]) {
      const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
        "list",
        "--project",
        project,
        "--json",
      ]);
      expect(body.tasks.map((task) => task.key)).toEqual(["TFT-1", "TFT-2"]);
    }
  });

  it("defaults the project to ctx.projectId when --project is omitted", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(
      ctx,
      ["list", "--json"],
      { projectId: "proj_1", threadId: "thr_1" },
    );
    expect(body.tasks.map((task) => task.key)).toEqual(["TFT-1", "TFT-2"]);
  });

  it("requires --project outside a thread and hints at projects", async () => {
    const result = await cli(ctx, ["list", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("project_required");
    expect(error.hint).toContain("bb thin-factory projects");
  });

  it("prints concise task rows with the latest run state", async () => {
    await ctx.core.runTask({
      taskId: "task_1",
      prompt: { text: "Run it", mentions: [] },
    });
    const result = await cli(ctx, ["list", "--project", "proj_1"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("TFT-1  todo  task  Fix login  latest=done");
    expect(result.stdout).toContain("TFT-2  in_progress  bug  Fix signup  latest=-");
  });

  it("includes only the latest run in each list row", async () => {
    const first = await ctx.core.runTask({
      taskId: "task_1",
      prompt: { text: "First run", mentions: [] },
    });
    const second = await ctx.core.runTask({
      taskId: "task_1",
      prompt: { text: "Second run", mentions: [] },
    });
    const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
      "list",
      "--project",
      "proj_1",
      "--json",
    ]);
    expect(first.runs[0]!.id).not.toBe(second.runs[0]!.id);
    expect(body.tasks[0]!.runs).toHaveLength(1);
    expect(body.tasks[0]!.runs[0]!.id).toBe(second.runs[0]!.id);
  });
});

describe("list limits", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    const tasks = Array.from({ length: 105 }, (_, index) =>
      makeTask({
        id: `task_${index + 1}`,
        number: index + 1,
        key: `TFT-${index + 1}`,
        title: `Task ${index + 1}`,
        position: index + 1,
      }),
    );
    ctx = await setupCli({ tasks });
  });

  it("defaults to 100 tasks", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
      "list",
      "--project",
      "proj_1",
      "--json",
    ]);
    expect(body.tasks).toHaveLength(100);
  });

  it("includes archived tasks in the active limit only when requested", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(ctx, [
      "list",
      "--project",
      "proj_1",
      "--archived",
      "--limit",
      "3",
      "--json",
    ]);
    expect(body.tasks).toHaveLength(0);
  });
});

describe("project selection", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      bbProjects: [
        makeBbProject(),
        makeBbProject({ id: "proj_2", name: "Payments" }),
      ],
      projects: [
        makeProject(),
        makeProject({
          id: "tp_2",
          name: "Payments",
          prefix: "PAY",
          linkedBbProjectId: "proj_2",
        }),
      ],
      tasks: [
        makeTask(),
        makeTask({
          id: "task_2",
          projectId: "tp_2",
          number: 1,
          key: "PAY-1",
          title: "Pay invoice",
        }),
      ],
    });
  });

  it("lets an explicit --project override ctx.projectId", async () => {
    const body = await cliJson<{ tasks: TaskDetail[] }>(
      ctx,
      ["list", "--project", "PAY", "--json"],
      { projectId: "proj_1", threadId: "thr_1" },
    );
    expect(body.tasks.map((task) => task.key)).toEqual(["PAY-1"]);
  });

  it("reports an unknown project with a projects hint", async () => {
    const result = await cli(ctx, ["list", "--project", "missing", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("project_not_found");
    expect(error.hint).toContain("bb thin-factory projects");
  });

  it("reports ambiguous project references with candidates", async () => {
    const ambiguous = await setupCli({
      bbProjects: [
        makeBbProject(),
        makeBbProject({ id: "proj_2", name: "Thin Tracker" }),
      ],
      projects: [
        makeProject(),
        makeProject({
          id: "tp_2",
          name: "Other",
          prefix: "OTH",
          linkedBbProjectId: "proj_2",
        }),
      ],
    });
    const result = await cli(ambiguous, [
      "list",
      "--project",
      "Thin Tracker",
      "--json",
    ]);
    const error = expectCliError(result);
    expect(error.code).toBe("project_ambiguous");
    expect(error.message).toContain("proj_1");
    expect(error.message).toContain("proj_2");
    expect(error.hint).toContain("project id");
  });

  it("rejects listing a project with conflicting trackers", async () => {
    const conflicting = await setupCli({
      projects: makeDuplicateLinkedProjects(),
      tasks: [makeTask()],
    });
    const result = await cli(conflicting, [
      "list",
      "--project",
      "proj_1",
      "--json",
    ]);
    const error = expectCliError(result);
    expect(error.code).toBe("project_tracker_conflict");
    expect(error.message).toBe(DUPLICATE_LINK_ERROR);
    expect(error.hint).toContain("Unlink all but one");
  });
});

describe("show", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      config: makeConfig(),
      tasks: [
        makeTask({
          id: "task_1",
          key: "TFT-1",
          title: "Fix checkout",
          status: "todo",
        }),
      ],
    });
    await ctx.core.editTask({
      taskId: "task_1",
      prompt: makeMentionedPrompt(),
    });
  });

  it("returns task fields, mentions, and runs as JSON", async () => {
    const body = await cliJson<{ task: TaskDetail }>(ctx, [
      "show",
      "tft-1",
      "--json",
    ]);
    expect(body.task).toMatchObject({
      id: "task_1",
      key: "TFT-1",
      title: "Fix checkout",
      status: "todo",
      taskType: "task",
      archived: false,
      projectId: "proj_1",
      tasksProjectId: "tp_1",
      prompt: {
        text: "Fix checkout\nRead /review and @thread:thr_source",
      },
      runs: [],
    });
    expect(body.task.prompt.mentions).toHaveLength(2);
    expect(body.task.prompt.mentions.map((mention) => mention.resource.kind)).toEqual([
      "command",
      "thread",
    ]);
  });

  it("accepts a task id as well as a case-insensitive key", async () => {
    const byId = await cliJson<{ task: TaskDetail }>(ctx, [
      "show",
      "task_1",
      "--json",
    ]);
    expect(byId.task.key).toBe("TFT-1");
  });

  it("prints fields, mentions, and run thread ids in human output", async () => {
    const run = await ctx.core.runTask({
      taskId: "task_1",
      prompt: { text: "Run it", mentions: [] },
    });
    const result = await cli(ctx, ["show", "TFT-1"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Key: TFT-1");
    expect(result.stdout).toContain("Status: todo");
    expect(result.stdout).toContain("Type: task");
    expect(result.stdout).toContain("Archived: no");
    expect(result.stdout).toContain("Mentions: /review (skill review)");
    expect(result.stdout).toContain(
      `${run.runs[0]!.id} state=done trigger=Run it thread=thr_1 error=-`,
    );
  });

  it("includes archived state", async () => {
    archiveTask(ctx, "task_1");
    const body = await cliJson<{ task: TaskDetail }>(ctx, [
      "show",
      "TFT-1",
      "--json",
    ]);
    expect(body.task.archived).toBe(true);
  });

  it("reports unknown tasks as task_not_found", async () => {
    const result = await cli(ctx, ["show", "TFT-999", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("task_not_found");
    expect(error.hint).toContain("bb thin-factory list");
  });

  it("reports ambiguous task keys with candidates", async () => {
    const ambiguous = await setupCli({
      tasks: [
        makeTask({ id: "task_1", key: "TFT-1" }),
        makeTask({ id: "task_2", key: "TFT-1", number: 1 }),
      ],
    });
    const result = await cli(ambiguous, ["show", "TFT-1", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("task_ambiguous");
    expect(error.message).toContain("task_1");
    expect(error.message).toContain("task_2");
  });

  it("limits recent runs to 20", async () => {
    const store = openStore(ctx.host.bb);
    const task = ctx.tasks[0]!;
    for (let index = 0; index < 21; index += 1) {
      store.createPendingRun({
        bbProjectId: "proj_1",
        task,
        trigger: makeTrigger({
          id: `run_${index}`,
          name: `Run ${index}`,
          prompt: { text: `Run ${index}`, mentions: [] },
        }),
        defaults: makeConfig().defaults,
        statusEntryId: `entry_${index}`,
        now: 100 + index,
      });
    }
    const body = await cliJson<{ task: TaskDetail }>(ctx, [
      "show",
      "TFT-1",
      "--json",
    ]);
    expect(body.task.runs).toHaveLength(20);
  });
});

describe("runs", () => {
  let ctx: CoreTestContext;
  let doneRun: BoardRun;
  let failedRun: BoardRun;
  let pendingRun: BoardRun;

  beforeEach(async () => {
    let clock = 1000;
    ctx = await setupCli({
      config: makeConfig(),
      tasks: [
        makeTask({ id: "task_1", key: "TFT-1", title: "Fix login", status: "todo" }),
        makeTask({
          id: "task_2",
          key: "TFT-2",
          number: 2,
          title: "Fix signup",
          status: "todo",
        }),
      ],
      now: () => {
        clock += 10;
        return clock;
      },
    });
    pendingRun = openStore(ctx.host.bb).createPendingRun({
      bbProjectId: "proj_1",
      task: ctx.tasks[0]!,
      trigger: makeTrigger({
        id: "manual_1",
        name: "Manual",
        prompt: { text: "Pending run", mentions: [] },
      }),
      defaults: makeConfig().defaults,
      statusEntryId: "entry_1",
      now: 900,
    });
    const done = await ctx.core.runTask({
      taskId: "task_1",
      prompt: { text: "Run one", mentions: [] },
    });
    doneRun = done.runs[0]!;
    ctx.control.failSpawn = () => new Error("spawn failed");
    const failed = await ctx.core.runTask({
      taskId: "task_2",
      prompt: { text: "Run two", mentions: [] },
    });
    failedRun = failed.runs[0]!;
    ctx.control.failSpawn = null;
  });

  it("lists recent runs newest first as JSON", async () => {
    const body = await cliJson<{ runs: BoardRun[] }>(ctx, ["runs", "--json"]);
    expect(body.runs.map((run) => run.id)).toEqual([
      failedRun.id,
      doneRun.id,
      pendingRun.id,
    ]);
    expect(body.runs[0]).toMatchObject({
      state: "failed",
      error: "spawn failed",
      triggerName: "Run two",
      threadId: null,
    });
  });

  it("filters runs by task key or id", async () => {
    const body = await cliJson<{ runs: BoardRun[] }>(ctx, [
      "runs",
      "tft-1",
      "--json",
    ]);
    expect(body.runs.map((run) => run.id)).toEqual([doneRun.id, pendingRun.id]);
  });

  it("filters runs by repeated states", async () => {
    const body = await cliJson<{ runs: BoardRun[] }>(ctx, [
      "runs",
      "--state",
      "failed",
      "--state",
      "pending",
      "--json",
    ]);
    expect(body.runs.map((run) => run.id)).toEqual([failedRun.id, pendingRun.id]);
  });

  it("applies a limit to recent runs", async () => {
    const body = await cliJson<{ runs: BoardRun[] }>(ctx, [
      "runs",
      "--limit",
      "2",
      "--json",
    ]);
    expect(body.runs.map((run) => run.id)).toEqual([failedRun.id, doneRun.id]);
  });

  it("prints run fields including thread ids and errors", async () => {
    const result = await cli(ctx, ["runs"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      `${doneRun.id}  TFT-1  done  trigger=Run one  thread=thr_1  error=-`,
    );
    expect(result.stdout).toContain(
      `${failedRun.id}  TFT-2  failed  trigger=Run two  thread=-  error=spawn failed`,
    );
  });

  it("reports unknown task filters as task_not_found", async () => {
    const result = await cli(ctx, ["runs", "missing", "--json"]);
    expect(expectCliError(result).code).toBe("task_not_found");
  });
});

describe("runs limits", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      tasks: [makeTask({ id: "task_1", key: "TFT-1" })],
    });
    const store = openStore(ctx.host.bb);
    const task = ctx.tasks[0]!;
    for (let index = 0; index < 55; index += 1) {
      store.createPendingRun({
        bbProjectId: "proj_1",
        task,
        trigger: makeTrigger({
          id: `limit_${index}`,
          name: `Limit ${index}`,
          prompt: { text: `Run ${index}`, mentions: [] },
        }),
        defaults: makeConfig().defaults,
        statusEntryId: `limit_entry_${index}`,
        now: 100 + index,
      });
    }
  });

  it("defaults to 50 runs", async () => {
    const body = await cliJson<{ runs: BoardRun[] }>(ctx, ["runs", "--json"]);
    expect(body.runs).toHaveLength(50);
  });

  it("returns all 55 runs when the limit allows", async () => {
    const body = await cliJson<{ runs: BoardRun[] }>(ctx, [
      "runs",
      "--limit",
      "200",
      "--json",
    ]);
    expect(body.runs).toHaveLength(55);
  });
});

describe("config get", () => {
  let ctx: CoreTestContext;
  let config: ThinFactoryConfig;

  beforeEach(async () => {
    config = makeConfig({
      defaults: {
        providerId: "opencode",
        model: "gpt-5-mini",
        reasoningLevel: "low",
        serviceTier: "default",
        permissionMode: "accept-edits",
      },
      enabledStatuses: ["backlog", "todo", "in_progress"],
      autoArchiveDays: 7,
      triggers: {
        todo: [
          makeTrigger({
            id: "plan_todo",
            name: "Plan it",
            environment: "project-checkout",
            mode: "build",
          }),
        ],
      },
    });
    ctx = await setupCli({ config });
  });

  it("returns the read-only configuration as JSON", async () => {
    const body = await cliJson<{ config: ThinFactoryConfig }>(ctx, [
      "config",
      "get",
      "--json",
    ]);
    expect(body.config).toEqual(config);
  });

  it("prints defaults, statuses, archive days, and triggers", async () => {
    const result = await cli(ctx, ["config", "get"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("provider=opencode");
    expect(result.stdout).toContain("model=gpt-5-mini");
    expect(result.stdout).toContain("permissionMode=accept-edits");
    expect(result.stdout).toContain("Enabled statuses: backlog, todo, in_progress");
    expect(result.stdout).toContain("Auto-archive: 7 day(s)");
    expect(result.stdout).toContain("Plan it [plan_todo]");
    expect(result.stdout).toContain("env=project-checkout");
  });
});

describe("create", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      config: makeConfig({
        triggers: {
          backlog: [
            makeTrigger({
              id: "b1",
              name: "Backlog plan",
              taskType: "task",
            }),
            makeTrigger({
              id: "b2",
              name: "Any build",
              taskType: "any",
              mode: "build",
              environment: "project-checkout",
              prompt: { text: "Build it", mentions: [] },
            }),
            makeTrigger({
              id: "b3",
              name: "Bug plan",
              taskType: "bug",
              prompt: { text: "Plan the bug", mentions: [] },
            }),
          ],
          todo: [
            makeTrigger({
              id: "t1",
              name: "Todo plan",
              taskType: "task",
              prompt: { text: "Plan todo", mentions: [] },
            }),
          ],
        },
      }),
    });
  });

  it("creates a backlog/task and starts matching ready triggers by default", async () => {
    const body = await cliJson<MutationResult>(
      ctx,
      ["create", "--prompt", "Fix login", "--project", "proj_1", "--json"],
    );
    expect(body.task).toMatchObject({
      key: "TFT-1",
      title: "Fix login",
      status: "backlog",
      taskType: "task",
    });
    expect(body.runs.map((run) => run.triggerId)).toEqual(["b1", "b2"]);
    expect(body.runs.every((run) => run.state === "done")).toBe(true);
    expect(ctx.createInputs[0]).toMatchObject({
      projectId: "tp_1",
      title: "Fix login",
      description: "Fix login",
      status: "backlog",
    });
    expect(ctx.spawnCalls).toHaveLength(2);
  });

  it("uses --status and --type when selecting matching triggers", async () => {
    const body = await cliJson<MutationResult>(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--status",
      "todo",
      "--type",
      "task",
      "--json",
    ]);
    expect(body.task).toMatchObject({ status: "todo", taskType: "task" });
    expect(body.runs.map((run) => run.triggerId)).toEqual(["t1"]);
  });

  it("starts no triggers when a task type has no matching trigger", async () => {
    const body = await cliJson<MutationResult>(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--status",
      "todo",
      "--type",
      "bug",
      "--json",
    ]);
    expect(body.runs).toEqual([]);
    expect(ctx.spawnCalls).toHaveLength(0);
  });

  it("selects explicit triggers by id or case-insensitive name", async () => {
    const body = await cliJson<MutationResult>(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--trigger",
      "b2",
      "--trigger",
      "backlog plan",
      "--json",
    ]);
    expect(body.runs.map((run) => run.triggerId).sort()).toEqual(["b1", "b2"]);
  });

  it("starts no triggers with --no-triggers", async () => {
    const body = await cliJson<MutationResult>(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--no-triggers",
      "--json",
    ]);
    expect(body.runs).toEqual([]);
    expect(ctx.spawnCalls).toHaveLength(0);
  });

  it("rejects combining --trigger and --no-triggers", async () => {
    const result = await cli(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--trigger",
      "b1",
      "--no-triggers",
      "--json",
    ]);
    expect(expectCliError(result).code).toBe("unexpected_argument");
  });

  it("reports an unknown trigger with available candidates", async () => {
    const result = await cli(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--trigger",
      "missing",
      "--json",
    ]);
    const error = expectCliError(result);
    expect(error.code).toBe("trigger_not_found");
    expect(error.hint).toContain("Backlog plan [b1]");
    expect(ctx.createInputs).toHaveLength(0);
  });

  it("defaults the project to ctx.projectId inside a thread", async () => {
    const body = await cliJson<MutationResult>(
      ctx,
      ["create", "--prompt", "Fix login", "--no-triggers", "--json"],
      { projectId: "proj_1", threadId: "thr_1" },
    );
    expect(body.task.key).toBe("TFT-1");
  });

  it("creates and links a Tasks tracker when the project has none", async () => {
    const unlinked = await setupCli({
      config: makeConfig(),
      projects: [],
    });
    const body = await cliJson<MutationResult>(unlinked, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--json",
    ]);
    expect(body.task.key).toBe("TT-1");
    expect(unlinked.createProjectInputs).toEqual([
      expect.objectContaining({
        name: "Thin Tracker",
        prefix: "TT",
        linkedBbProjectId: "proj_1",
      }),
    ]);
  });

  it("prints concise human output", async () => {
    const result = await cli(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--no-triggers",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Created TFT-1 (backlog, task)");
  });

  it("rejects a blank prompt", async () => {
    const result = await cli(ctx, [
      "create",
      "--prompt",
      "   ",
      "--project",
      "proj_1",
      "--json",
    ]);
    expect(expectCliError(result).code).toBe("invalid_prompt");
  });

  it("rejects a disabled initial status", async () => {
    await ctx.core.saveConfig(makeConfig({ enabledStatuses: ["todo"] }));
    const result = await cli(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--json",
    ]);
    const error = expectCliError(result);
    expect(error.code).toBe("status_disabled");
    expect(error.hint).toContain("Enable the status");
  });

  it("auto-selects matching triggers with ready model overrides when defaults are not ready", async () => {
    const notReady = await setupCli({
      config: makeConfig({
        defaults: { providerId: "", model: "" },
        triggers: {
          backlog: [
            makeTrigger({
              id: "ready_override",
              name: "Ready override",
              model: makeModelSelection(),
            }),
          ],
        },
      }),
      projects: [makeProject()],
    });
    const body = await cliJson<MutationResult>(notReady, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--json",
    ]);
    expect(body.runs.map((run) => run.triggerId)).toEqual(["ready_override"]);
  });

  it("maps Tasks unavailable to tasks_unavailable", async () => {
    ctx.control.failListProjects = Object.assign(new Error("Tasks plugin not running"), {
      code: "plugin_not_found",
    });
    const result = await cli(ctx, [
      "create",
      "--prompt",
      "Fix login",
      "--project",
      "proj_1",
      "--json",
    ]);
    const error = expectCliError(result);
    expect(error.code).toBe("tasks_unavailable");
    expect(error.hint).toContain("bb plugin install tasks");
  });
});

describe("move", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      config: makeConfig({
        triggers: {
          in_progress: [
            makeTrigger({
              id: "ip1",
              name: "Plan in progress",
              prompt: { text: "Plan it", mentions: [] },
            }),
          ],
        },
      }),
      tasks: [
        makeTask({
          id: "task_1",
          key: "TFT-1",
          title: "Fix login",
          status: "todo",
        }),
      ],
    });
  });

  it("moves the task and fires configured triggers as JSON", async () => {
    const body = await cliJson<MutationResult>(ctx, [
      "move",
      "TFT-1",
      "--status",
      "in_progress",
      "--json",
    ]);
    expect(body.task).toMatchObject({ key: "TFT-1", status: "in_progress" });
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0]).toMatchObject({
      triggerId: "ip1",
      state: "done",
      threadId: "thr_1",
    });
    expect(ctx.tasks[0]!.status).toBe("in_progress");
    expect(ctx.spawnCalls).toHaveLength(1);
  });

  it("emits a board-changed realtime signal", async () => {
    await cli(ctx, ["move", "TFT-1", "--status", "in_progress"]);
    expect(
      ctx.host.harness.inspection.realtimeSignals.some(
        (signal) => signal.channel === "board-changed",
      ),
    ).toBe(true);
  });

  it("prints the moved status and run thread ids", async () => {
    const result = await cli(ctx, ["move", "TFT-1", "--status", "in_progress"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Moved TFT-1 to in_progress");
    expect(result.stdout).toContain("done thread=thr_1");
  });

  it("updates the status without firing triggers for a disabled status", async () => {
    await ctx.core.saveConfig(
      makeConfig({
        enabledStatuses: ["backlog", "todo"],
        triggers: {
          in_progress: [
            makeTrigger({
              id: "disabled_trigger",
              name: "Disabled",
              model: makeModelSelection(),
              prompt: { text: "", mentions: [] },
            }),
          ],
        },
      }),
    );
    const body = await cliJson<MutationResult>(ctx, [
      "move",
      "TFT-1",
      "--status",
      "in_progress",
      "--json",
    ]);
    expect(body.task.status).toBe("in_progress");
    expect(body.runs).toEqual([]);
  });

  it("reports unknown tasks as task_not_found", async () => {
    const result = await cli(ctx, [
      "move",
      "missing",
      "--status",
      "in_progress",
      "--json",
    ]);
    expect(expectCliError(result).code).toBe("task_not_found");
  });
});

describe("edit", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      tasks: [
        makeTask({
          id: "task_1",
          key: "TFT-1",
          title: "Fix checkout",
          description: "Fix checkout",
        }),
      ],
    });
    await ctx.core.editTask({
      taskId: "task_1",
      prompt: makeMentionedPrompt(),
    });
  });

  it("updates the title and prompt while preserving remaining mentions", async () => {
    const body = await cliJson<{ task: TaskSummary }>(ctx, [
      "edit",
      "TFT-1",
      "--prompt",
      "New title\nKeep /review",
      "--json",
    ]);
    expect(body.task).toMatchObject({ key: "TFT-1", title: "New title" });
    const detail = await ctx.core.getTaskDetail("task_1");
    expect(detail.prompt.text).toBe("New title\nKeep /review");
    expect(detail.prompt.mentions).toHaveLength(1);
    expect(detail.prompt.mentions[0]!.resource).toMatchObject({
      kind: "command",
      name: "review",
    });
    expect(ctx.tasks[0]).toMatchObject({
      title: "New title",
      description: "New title\nKeep /review",
    });
  });

  it("keeps both skill and thread mentions when their tokens remain", async () => {
    await cliJson<{ task: TaskSummary }>(ctx, [
      "edit",
      "TFT-1",
      "--prompt",
      "New title\nRead /review and @thread:thr_source",
      "--json",
    ]);
    const detail = await ctx.core.getTaskDetail("task_1");
    expect(detail.prompt.mentions).toHaveLength(2);
    expect(detail.prompt.mentions.map((mention) => mention.resource.kind)).toEqual([
      "command",
      "thread",
    ]);
  });

  it("prints concise human output", async () => {
    const result = await cli(ctx, [
      "edit",
      "TFT-1",
      "--prompt",
      "New title",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Updated TFT-1");
  });

  it("rejects a blank prompt", async () => {
    const result = await cli(ctx, [
      "edit",
      "TFT-1",
      "--prompt",
      "   ",
      "--json",
    ]);
    expect(expectCliError(result).code).toBe("invalid_prompt");
  });
});

describe("set-type", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      tasks: [makeTask({ id: "task_1", key: "TFT-1", status: "todo" })],
    });
  });

  it("sets a concrete task type as JSON", async () => {
    const body = await cliJson<{ task: TaskSummary }>(ctx, [
      "set-type",
      "TFT-1",
      "--type",
      "bug",
      "--json",
    ]);
    expect(body.task.taskType).toBe("bug");
    expect((await ctx.core.getTaskDetail("task_1")).taskType).toBe("bug");
  });

  it("prints the updated type in human output", async () => {
    const result = await cli(ctx, ["set-type", "TFT-1", "--type", "research"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Set TFT-1 type to research");
  });

  it("rejects the any task type", async () => {
    const result = await cli(ctx, [
      "set-type",
      "TFT-1",
      "--type",
      "any",
      "--json",
    ]);
    expect(expectCliError(result).code).toBe("invalid_value");
  });
});

describe("run", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      config: makeConfig(),
      tasks: [
        makeTask({
          id: "task_1",
          key: "TFT-1",
          title: "Fix checkout",
          description: "Repair checkout",
          status: "todo",
        }),
      ],
    });
    await ctx.core.editTask({
      taskId: "task_1",
      prompt: makeMentionedPrompt("Fix checkout\nFollow /review and @thread:thr_source"),
    });
  });

  it("defaults the prompt to the task prompt and environment to worktree", async () => {
    const body = await cliJson<MutationResult>(ctx, [
      "run",
      "TFT-1",
      "--json",
    ]);
    expect(body.task.key).toBe("TFT-1");
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0]).toMatchObject({ state: "done", threadId: "thr_1" });
    expect(ctx.spawnCalls).toHaveLength(1);
    expect(ctx.spawnCalls[0]).toMatchObject({
      environment: {
        workspace: { type: "managed-worktree" },
      },
    });
    const input = ctx.spawnCalls[0]!.input as Array<{ text: string }>;
    expect(input[0]!.text).toContain(
      "Fix checkout\nFollow /review and @thread:thr_source",
    );
  });

  it("accepts a custom prompt, name, and project-checkout environment", async () => {
    const body = await cliJson<MutationResult>(ctx, [
      "run",
      "TFT-1",
      "--prompt",
      "Custom run /review",
      "--name",
      "Review run",
      "--environment",
      "project-checkout",
      "--json",
    ]);
    expect(body.runs[0]).toMatchObject({
      triggerName: "Review run",
      state: "done",
    });
    expect(ctx.spawnCalls[0]).toMatchObject({
      environment: {
        workspace: { type: "unmanaged", path: null },
      },
    });
    const input = ctx.spawnCalls[0]!.input as Array<{
      text: string;
      mentions: Array<{ resource: { name?: string } }>;
    }>;
    expect(input[0]!.text).toContain("Custom run /review");
    expect(input[0]!.mentions.some((mention) => mention.resource.name === "review")).toBe(
      true,
    );
  });

  it("prints concise human output with the run thread id", async () => {
    const result = await cli(ctx, ["run", "TFT-1"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Added run to TFT-1");
    expect(result.stdout).toContain("done thread=thr_1");
  });

  it("rejects archived tasks with an unarchive hint", async () => {
    archiveTask(ctx, "task_1");
    const result = await cli(ctx, ["run", "TFT-1", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("task_archived");
    expect(error.hint).toContain("bb thin-factory unarchive");
  });

  it("rejects runs when defaults are not ready", async () => {
    await ctx.core.saveConfig(
      makeConfig({ defaults: { providerId: "", model: "" } }),
    );
    const result = await cli(ctx, ["run", "TFT-1", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("defaults_not_ready");
    expect(error.hint).toContain("Thin Factory settings");
  });

  it("rejects a blank custom prompt", async () => {
    const result = await cli(ctx, [
      "run",
      "TFT-1",
      "--prompt",
      "   ",
      "--json",
    ]);
    expect(expectCliError(result).code).toBe("invalid_prompt");
  });

  it("rejects a run name over 120 characters", async () => {
    const result = await cli(ctx, [
      "run",
      "TFT-1",
      "--name",
      "x".repeat(121),
      "--json",
    ]);
    const error = expectCliError(result);
    expect(error.code).toBe("invalid_value");
    expect(error.message).toContain("120");
  });
});

describe("retry", () => {
  let ctx: CoreTestContext;
  let failedRun: BoardRun;

  beforeEach(async () => {
    ctx = await setupCli({
      config: makeConfig(),
      tasks: [makeTask({ id: "task_1", key: "TFT-1", status: "todo" })],
    });
    ctx.control.failSpawn = () => new Error("spawn failed");
    const result = await ctx.core.runTask({
      taskId: "task_1",
      prompt: { text: "Run it", mentions: [] },
    });
    failedRun = result.runs[0]!;
    ctx.control.failSpawn = null;
  });

  it("retries a failed run as JSON", async () => {
    const body = await cliJson<{ run: BoardRun }>(ctx, [
      "retry",
      failedRun.id,
      "--json",
    ]);
    expect(body.run).toMatchObject({
      id: failedRun.id,
      state: "done",
      threadId: "thr_2",
      error: null,
    });
    expect(ctx.spawnCalls).toHaveLength(2);
  });

  it("retries a pending run", async () => {
    const pending = openStore(ctx.host.bb).createPendingRun({
      bbProjectId: "proj_1",
      task: ctx.tasks[0]!,
      trigger: makeTrigger({
        id: "manual_pending",
        name: "Pending",
        prompt: { text: "Pending run", mentions: [] },
      }),
      defaults: makeConfig().defaults,
      now: 100,
    });
    const body = await cliJson<{ run: BoardRun }>(ctx, [
      "retry",
      pending.id,
      "--json",
    ]);
    expect(body.run).toMatchObject({ id: pending.id, state: "done" });
  });

  it("reports an unknown run id as run_not_found", async () => {
    const result = await cli(ctx, ["retry", "run_missing", "--json"]);
    const error = expectCliError(result);
    expect(error.code).toBe("run_not_found");
    expect(error.hint).toContain("bb thin-factory runs");
  });

  it("prints concise human output", async () => {
    const result = await cli(ctx, ["retry", failedRun.id]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`Retried ${failedRun.id}: done thread=thr_2`);
  });
});

describe("unarchive", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      tasks: [makeTask({ id: "task_1", key: "TFT-1", status: "done" })],
    });
    archiveTask(ctx, "task_1");
  });

  it("restores an archived task as JSON", async () => {
    const body = await cliJson<{ task: TaskSummary }>(ctx, [
      "unarchive",
      "TFT-1",
      "--json",
    ]);
    expect(body.task.key).toBe("TFT-1");
    expect((await ctx.core.getTaskDetail("task_1")).archived).toBe(false);
  });

  it("prints concise human output", async () => {
    const result = await cli(ctx, ["unarchive", "TFT-1"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Unarchived TFT-1");
  });
});

describe("error envelopes", () => {
  let ctx: CoreTestContext;

  beforeEach(async () => {
    ctx = await setupCli({
      tasks: [makeTask()],
    });
  });

  it("returns tasks_unavailable on stdout with exit code 1 under --json", async () => {
    ctx.control.failListProjects = Object.assign(new Error("Tasks plugin not running"), {
      code: "plugin_not_found",
    });
    const result = await cli(ctx, ["projects", "--json"]);
    const error = expectCliError(result);
    expect(error).toEqual({
      code: "tasks_unavailable",
      message:
        "The Tasks plugin must be installed and enabled to use Thin Factory.",
      hint: "Install and enable the Tasks plugin with `bb plugin install tasks`.",
    });
    expect(result.stderr).toContain(
      "The Tasks plugin must be installed and enabled to use Thin Factory.",
    );
  });

  it("keeps errors on stderr without --json", async () => {
    const result = await cli(ctx, ["show", "missing"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Task not found: missing");
  });
});
