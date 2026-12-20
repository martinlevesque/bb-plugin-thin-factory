import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BoardRun, ThinFactoryConfig, Trigger } from "../shared/model";
import { triggerDisplayName } from "../shared/prompt";
import { clipText, errorMessage } from "../shared/util";
import type { TaskStore } from "./store";
import type { TasksClient, TasksTask } from "./tasks";

export function buildTaskContext(
  task: Pick<TasksTask, "key" | "title" | "description">,
): string {
  const parts = [`Task ${task.key} — ${task.title}`];
  const description = task.description.trim();
  if (description !== "") parts.push(description);
  parts.push(
    [
      "Use the Tasks plugin for task context and progress notes:",
      `- \`bb tasks show ${task.key}\` reads its full details and comments.`,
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
    const taskContext = buildTaskContext(task);
    const spawnArgs: Parameters<typeof bb.sdk.threads.spawn>[0] = {
      projectId: bbProjectId,
      environment: { type: "project-default" },
      providerId: defaults.providerId,
      model: defaults.model,
      reasoningLevel: defaults.reasoningLevel,
      permissionMode: defaults.permissionMode,
      title: clipText(`${task.key} · ${triggerName}`, 120),
      input: [
        {
          type: "text",
          text: `${promptText}\n\n${taskContext}`,
          mentions: trigger.prompt.mentions.map((mention) => ({
            start: mention.start,
            end: mention.end,
            resource: { ...mention.resource },
          })),
        },
      ],
    };
    if (defaults.serviceTier !== undefined && defaults.serviceTier !== "") {
      spawnArgs.serviceTier = defaults.serviceTier;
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
