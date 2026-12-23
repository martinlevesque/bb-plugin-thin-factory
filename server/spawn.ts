import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  buildThreadTitle,
  reconcilePromptMentions,
  triggerDisplayName,
} from "../shared/prompt";
import { errorMessage } from "../shared/util";
import type { RunClaim, RunLaunch, StoredRun, TaskStore } from "./store";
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

const DEFAULT_OPERATION_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_MAX_RETRY_DELAY_MS = 30_000;
const THREAD_PAGE_SIZE = 200;

type SpawnedThread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["spawn"]>>;
type ThreadSpawnArgs = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];
type ThreadInput = Extract<ThreadSpawnArgs, { input: unknown }>["input"];
type ThreadEnvironment = ThreadSpawnArgs["environment"];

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
  const source = project?.sources.find((entry) => entry.isDefault) ?? project?.sources[0];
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

class OperationTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OperationTimeoutError";
  }
}

async function withTimeout<T>(operation: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new OperationTimeoutError(
          `${label} timed out after ${ms} ms. Check BB and provider connectivity.`,
        ),
      );
    }, ms);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function buildTriggerEnvironment(
  trigger: RunLaunch["trigger"],
  hostId: string,
): ThreadEnvironment {
  if (trigger.environment === "project-checkout") {
    return {
      type: "host",
      hostId,
      workspace: { type: "unmanaged", path: null },
    };
  }
  return {
    type: "host",
    hostId,
    workspace: {
      type: "managed-worktree",
      baseBranch: { kind: "default" },
    },
  };
}

function buildTriggerInput(launch: RunLaunch, planMode: boolean): ThreadInput {
  const { task, trigger } = launch;
  const promptText = trigger.prompt.text.trimEnd();
  const taskDescription = task.description.trim();
  const body = `${promptText}\n\n${buildTaskContext(task)}`;
  const taskDescriptionStart =
    taskDescription === ""
      ? 0
      : promptText.length + 2 + `Task ${task.key} — ${task.title}`.length + 2;
  const prefixLength = planMode ? BUILTIN_PLAN_COMMAND_TEXT.length + 1 : 0;
  const triggerMentions = reconcilePromptMentions(promptText, trigger.prompt.mentions);
  const taskMentions = reconcilePromptMentions(taskDescription, launch.taskMentions);
  return [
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
  ];
}

async function resolveLaunchPlan(
  bb: BbPluginApi,
  run: StoredRun,
  launch: RunLaunch,
  hostId: string,
  operationTimeoutMs: number,
): Promise<PlanLaunch | null> {
  const { trigger, defaults } = launch;
  if (trigger.mode !== "plan") return null;
  const triggerName = triggerDisplayName(trigger);
  const planLaunch = await withTimeout(
    resolvePlanLaunch(bb, {
      providerId: defaults.providerId,
      model: defaults.model,
      hostId,
      projectId: launch.bbProjectId,
    }),
    operationTimeoutMs,
    `Resolving plan mode for ${run.taskKey}`,
  );
  if (planLaunch === null) {
    bb.log.warn(
      `provider "${defaults.providerId}" has no plan mode; starting "${triggerName}" in build mode`,
    );
  }
  return planLaunch;
}

async function buildSpawnArgs(
  bb: BbPluginApi,
  run: StoredRun,
  launch: RunLaunch,
  operationTimeoutMs: number,
): Promise<ThreadSpawnArgs> {
  const { task, trigger, defaults } = launch;
  const hostId = await withTimeout(
    resolveProjectHostId(bb, launch.bbProjectId),
    operationTimeoutMs,
    `Resolving the project host for ${run.taskKey}`,
  );
  const planLaunch = await resolveLaunchPlan(bb, run, launch, hostId, operationTimeoutMs);
  const spawnArgs: ThreadSpawnArgs = {
    projectId: launch.bbProjectId,
    environment: buildTriggerEnvironment(trigger, hostId),
    providerId: defaults.providerId,
    model: defaults.model,
    reasoningLevel: defaults.reasoningLevel,
    permissionMode: defaults.permissionMode,
    title: buildThreadTitle(task.key, task.title, triggerDisplayName(trigger)),
    input: buildTriggerInput(launch, planLaunch?.kind === "command"),
    pluginMetadata: {
      thinFactoryRunId: run.id,
      thinFactoryRunIdempotencyKey: run.idempotencyKey,
    },
  };
  if (defaults.serviceTier !== undefined && defaults.serviceTier !== "") {
    spawnArgs.serviceTier = defaults.serviceTier;
  }
  if (planLaunch?.kind === "session-option") {
    spawnArgs.sessionOptions = { [planLaunch.optionId]: "plan" };
  }
  return spawnArgs;
}

async function findExistingThread(
  bb: BbPluginApi,
  run: StoredRun,
  operationTimeoutMs: number,
): Promise<string | null> {
  const launch = run.launch;
  if (launch === null) return null;
  let offset = 0;
  while (true) {
    const threads = await withTimeout(
      bb.sdk.threads.list({
        projectId: launch.bbProjectId,
        originPluginId: bb.pluginId,
        includeHidden: true,
        limit: THREAD_PAGE_SIZE,
        offset,
      }),
      operationTimeoutMs,
      `Looking for the original thread for ${run.taskKey}`,
    );
    if (threads.length === 0) return null;
    const metadata = await withTimeout(
      bb.sdk.threads.experimental_listPluginMetadata({
        threadIds: threads.map((thread) => thread.id),
      }),
      operationTimeoutMs,
      `Reading thread recovery metadata for ${run.taskKey}`,
    );
    const matching = metadata.threads.find(
      (entry) =>
        entry.metadata.thinFactoryRunIdempotencyKey === run.idempotencyKey ||
        entry.metadata.thinFactoryRunId === run.id,
    );
    if (matching !== undefined) return matching.threadId;
    if (threads.length < THREAD_PAGE_SIZE) return null;
    offset += threads.length;
  }
}

export interface TriggerRunnerOptions {
  bb: BbPluginApi;
  tasks: TasksClient;
  store: TaskStore;
  now?: () => number;
  operationTimeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  maxRetryDelayMs?: number;
}

export interface TriggerRunner {
  execute(run: StoredRun): Promise<StoredRun>;
}

export function createTriggerRunner(options: TriggerRunnerOptions): TriggerRunner {
  const { bb, tasks, store } = options;
  const now = options.now ?? Date.now;
  const operationTimeoutMs = options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
  const inFlightSpawns = new Map<string, Promise<SpawnedThread>>();

  function trackSpawn(runId: string, operation: Promise<SpawnedThread>): void {
    inFlightSpawns.set(runId, operation);
    void operation.then(
      () => {
        if (inFlightSpawns.get(runId) === operation) inFlightSpawns.delete(runId);
      },
      () => {
        if (inFlightSpawns.get(runId) !== operation) return;
        inFlightSpawns.delete(runId);
        try {
          store.clearSpawnUncertain(runId);
        } catch (cause) {
          bb.log.warn(`could not clear spawn recovery state for ${runId}: ${errorMessage(cause)}`);
        }
      },
    );
  }

  async function adoptExistingThread(current: StoredRun, claim: RunClaim): Promise<StoredRun> {
    if (
      current.threadId !== null ||
      !current.spawnAttempted ||
      inFlightSpawns.has(current.id)
    ) {
      return current;
    }
    const existingThreadId = await findExistingThread(bb, current, operationTimeoutMs);
    return existingThreadId === null
      ? current
      : store.markRunStarted(current.id, existingThreadId, claim, now());
  }

  async function spawnThread(
    current: StoredRun,
    launch: RunLaunch,
    claim: RunClaim,
  ): Promise<StoredRun> {
    let spawnOperation = inFlightSpawns.get(current.id);
    if (spawnOperation === undefined) {
      if (current.spawnUncertain) {
        throw new Error(
          `The outcome of the original spawn for ${current.taskKey} is still uncertain. Wait for the original thread or retry after the provider settles.`,
        );
      }
      const spawnArgs = await buildSpawnArgs(bb, current, launch, operationTimeoutMs);
      store.markSpawnAttempted(current.id, claim);
      current.spawnAttempted = true;
      spawnOperation = bb.sdk.threads.spawn(spawnArgs);
      trackSpawn(current.id, spawnOperation);
    }
    let thread: SpawnedThread;
    try {
      thread = await withTimeout(
        spawnOperation,
        operationTimeoutMs,
        `Spawning a thread for ${current.taskKey}`,
      );
    } catch (cause) {
      store.setSpawnUncertain(current.id, claim, cause instanceof OperationTimeoutError);
      throw cause;
    }
    return store.markRunStarted(current.id, thread.id, claim, now());
  }

  async function finalizeRun(current: StoredRun, claim: RunClaim): Promise<StoredRun> {
    const threadId = current.threadId;
    if (threadId === null) {
      throw new Error(`Run ${current.id} lost its thread assignment during recovery.`);
    }
    try {
      await withTimeout(
        tasks.attachThread(current.taskId, threadId),
        operationTimeoutMs,
        `Attaching ${current.taskKey} to thread ${threadId}`,
      );
    } catch (cause) {
      bb.log.warn(
        `could not attach ${current.taskKey} to thread ${threadId}: ${errorMessage(cause)}`,
      );
      throw cause;
    }
    return store.markRunDone(current.id, claim, now());
  }

  function failRun(current: StoredRun, claim: RunClaim, cause: unknown): StoredRun {
    const error = errorMessage(cause).slice(0, 2000);
    if (current.threadId === null) {
      bb.log.warn(`could not start "${current.triggerName}" for ${current.taskKey}: ${error}`);
    }
    const hasRetry = current.attemptCount < maxAttempts;
    const backoff = Math.min(
      maxRetryDelayMs,
      retryBaseDelayMs * 2 ** Math.max(0, current.attemptCount - 1),
    );
    return store.markRunFailed(
      current.id,
      claim,
      error,
      hasRetry ? now() + backoff : null,
      now(),
    );
  }

  async function execute(run: StoredRun): Promise<StoredRun> {
    if (run.state === "done") return run;
    const launch = run.launch;
    if (launch === null) {
      throw new Error(
        `Run ${run.id} cannot be retried because its launch details were not saved. Start a new run instead.`,
      );
    }
    const leaseUntil = now() + operationTimeoutMs * 8;
    let current = store.beginRunAttempt(run.id, now(), leaseUntil);
    if (current === null) return store.getRun(run.id) ?? run;
    const claim: RunClaim = {
      attemptCount: current.attemptCount,
      leaseUntil,
    };

    try {
      current = await adoptExistingThread(current, claim);
      if (current.threadId === null) {
        current = await spawnThread(current, launch, claim);
      }
      return await finalizeRun(current, claim);
    } catch (cause) {
      return failRun(current, claim, cause);
    }
  }

  return { execute };
}
