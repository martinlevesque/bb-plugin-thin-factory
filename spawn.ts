import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BoardRun, Starter, ThinFactoryConfig } from "./shared";
import { clipText, errorMessage, starterDisplayName } from "./shared";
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
      "Use the Tasks plugin to keep this task up to date:",
      `- \`bb tasks show ${task.key}\` reads its full details and comments.`,
      `- \`bb tasks comment ${task.key} --body "..."\` leaves progress notes or questions.`,
      `- \`bb tasks update ${task.key} --status <backlog|todo|in_progress|in_review|done|canceled>\` moves it as work progresses.`,
    ].join("\n"),
  );
  return parts.join("\n\n");
}

export interface SpawnStarterArgs {
  bb: BbPluginApi;
  tasks: TasksClient;
  store: TaskStore;
  config: Pick<ThinFactoryConfig, "defaults">;
  bbProjectId: string;
  task: TasksTask;
  starter: Starter;
  now?: () => number;
}

export async function spawnStarter(args: SpawnStarterArgs): Promise<BoardRun> {
  const { bb, tasks, store, config, bbProjectId, task, starter } = args;
  const now = args.now ?? Date.now;
  const createdAt = now();
  const starterName = starterDisplayName(starter);
  const defaults = config.defaults;
  let threadId: string | null = null;
  let state: "started" | "failed" = "failed";
  let error: string | null = null;

  try {
    const spawnArgs: Parameters<typeof bb.sdk.threads.spawn>[0] = {
      projectId: bbProjectId,
      environment: { type: "project-default" },
      providerId: defaults.providerId,
      model: defaults.model,
      reasoningLevel: defaults.reasoningLevel,
      permissionMode: defaults.permissionMode,
      title: clipText(`${task.key} · ${starterName}`, 120),
      input: [
        {
          type: "text",
          text: starter.prompt.text,
          mentions: starter.prompt.mentions.map((mention) => ({
            start: mention.start,
            end: mention.end,
            resource: { ...mention.resource },
          })),
        },
        { type: "text", text: buildTaskContext(task), mentions: [] },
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
    bb.log.warn(`could not start "${starterName}" for ${task.key}: ${error}`);
  }

  const run: BoardRun = {
    id: randomUUID(),
    taskId: task.id,
    taskKey: task.key,
    taskTitle: task.title,
    taskStatus: task.status,
    starterId: starter.id,
    starterName,
    threadId,
    state,
    error,
    createdAt,
  };
  store.insertRun(run);
  return run;
}
