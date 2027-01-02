import {
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
  type PluginCliContext,
  type PluginCliResult,
} from "@get-bb/plugin-sdk";
import {
  DEFAULT_TASK_TYPE,
  DEFAULT_TRIGGER_ENVIRONMENT,
  RUN_STATES,
  TASK_STATUSES,
  TASK_TYPES,
  TRIGGER_ENVIRONMENTS,
  isDefaultsReady,
  resolveThreadDefaults,
  triggersForTaskType,
  type BoardProject,
  type BoardRun,
  type PromptMention,
  type TaskDetail,
  type TaskStatus,
  type TaskType,
  type ThinFactoryConfig,
} from "../shared/model";
import { promptMentionToken, promptPreview } from "../shared/prompt";
import type { ThinFactoryCore } from "./core";
import { ThinFactoryError, type ThinFactoryErrorCode } from "./errors";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const PROMPT_DESCRIPTION =
  "Prompt text. Use --prompt-stdin to read one line (max 16 KiB) from the bb CLI; use --prompt \"$(cat file)\" for multiline text.";

function jsonResult(value: unknown): PluginCliResult {
  return { exitCode: 0, stdout: `${JSON.stringify(value, null, 2)}\n` };
}

const CLI_ERROR_HINTS: Partial<Record<ThinFactoryErrorCode, string>> = {
  tasks_unavailable:
    "Install and enable the Tasks plugin with `bb plugin install tasks`.",
  project_ambiguous: "Use the exact BB project id from `bb thin-factory projects`.",
  project_not_found: "Run `bb thin-factory projects` to list projects.",
  project_tracker_conflict:
    "Unlink all but one Tasks project in Tasks, then try again.",
  project_not_linked: "Link the task's Tasks project to a BB project in Tasks.",
  task_ambiguous: "Use the task id from `bb thin-factory list`.",
  task_not_found: "Run `bb thin-factory list` to find the task key or id.",
  run_not_found: "Run `bb thin-factory runs` to list recent runs.",
  run_not_retryable: "Start a new run with `bb thin-factory run <task>` instead.",
  status_disabled: "Enable the status in Thin Factory settings first.",
  defaults_not_ready:
    "Set a default provider and model in Thin Factory settings.",
  invalid_prompt:
    "Pass a non-empty prompt with --prompt <text> or --prompt-stdin.",
  task_archived: "Run `bb thin-factory unarchive <task>` first.",
  trigger_not_found: "Run `bb thin-factory config get` to see configured triggers.",
  invalid_value: `Use one of: ${TASK_TYPES.join(", ")}.`,
};

function mapCliError(cause: unknown): unknown {
  if (cause instanceof PluginCliError) return cause;
  if (cause instanceof ThinFactoryError) {
    const hint = cause.hint ?? CLI_ERROR_HINTS[cause.code];
    return new PluginCliError(cause.message, {
      code: cause.code,
      ...(hint === undefined ? {} : { hint }),
    });
  }
  return cause;
}

async function withCliErrors(run: () => Promise<PluginCliResult>): Promise<PluginCliResult> {
  try {
    return await run();
  } catch (cause) {
    throw mapCliError(cause);
  }
}

function selectProject(
  core: ThinFactoryCore,
  ref: string | undefined,
  ctx: PluginCliContext,
): Promise<BoardProject> {
  const effective = ref ?? ctx.projectId;
  if (effective === undefined || effective.trim() === "") {
    return Promise.reject(
      new PluginCliError("A project is required.", {
        code: "project_required",
        hint: "Pass --project <id|name|prefix>, or run `bb thin-factory projects` to list projects.",
      }),
    );
  }
  return core.resolveProject(effective);
}

function requirePrompt(prompt: string, label: string): void {
  if (prompt.trim() === "") {
    throw new PluginCliError(`Write a ${label} prompt first.`, {
      code: "invalid_prompt",
      hint: "Pass a non-empty prompt with --prompt <text> or --prompt-stdin.",
    });
  }
}

async function resolveTriggerIds(
  config: ThinFactoryConfig,
  status: TaskStatus,
  taskType: TaskType,
  requested: readonly string[],
  noTriggers: boolean,
): Promise<string[]> {
  if (noTriggers) return [];
  const matching = triggersForTaskType(config.triggers[status], taskType);
  if (requested.length === 0) {
    return matching
      .filter((trigger) =>
        isDefaultsReady(resolveThreadDefaults(config.defaults, trigger.model)),
      )
      .map((trigger) => trigger.id);
  }
  const selected = new Set<string>();
  for (const ref of requested) {
    const trimmed = ref.trim();
    const byId = matching.find((trigger) => trigger.id === trimmed);
    const matches =
      byId === undefined
        ? matching.filter(
            (trigger) =>
              trigger.name.trim() !== "" &&
              trigger.name.trim().toLowerCase() === trimmed.toLowerCase(),
          )
        : [byId];
    if (matches.length === 0) {
      const available = matching
        .map((trigger) => `${trigger.name.trim() || "(unnamed)"} [${trigger.id}]`)
        .join(", ");
      throw new PluginCliError(`Trigger not found: ${ref}`, {
        code: "trigger_not_found",
        hint:
          matching.length === 0
            ? `No triggers are configured for ${status} matching task type ${taskType}.`
            : `Available triggers for ${status}/${taskType}: ${available}.`,
      });
    }
    if (matches.length > 1) {
      throw new PluginCliError(
        `Multiple triggers match "${ref}": ${matches
          .map((trigger) => `${trigger.name} [${trigger.id}]`)
          .join(", ")}. Use the trigger id.`,
        { code: "trigger_ambiguous" },
      );
    }
    selected.add(matches[0]!.id);
  }
  return [...selected];
}

function describeRuns(runs: readonly BoardRun[]): string {
  if (runs.length === 0) return "";
  return ` · runs: ${runs
    .map(
      (run) =>
        `${run.id} ${run.state}${run.threadId === null ? "" : ` thread=${run.threadId}`}`,
    )
    .join(", ")}`;
}

function formatProjects(projects: readonly BoardProject[]): string {
  if (projects.length === 0) return "No projects.";
  return projects
    .map((project) => {
      const parts = [
        project.id,
        project.name,
        `prefix=${project.prefix ?? "-"}`,
        `tasksProjectId=${project.tasksProjectId ?? "-"}`,
      ];
      if (project.conflictingTasksProjects.length > 0) {
        parts.push(`conflicting=${project.conflictingTasksProjects.join("; ")}`);
      }
      return parts.join("  ");
    })
    .join("\n");
}

function formatTaskList(tasks: readonly TaskDetail[]): string {
  if (tasks.length === 0) return "No tasks found.";
  return tasks
    .map((task) => {
      const latest = task.runs.at(-1);
      return [
        task.key,
        task.status,
        task.taskType,
        task.title,
        `latest=${latest?.state ?? "-"}`,
      ].join("  ");
    })
    .join("\n");
}

function mentionLine(mentions: readonly PromptMention[]): string {
  if (mentions.length === 0) return "Mentions: none";
  return `Mentions: ${mentions
    .map((mention) => {
      const token = promptMentionToken(mention.resource);
      return mention.resource.kind === "thread"
        ? `${token} (thread ${mention.resource.label})`
        : `${token} (skill ${mention.resource.label})`;
    })
    .join(", ")}`;
}

function formatTaskDetail(task: TaskDetail): string {
  const lines = [
    `Key: ${task.key}`,
    `ID: ${task.id}`,
    `Title: ${task.title}`,
    `Status: ${task.status}`,
    `Type: ${task.taskType}`,
    `Archived: ${task.archived ? "yes" : "no"}`,
    `Project: ${task.projectId ?? "-"}`,
    `Tasks project: ${task.tasksProjectId}`,
    "Prompt:",
    task.prompt.text,
    mentionLine(task.prompt.mentions),
    "Runs:",
    ...(task.runs.length === 0
      ? ["- none"]
      : [...task.runs]
          .reverse()
          .map(
            (run) =>
              `- ${run.id} state=${run.state} trigger=${run.triggerName} thread=${run.threadId ?? "-"} error=${run.error ?? "-"}`,
          )),
  ];
  return lines.join("\n");
}

function formatRuns(runs: readonly BoardRun[]): string {
  if (runs.length === 0) return "No runs found.";
  return runs
    .map(
      (run) =>
        `${run.id}  ${run.taskKey}  ${run.state}  trigger=${run.triggerName}  thread=${run.threadId ?? "-"}  error=${run.error ?? "-"}`,
    )
    .join("\n");
}

function formatConfig(config: ThinFactoryConfig): string {
  const defaults = config.defaults;
  const lines = [
    `Defaults: provider=${defaults.providerId || "-"} model=${defaults.model || "-"} reasoning=${defaults.reasoningLevel} serviceTier=${defaults.serviceTier ?? "-"} permissionMode=${defaults.permissionMode}`,
    `Enabled statuses: ${config.enabledStatuses.join(", ")}`,
    `Auto-archive: ${config.autoArchiveDays > 0 ? `${config.autoArchiveDays} day(s)` : "off"}`,
    "Triggers:",
  ];
  let count = 0;
  for (const status of TASK_STATUSES) {
    const triggers = config.triggers[status];
    if (triggers.length === 0) continue;
    lines.push(`  ${status}:`);
    for (const trigger of triggers) {
      count += 1;
      const model =
        trigger.model === undefined
          ? "default"
          : `${trigger.model.providerId}/${trigger.model.model}`;
      lines.push(
        `    - ${trigger.name.trim() || "(unnamed)"} [${trigger.id}] type=${trigger.taskType} env=${trigger.environment} mode=${trigger.mode} firstEntryOnly=${trigger.firstEntryOnly ? "yes" : "no"} model=${model} prompt=${JSON.stringify(promptPreview(trigger.prompt))}`,
      );
    }
  }
  if (count === 0) lines.push("  none");
  return lines.join("\n");
}

export function registerThinFactoryCli(bb: BbPluginApi, core: ThinFactoryCore): void {
  bb.cli.register(
    defineCli({
      name: "thin-factory",
      summary: "Drive Thin Factory board tasks, runs, and triggers from the CLI",
      description:
        "List and inspect board tasks and runs, create or edit tasks, move statuses to fire triggers, start manual runs, retry runs, and restore archived tasks.",
      commands: {
        projects: cliCommand({
          summary: "List BB projects with their linked Tasks trackers",
          options: {
            json: JSON_OPTION,
          },
          run: ({ options }) =>
            withCliErrors(async () => {
              const projects = await core.listProjects();
              return options.json ? jsonResult({ projects }) : {
                exitCode: 0,
                stdout: formatProjects(projects),
              };
            }),
        }),
        list: cliCommand({
          summary: "List board tasks with a compact run summary",
          description:
            "Lists non-archived tasks by default. Use --archived for archived tasks, repeat --status/--type to filter, and --limit 1-500 (default 100).",
          options: {
            project: {
              type: "string",
              description:
                "BB project id, name, or linked Tasks prefix (defaults to the current thread's project)",
            },
            status: {
              type: "enum",
              values: TASK_STATUSES,
              repeatable: true,
              description: "Filter by task status (repeatable)",
            },
            type: {
              type: "enum",
              values: TASK_TYPES,
              repeatable: true,
              aliases: ["task-type"],
              description: "Filter by task type (repeatable)",
            },
            archived: {
              type: "boolean",
              description: "List archived tasks instead of active non-archived tasks",
            },
            limit: {
              type: "integer",
              min: 1,
              max: 500,
              default: 100,
              description: "Maximum number of tasks to return (1-500, default 100)",
            },
            json: JSON_OPTION,
          },
          run: ({ options }, ctx) =>
            withCliErrors(async () => {
              const project = await selectProject(core, options.project, ctx);
              const tasks = await core.listTasks({
                projectId: project.id,
                statuses: options.status,
                taskTypes: options.type,
                archived: options.archived,
                limit: options.limit,
              });
              return options.json ? jsonResult({ tasks }) : {
                exitCode: 0,
                stdout: formatTaskList(tasks),
              };
            }),
        }),
        show: cliCommand({
          summary: "Show one task with its prompt, mentions, and recent runs",
          positionals: [
            {
              name: "task",
              description: "Exact task key (case-insensitive) or task id",
              required: true,
            },
          ],
          options: {
            json: JSON_OPTION,
          },
          run: ({ positionals, options }) =>
            withCliErrors(async () => {
              const task = await core.resolveTask(positionals.task);
              const detail = await core.getTaskDetail(task.id);
              return options.json ? jsonResult({ task: detail }) : {
                exitCode: 0,
                stdout: formatTaskDetail(detail),
              };
            }),
        }),
        runs: cliCommand({
          summary: "List recent runs, optionally filtered by task and state",
          description:
            "Returns newest runs first. Repeat --state to filter; --limit accepts 1-200 (default 50).",
          positionals: [
            {
              name: "task",
              description: "Optional task key (case-insensitive) or task id",
            },
          ],
          options: {
            state: {
              type: "enum",
              values: RUN_STATES,
              repeatable: true,
              description: "Filter by run state (repeatable)",
            },
            limit: {
              type: "integer",
              min: 1,
              max: 200,
              default: 50,
              description: "Maximum number of runs to return (1-200, default 50)",
            },
            json: JSON_OPTION,
          },
          run: ({ positionals, options }) =>
            withCliErrors(async () => {
              const task =
                positionals.task === undefined
                  ? null
                  : await core.resolveTask(positionals.task);
              const runs = await core.listRuns({
                ...(task === null ? {} : { taskId: task.id }),
                states: options.state,
                limit: options.limit,
              });
              return options.json ? jsonResult({ runs }) : {
                exitCode: 0,
                stdout: formatRuns(runs),
              };
            }),
        }),
        "config get": cliCommand({
          summary: "Read defaults, enabled statuses, auto-archive days, and triggers",
          options: {
            json: JSON_OPTION,
          },
          run: ({ options }) =>
            withCliErrors(async () => {
              const config = await core.getConfig();
              return options.json ? jsonResult({ config }) : {
                exitCode: 0,
                stdout: formatConfig(config),
              };
            }),
        }),
        create: cliCommand({
          summary: "Quick-add a task, optionally starting matching triggers",
          description:
            "Defaults to status backlog and type task. Without --trigger/--no-triggers, selects all matching triggers whose effective defaults are ready.",
          options: {
            prompt: {
              type: "string",
              required: true,
              stdin: true,
              description: PROMPT_DESCRIPTION,
            },
            project: {
              type: "string",
              description:
                "BB project id, name, or linked Tasks prefix (defaults to the current thread's project)",
            },
            status: {
              type: "enum",
              values: TASK_STATUSES,
              default: "backlog",
              description: "Initial task status (default: backlog)",
            },
            type: {
              type: "enum",
              values: TASK_TYPES,
              default: DEFAULT_TASK_TYPE,
              aliases: ["task-type"],
              description: "Task type (default: task)",
            },
            trigger: {
              type: "string",
              repeatable: true,
              description: "Trigger name or id to start, repeatable",
            },
            "no-triggers": {
              type: "boolean",
              description: "Do not start any triggers for this task",
            },
            json: JSON_OPTION,
          },
          constraints: [
            {
              kind: "at-most-one",
              options: ["trigger", "no-triggers"],
            },
          ],
          run: ({ options }, ctx) =>
            withCliErrors(async () => {
              requirePrompt(options.prompt, "task");
              const project = await selectProject(core, options.project, ctx);
              const config = await core.getConfig();
              const triggerIds = await resolveTriggerIds(
                config,
                options.status,
                options.type,
                options.trigger,
                options["no-triggers"],
              );
              const result = await core.quickAdd({
                projectId: project.id,
                prompt: { text: options.prompt, mentions: [] },
                status: options.status,
                taskType: options.type,
                triggerIds,
              });
              return options.json
                ? jsonResult(result)
                : {
                    exitCode: 0,
                    stdout: `Created ${result.task.key} (${result.task.status}, ${result.task.taskType})${describeRuns(result.runs)}`,
                  };
            }),
        }),
        move: cliCommand({
          summary: "Change a task status, firing matching triggers",
          positionals: [
            {
              name: "task",
              description: "Exact task key (case-insensitive) or task id",
              required: true,
            },
          ],
          options: {
            status: {
              type: "enum",
              values: TASK_STATUSES,
              required: true,
              description: "New task status",
            },
            json: JSON_OPTION,
          },
          run: ({ positionals, options }) =>
            withCliErrors(async () => {
              const task = await core.resolveTask(positionals.task);
              const result = await core.moveTask({
                taskId: task.id,
                status: options.status,
              });
              return options.json
                ? jsonResult(result)
                : {
                    exitCode: 0,
                    stdout: `Moved ${result.task.key} to ${result.task.status}${describeRuns(result.runs)}`,
                  };
            }),
        }),
        edit: cliCommand({
          summary: "Edit a task's title and prompt",
          description:
            "Updates the task title from the prompt's first line. Existing skill/thread mention metadata whose tokens remain is preserved.",
          positionals: [
            {
              name: "task",
              description: "Exact task key (case-insensitive) or task id",
              required: true,
            },
          ],
          options: {
            prompt: {
              type: "string",
              required: true,
              stdin: true,
              description: PROMPT_DESCRIPTION,
            },
            json: JSON_OPTION,
          },
          run: ({ positionals, options }) =>
            withCliErrors(async () => {
              requirePrompt(options.prompt, "task");
              const task = await core.resolveTask(positionals.task);
              const detail = await core.getTaskDetail(task.id);
              const updated = await core.editTask({
                taskId: task.id,
                prompt: {
                  text: options.prompt,
                  mentions: detail.prompt.mentions,
                },
              });
              return options.json
                ? jsonResult({ task: updated })
                : { exitCode: 0, stdout: `Updated ${updated.key}` };
            }),
        }),
        "set-type": cliCommand({
          summary: "Set a task's concrete task type",
          positionals: [
            {
              name: "task",
              description: "Exact task key (case-insensitive) or task id",
              required: true,
            },
          ],
          options: {
            type: {
              type: "enum",
              values: TASK_TYPES,
              required: true,
              aliases: ["task-type"],
              description: "Concrete task type",
            },
            json: JSON_OPTION,
          },
          run: ({ positionals, options }) =>
            withCliErrors(async () => {
              const task = await core.resolveTask(positionals.task);
              const updated = await core.setTaskType({
                taskId: task.id,
                taskType: options.type,
              });
              return options.json
                ? jsonResult({ task: updated })
                : {
                    exitCode: 0,
                    stdout: `Set ${updated.key} type to ${updated.taskType}`,
                  };
            }),
        }),
        run: cliCommand({
          summary: "Start a manual one-off run for a task",
          description:
            "The prompt defaults to the task prompt and the environment defaults to worktree. Existing mention metadata whose tokens remain is preserved.",
          positionals: [
            {
              name: "task",
              description: "Exact task key (case-insensitive) or task id",
              required: true,
            },
          ],
          options: {
            prompt: {
              type: "string",
              stdin: true,
              description: `${PROMPT_DESCRIPTION} Defaults to the task prompt.`,
            },
            name: {
              type: "string",
              description: "Optional run name (max 120 characters)",
            },
            environment: {
              type: "enum",
              values: TRIGGER_ENVIRONMENTS,
              default: DEFAULT_TRIGGER_ENVIRONMENT,
              description: "Run environment (default: worktree)",
            },
            json: JSON_OPTION,
          },
          run: ({ positionals, options }) =>
            withCliErrors(async () => {
              const task = await core.resolveTask(positionals.task);
              const detail = await core.getTaskDetail(task.id);
              const promptText = options.prompt ?? detail.prompt.text;
              requirePrompt(promptText, "run");
              const name = options.name?.trim() ?? "";
              if (name.length > 120) {
                throw new PluginCliError("Run name must be 120 characters or fewer.", {
                  code: "invalid_value",
                  hint: "Shorten --name and try again.",
                });
              }
              const result = await core.runTask({
                taskId: task.id,
                name,
                environment: options.environment,
                prompt: {
                  text: promptText,
                  mentions: detail.prompt.mentions,
                },
              });
              return options.json
                ? jsonResult(result)
                : {
                    exitCode: 0,
                    stdout: `Added run to ${result.task.key}${describeRuns(result.runs)}`,
                  };
            }),
        }),
        retry: cliCommand({
          summary: "Retry a failed or pending run",
          positionals: [
            {
              name: "run-id",
              description: "Run id",
              required: true,
            },
          ],
          options: {
            json: JSON_OPTION,
          },
          run: ({ positionals, options }) =>
            withCliErrors(async () => {
              const runId = positionals["run-id"];
              const existing = await core.getRun(runId);
              if (existing === null) {
                throw new PluginCliError(`Run not found: ${runId}`, {
                  code: "run_not_found",
                  hint: "Run `bb thin-factory runs` to list recent runs.",
                });
              }
              const run = await core.retryRun({ runId });
              return options.json
                ? jsonResult({ run })
                : {
                    exitCode: 0,
                    stdout: `Retried ${run.id}: ${run.state}${run.threadId === null ? "" : ` thread=${run.threadId}`}`,
                  };
            }),
        }),
        unarchive: cliCommand({
          summary: "Restore an auto-archived task",
          positionals: [
            {
              name: "task",
              description: "Exact task key (case-insensitive) or task id",
              required: true,
            },
          ],
          options: {
            json: JSON_OPTION,
          },
          run: ({ positionals, options }) =>
            withCliErrors(async () => {
              const task = await core.resolveTask(positionals.task);
              const restored = await core.unarchiveTask({ taskId: task.id });
              return options.json
                ? jsonResult({ task: restored })
                : { exitCode: 0, stdout: `Unarchived ${restored.key}` };
            }),
        }),
      },
    }),
  );
}
