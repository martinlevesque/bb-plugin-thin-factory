import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BoardRun, PromptMention, ThinFactoryConfig, Trigger } from "../shared/model";
import {
  buildThreadTitle,
  reconcilePromptMentions,
  triggerDisplayName,
} from "../shared/prompt";
import { errorMessage } from "../shared/util";
import type { TaskStore } from "./store";
import type { TasksClient, TasksTask } from "./tasks";

const BUILTIN_PLAN_COMMAND_TEXT = "/plan";
const BUILTIN_PLAN_COMMAND_RESOURCE = {
  kind: "command",
  source: "command",
  trigger: "/",
  name: "plan",
  origin: "builtin",
  label: "plan",
  argumentHint: null,
} as const;

type PlanLaunch =
  | { kind: "command" }
  | { kind: "session-option"; optionId: string };

function isPlanModeOption(option: {
  type: string;
  id: string;
  category?: string;
  values?: ReadonlyArray<{ id: string }>;
}): boolean {
  return (
    option.type === "select" &&
    (option.id === "mode" || option.category === "mode") &&
    (option.values?.some((value) => value.id === "plan") ?? false)
  );
}

async function resolvePlanLaunch(
  bb: BbPluginApi,
  args: { providerId: string; model: string; hostId: string; projectId: string },
): Promise<PlanLaunch | null> {
  let isOpencode = args.providerId === "acp-opencode";
  try {
    const providers = await bb.sdk.providers.list({ hostId: args.hostId });
    const provider = providers.find((entry) => entry.id === args.providerId);
    if (provider?.composerActions.some((action) => action.kind === "plan")) {
      return { kind: "command" };
    }
    if (provider?.strings?.installUrl?.includes("opencode.ai")) isOpencode = true;
  } catch (cause) {
    bb.log.warn(
      `could not inspect plan support for provider "${args.providerId}": ${errorMessage(cause)}`,
    );
  }
  try {
    const catalog = await bb.sdk.providers.models({
      providerId: args.providerId,
      hostId: args.hostId,
      projectId: args.projectId,
      selectedModel: args.model,
    });
    const model = [...catalog.models, ...catalog.selectedOnlyModels].find(
      (entry) => entry.id === args.model || entry.model === args.model,
    );
    const option = model?.sessionOptions?.find(isPlanModeOption);
    if (option !== undefined) return { kind: "session-option", optionId: option.id };
  } catch (cause) {
    bb.log.warn(
      `could not inspect plan options for provider "${args.providerId}": ${errorMessage(cause)}`,
    );
  }
  if (isOpencode) return { kind: "session-option", optionId: "mode" };
  return null;
}

async function resolveProjectHostId(bb: BbPluginApi, projectId: string): Promise<string> {
  const projects = await bb.sdk.projects.list();
  const project = projects.find((entry) => entry.id === projectId);
  const source =
    project?.sources.find((entry) => entry.isDefault) ?? project?.sources[0];
  if (source === undefined) {
    throw new Error(`Project ${projectId} has no source to run threads in.`);
  }
  return source.hostId;
}

export function buildTaskContext(
  task: Pick<TasksTask, "key" | "title" | "description">,
): string {
  const parts = [`Task ${task.key} — ${task.title}`];
  const description = task.description.trim();
  if (description !== "") parts.push(description);
  parts.push(
    [
      "Use the Tasks plugin for task context and progress notes:",
      `- \`bb tasks show ${task.key}\` reads its full details, comments, and attachments.`,
      `- \`bb tasks attachment get <attachment-id> --out <path>\` downloads a task attachment.`,
      `- \`bb tasks comment ${task.key} --body "..."\` leaves progress notes or questions.`,
      "- Do not change the task's status; leave it in its current status.",
    ].join("\n"),
  );
  return parts.join("\n\n");
}

export interface SpawnTriggerArgs {
  bb: BbPluginApi;
  tasks: TasksClient;
  store: TaskStore;
  config: Pick<ThinFactoryConfig, "defaults">;
  bbProjectId: string;
  task: TasksTask;
  taskMentions?: readonly PromptMention[];
  trigger: Trigger;
  now?: () => number;
}

export async function spawnTrigger(args: SpawnTriggerArgs): Promise<BoardRun> {
  const { bb, tasks, store, config, bbProjectId, task, trigger } = args;
  const now = args.now ?? Date.now;
  const createdAt = now();
  const triggerName = triggerDisplayName(trigger);
  const defaults = config.defaults;
  let threadId: string | null = null;
  let state: "started" | "failed" = "failed";
  let error: string | null = null;

  try {
    const promptText = trigger.prompt.text.trimEnd();
    const taskDescription = task.description.trim();
    const taskContext = buildTaskContext(task);
    const body = `${promptText}\n\n${taskContext}`;
    const taskDescriptionStart =
      taskDescription === ""
        ? 0
        : promptText.length + 2 + `Task ${task.key} — ${task.title}`.length + 2;
    const triggerMentions = reconcilePromptMentions(promptText, trigger.prompt.mentions);
    const taskMentions = reconcilePromptMentions(taskDescription, args.taskMentions ?? []);
    const hostId = await resolveProjectHostId(bb, bbProjectId);
    const planLaunch =
      trigger.mode === "plan"
        ? await resolvePlanLaunch(bb, {
            providerId: defaults.providerId,
            model: defaults.model,
            hostId,
            projectId: bbProjectId,
          })
        : null;
    if (trigger.mode === "plan" && planLaunch === null) {
      bb.log.warn(
        `provider "${defaults.providerId}" has no plan mode; starting "${triggerName}" in build mode`,
      );
    }
    const planMode = planLaunch?.kind === "command";
    const prefixLength = planMode ? BUILTIN_PLAN_COMMAND_TEXT.length + 1 : 0;
    const spawnArgs: Parameters<typeof bb.sdk.threads.spawn>[0] = {
      projectId: bbProjectId,
      environment:
        trigger.environment === "project-checkout"
          ? {
              type: "host",
              hostId,
              workspace: { type: "unmanaged", path: null },
            }
          : {
              type: "host",
              hostId,
              workspace: {
                type: "managed-worktree",
                baseBranch: { kind: "default" },
              },
            },
      providerId: defaults.providerId,
      model: defaults.model,
      reasoningLevel: defaults.reasoningLevel,
      permissionMode: defaults.permissionMode,
      title: buildThreadTitle(task.key, task.title, triggerName),
      input: [
        {
          type: "text",
          text: planMode ? `${BUILTIN_PLAN_COMMAND_TEXT} ${body}` : body,
          mentions: [
            ...(planMode
              ? [
                  {
                    start: 0,
                    end: BUILTIN_PLAN_COMMAND_TEXT.length,
                    resource: { ...BUILTIN_PLAN_COMMAND_RESOURCE },
                  },
                ]
              : []),
            ...triggerMentions.map((mention) => ({
              start: mention.start + prefixLength,
              end: mention.end + prefixLength,
              resource: { ...mention.resource },
            })),
            ...taskMentions.map((mention) => ({
              start: mention.start + prefixLength + taskDescriptionStart,
              end: mention.end + prefixLength + taskDescriptionStart,
              resource: { ...mention.resource },
            })),
          ],
        },
      ],
    };
    if (defaults.serviceTier !== undefined && defaults.serviceTier !== "") {
      spawnArgs.serviceTier = defaults.serviceTier;
    }
    if (planLaunch?.kind === "session-option") {
      spawnArgs.sessionOptions = { [planLaunch.optionId]: "plan" };
    }
    const thread = await bb.sdk.threads.spawn(spawnArgs);
    threadId = thread.id;
    state = "started";
    try {
      await tasks.attachThread(task.id, thread.id);
    } catch (attachCause) {
      bb.log.warn(
        `could not attach ${task.key} to thread ${thread.id}: ${errorMessage(attachCause)}`,
      );
    }
  } catch (cause) {
    error = errorMessage(cause).slice(0, 2000);
    bb.log.warn(`could not start "${triggerName}" for ${task.key}: ${error}`);
  }

  const run: BoardRun = {
    id: randomUUID(),
    taskId: task.id,
    taskKey: task.key,
    taskTitle: task.title,
    taskStatus: task.status,
    triggerId: trigger.id,
    triggerName,
    threadId,
    state,
    error,
    createdAt,
  };
  store.insertRun(run);
  return run;
}
