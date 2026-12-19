import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  definePluginApp,
  experimental_PermissionModePicker as PermissionModePicker,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useThread,
  experimental_VoiceInputTextarea as VoiceInputTextarea,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type {
  ExperimentalProviderModelPickerValue,
  ExperimentalThreadState,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./contract";
import {
  DEFAULT_TASK_TYPE,
  STATUS_LABELS,
  TASK_STATUSES,
  TASK_TYPES,
  TASK_TYPE_COLORS,
  TASK_TYPE_LABELS,
  addSkillMention,
  clipText,
  createTriggerId,
  enabledStatusesInOrder,
  errorMessage,
  isDefaultsReady,
  reconcilePromptMentions,
  removeSkillMention,
  triggerDisplayName,
  taskTitleFromPrompt,
  type BoardData,
  type BoardRun,
  type BoardTask,
  type SkillOption,
  type TaskStatus,
  type TaskType,
  type Trigger,
  type ThinFactoryConfig,
  type ThreadDefaults,
} from "./shared";

const PRIMARY_BUTTON =
  "inline-flex items-center justify-center rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50";
const SECONDARY_BUTTON =
  "inline-flex items-center justify-center rounded-md border border-border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-state-hover disabled:pointer-events-none disabled:opacity-50";
const SECONDARY_BUTTON_SMALL =
  "inline-flex items-center justify-center rounded-md border border-border px-2 py-1 text-xs font-medium transition-colors hover:bg-state-hover disabled:pointer-events-none disabled:opacity-50";
const INPUT_CLASS =
  "h-8 rounded-md border border-input bg-transparent px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const SELECT_CLASS =
  "h-8 rounded-md border border-input bg-transparent px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const TEXTAREA_CLASS =
  "min-h-24 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function PageFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div
        className={`mx-auto box-border w-full space-y-4 p-4 md:p-5 ${wide ? "max-w-6xl" : "max-w-3xl"}`}
      >
        {children}
      </div>
    </div>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

function runNotice(action: string, runs: BoardData["tasks"][number]["runs"]): string {
  const started = runs.filter((run) => run.state === "started").length;
  const failed = runs.length - started;
  const parts = [action];
  if (started > 0) parts.push(`started ${started} thread${started === 1 ? "" : "s"}`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(" · ");
}

type RunThreadStatus = "running" | "failed" | "done";

const RUN_THREAD_STATUS_LABELS: Record<RunThreadStatus, string> = {
  running: "Running",
  failed: "Failed",
  done: "Done",
};

const BUSY_THREAD_STATUSES = new Set([
  "active",
  "pending",
  "provisioning",
  "starting",
  "stopping",
  "waiting-for-host",
]);

const TASK_TYPE_ICONS: Record<TaskType, ReactNode> = {
  task: (
    <>
      <path d="M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.5" />
      <path d="m9 11 3 3L22 4" />
    </>
  ),
  bug: (
    <>
      <path d="m8 2 1.88 1.88" />
      <path d="M14.12 3.88 16 2" />
      <path d="M9 7.13v-1a3 3 0 1 1 6 0v1" />
      <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6Z" />
      <path d="M12 20v-9" />
      <path d="M6.53 9C4.6 8.8 3 7.1 3 5" />
      <path d="M6 13H2" />
      <path d="M3 21c0-2.1 1.7-3.9 3.8-4" />
      <path d="M20.97 5c0 2.1-1.6 3.8-3.5 4" />
      <path d="M22 13h-4" />
      <path d="M17.2 17c2.1.1 3.8 1.9 3.8 4" />
    </>
  ),
  pr_review: (
    <>
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d="M13 6h3a2 2 0 0 1 2 2v7" />
      <path d="M6 9v12" />
    </>
  ),
  research: (
    <>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </>
  ),
};

function TaskTypeGlyph({
  taskType,
  className = "h-3.5 w-3.5",
}: {
  taskType: TaskType;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      {TASK_TYPE_ICONS[taskType]}
    </svg>
  );
}

function TaskTypeBadge({ taskType }: { taskType: TaskType }) {
  const label = TASK_TYPE_LABELS[taskType];
  return (
    <span
      role="img"
      aria-label={`${label} task type`}
      title={label}
      data-task-type={taskType}
      className="inline-flex shrink-0 items-center gap-1 rounded border px-1 py-0.5 text-[10px] font-medium leading-none"
      style={{ color: TASK_TYPE_COLORS[taskType], borderColor: TASK_TYPE_COLORS[taskType] }}
    >
      <TaskTypeGlyph taskType={taskType} className="h-3 w-3" />
      <span>{label}</span>
    </span>
  );
}

function resolveRunThreadStatus(
  run: BoardRun,
  threadState: ExperimentalThreadState,
): RunThreadStatus {
  if (run.state === "failed" || run.threadId === null) return "failed";
  if (threadState.status === "loading") return "running";
  if (threadState.status !== "ready") return "done";
  const { runtime, status } = threadState.thread;
  if (runtime.displayStatus === "error" || status === "error") return "failed";
  if (runtime.displayStatus === "idle" || status === "idle") return "done";
  if (BUSY_THREAD_STATUSES.has(runtime.displayStatus) || BUSY_THREAD_STATUSES.has(status)) {
    return "running";
  }
  return "done";
}

function RunStatusIcon({ status }: { status: RunThreadStatus }) {
  const label = RUN_THREAD_STATUS_LABELS[status];
  if (status === "running") {
    return (
      <span
        role="img"
        aria-label={label}
        data-run-status={status}
        className="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={label}
      data-run-status={status}
      className={`inline-block h-3 w-3 shrink-0 rounded-full ${
        status === "failed" ? "bg-destructive" : "bg-success"
      }`}
    />
  );
}

function RunChip({
  run,
  taskKey,
  onOpenThread,
}: {
  run: BoardRun;
  taskKey: string;
  onOpenThread: (threadId: string) => void;
}) {
  const threadState = experimental_useThread(run.threadId ?? "");
  const status = resolveRunThreadStatus(run, threadState);
  const statusLabel = RUN_THREAD_STATUS_LABELS[status];

  if (run.state === "started" && run.threadId !== null) {
    return (
      <button
        type="button"
        aria-label={`Open thread ${run.triggerName} for ${taskKey}`}
        title={`Open thread: ${run.triggerName} · ${statusLabel}`}
        className="inline-flex max-w-full items-center gap-1.5 rounded border border-border px-1.5 py-0.5 text-left text-xs hover:bg-state-hover"
        onClick={() => onOpenThread(run.threadId!)}
      >
        <RunStatusIcon status={status} />
        <span className="min-w-0 truncate">{run.triggerName}</span>
      </button>
    );
  }

  return (
    <span
      title={run.error ?? statusLabel}
      className="inline-flex max-w-full items-center gap-1.5 rounded border border-destructive/40 px-1.5 py-0.5 text-xs text-destructive"
    >
      <RunStatusIcon status={status} />
      <span className="min-w-0 truncate">{run.triggerName}: failed</span>
    </span>
  );
}

function ThinFactoryPage() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const context = useBbContext();

  const [config, setConfig] = useState<ThinFactoryConfig | null>(null);
  const [board, setBoard] = useState<BoardData | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedProjectRef = useRef<string | null>(null);
  const preferredBbProjectRef = useRef<string | null>(context.projectId);
  const boardSeqRef = useRef(0);
  const configSeqRef = useRef(0);

  const [promptText, setPromptText] = useState("");
  const [voiceActive, setVoiceActive] = useState(false);
  const [creating, setCreating] = useState(false);
  const [initialStatus, setInitialStatus] = useState<TaskStatus>("backlog");
  const [initialTaskType, setInitialTaskType] = useState<TaskType>(DEFAULT_TASK_TYPE);
  const [checkedTriggers, setCheckedTriggers] = useState<Set<string>>(() => new Set());
  const [movingTaskId, setMovingTaskId] = useState<string | null>(null);

  useEffect(() => {
    preferredBbProjectRef.current = context.projectId;
  }, [context.projectId]);

  const refreshConfig = useCallback(async () => {
    const seq = ++configSeqRef.current;
    try {
      const result = await rpc.call("config_get", null);
      if (seq !== configSeqRef.current) return;
      setConfig(result.config);
      setConfigError(null);
    } catch (cause) {
      if (seq === configSeqRef.current) setConfigError(errorMessage(cause));
    }
  }, [rpc]);

  const refreshBoard = useCallback(
    async (projectId: string | null) => {
      const seq = ++boardSeqRef.current;
      try {
        const result = await rpc.call("board_get", {
          projectId,
          preferredBbProjectId: preferredBbProjectRef.current,
        });
        if (seq !== boardSeqRef.current) return;
        setBoard(result);
        selectedProjectRef.current = result.selectedProjectId;
        setSelectedProjectId(result.selectedProjectId);
        setBoardError(null);
      } catch (cause) {
        if (seq === boardSeqRef.current) setBoardError(errorMessage(cause));
      }
    },
    [rpc],
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      await Promise.all([refreshConfig(), refreshBoard(null)]);
      if (active) setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [refreshConfig, refreshBoard]);

  const handleBoardChanged = useCallback(() => {
    void refreshBoard(selectedProjectRef.current);
  }, [refreshBoard]);
  const handleConfigChanged = useCallback(() => {
    void refreshConfig();
    void refreshBoard(selectedProjectRef.current);
  }, [refreshConfig, refreshBoard]);
  useRealtime("board-changed", handleBoardChanged);
  useRealtime("config-changed", handleConfigChanged);

  const enabledStatuses = useMemo(
    () => (config === null ? [] : enabledStatusesInOrder(config)),
    [config],
  );

  useEffect(() => {
    if (config === null) return;
    if (!config.enabledStatuses.includes(initialStatus)) {
      setInitialStatus(enabledStatuses[0] ?? "backlog");
    }
  }, [config, enabledStatuses, initialStatus]);

  useEffect(() => {
    const triggers = (config?.triggers[initialStatus] ?? []).filter(
      (trigger) => trigger.taskType === initialTaskType,
    );
    setCheckedTriggers(new Set(triggers.map((trigger) => trigger.id)));
  }, [config, initialStatus, initialTaskType]);

  const selectedProject =
    board?.projects.find((project) => project.id === selectedProjectId) ?? null;
  const linked = selectedProject?.linkedBbProjectId !== null && selectedProject !== null;
  const defaultsReady = config !== null && isDefaultsReady(config.defaults);
  const triggersForStatus = useMemo(
    () =>
      (config?.triggers[initialStatus] ?? []).filter(
        (trigger) => trigger.taskType === initialTaskType,
      ),
    [config, initialStatus, initialTaskType],
  );
  const canStart = linked && defaultsReady;
  const selectedTriggerIds = useMemo(
    () =>
      canStart
        ? triggersForStatus
            .filter((trigger) => checkedTriggers.has(trigger.id))
            .map((trigger) => trigger.id)
        : [],
    [canStart, triggersForStatus, checkedTriggers],
  );
  const statusValue = enabledStatuses.includes(initialStatus)
    ? initialStatus
    : (enabledStatuses[0] ?? "");

  const createTask = async () => {
    if (creating || voiceActive) return;
    setActionError(null);
    setNotice(null);
    if (taskTitleFromPrompt(promptText) === null) {
      setActionError("Write a task prompt first.");
      return;
    }
    if (selectedProjectId === null) {
      setActionError("Create a Tasks project in Tasks first.");
      return;
    }
    const projectId = selectedProjectId;
    setCreating(true);
    try {
      const result = await rpc.call("quick_add", {
        projectId,
        prompt: promptText,
        status: initialStatus,
        taskType: initialTaskType,
        triggerIds: selectedTriggerIds,
      });
      setPromptText("");
      setVoiceActive(false);
      setNotice(runNotice(`Created ${result.task.key}`, result.runs));
      await refreshBoard(projectId);
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setCreating(false);
    }
  };

  const handleCreateSubmit = (event: FormEvent) => {
    event.preventDefault();
    void createTask();
  };

  const selectStatus = (next: TaskStatus) => {
    setInitialStatus(next);
    const triggers = (config?.triggers[next] ?? []).filter(
      (trigger) => trigger.taskType === initialTaskType,
    );
    setCheckedTriggers(new Set(triggers.map((trigger) => trigger.id)));
  };

  const selectTaskType = (next: TaskType) => {
    setInitialTaskType(next);
    const triggers = (config?.triggers[initialStatus] ?? []).filter(
      (trigger) => trigger.taskType === next,
    );
    setCheckedTriggers(new Set(triggers.map((trigger) => trigger.id)));
  };

  const selectProject = (nextId: string) => {
    selectedProjectRef.current = nextId;
    setSelectedProjectId(nextId);
    setActionError(null);
    setNotice(null);
    void refreshBoard(nextId);
  };

  const moveTask = async (task: BoardTask, status: TaskStatus) => {
    if (movingTaskId !== null || status === task.status) return;
    setMovingTaskId(task.id);
    setActionError(null);
    setNotice(null);
    try {
      const result = await rpc.call("move_task", { taskId: task.id, status });
      setNotice(runNotice(`Moved ${task.key} to ${STATUS_LABELS[status]}`, result.runs));
      await refreshBoard(selectedProjectRef.current);
    } catch (cause) {
      setActionError(errorMessage(cause));
      await refreshBoard(selectedProjectRef.current);
    } finally {
      setMovingTaskId(null);
    }
  };

  const openSettings = () => navigate.experimental_toSettings();

  return (
    <PageFrame wide>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Add a task, then let its triggers start it.
        </p>
        <button type="button" className={SECONDARY_BUTTON} onClick={openSettings}>
          Settings
        </button>
      </div>

      {configError === null ? null : <Alert>{configError}</Alert>}
      {boardError === null ? null : <Alert>{boardError}</Alert>}
      {actionError === null ? null : <Alert>{actionError}</Alert>}
      {notice === null ? null : (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}

      <form
        aria-label="Quick add task"
        onSubmit={handleCreateSubmit}
        className="space-y-3 rounded-lg border border-border p-3"
      >
        <VoiceInputTextarea
          aria-label="Task prompt"
          placeholder="Describe a task to add…"
          value={promptText}
          disabled={creating}
          onValueChange={setPromptText}
          onVoiceInputActiveChange={setVoiceActive}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              !voiceActive
            ) {
              event.preventDefault();
              void createTask();
            }
          }}
          className={TEXTAREA_CLASS}
        />
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Tasks project"
            value={selectedProjectId ?? ""}
            disabled={(board?.projects.length ?? 0) === 0}
            onChange={(event) => selectProject(event.target.value)}
            className={`${SELECT_CLASS} max-w-56`}
          >
            {(board?.projects.length ?? 0) === 0 ? (
              <option value="">
                {loading
                  ? "Loading projects…"
                  : boardError !== null
                    ? "Projects unavailable"
                    : "No Tasks projects"}
              </option>
            ) : null}
            {(board?.projects ?? []).map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
                {project.linkedBbProjectId === null ? " (not linked)" : ""}
              </option>
            ))}
          </select>
          <select
            aria-label="Initial status"
            value={statusValue}
            disabled={enabledStatuses.length === 0}
            onChange={(event) => selectStatus(event.target.value as TaskStatus)}
            className={SELECT_CLASS}
          >
            {enabledStatuses.length === 0 ? (
              <option value="">{config === null ? "Loading…" : "No statuses"}</option>
            ) : null}
            {enabledStatuses.map((status) => (
              <option key={status} value={status}>
                {STATUS_LABELS[status]}
              </option>
            ))}
          </select>
          <select
            aria-label="Task type"
            value={initialTaskType}
            onChange={(event) => selectTaskType(event.target.value as TaskType)}
            className={SELECT_CLASS}
          >
            {TASK_TYPES.map((taskType) => (
              <option key={taskType} value={taskType}>
                {TASK_TYPE_LABELS[taskType]}
              </option>
            ))}
          </select>
          {triggersForStatus.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {triggersForStatus.map((trigger) => (
                <label
                  key={trigger.id}
                  className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={checkedTriggers.has(trigger.id)}
                    disabled={!canStart || creating}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setCheckedTriggers((current) => {
                        const next = new Set(current);
                        if (checked) next.add(trigger.id);
                        else next.delete(trigger.id);
                        return next;
                      });
                    }}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  <span
                    aria-hidden="true"
                    title={TASK_TYPE_LABELS[trigger.taskType]}
                    data-task-type={trigger.taskType}
                    style={{ color: TASK_TYPE_COLORS[trigger.taskType] }}
                    className="inline-flex shrink-0"
                  >
                    <TaskTypeGlyph taskType={trigger.taskType} className="h-3 w-3" />
                  </span>
                  {triggerDisplayName(trigger)}
                </label>
              ))}
            </div>
          ) : null}
          <button
            type="submit"
            className={`${PRIMARY_BUTTON} ml-auto`}
            disabled={
              creating ||
              voiceActive ||
              selectedProjectId === null ||
              promptText.trim() === ""
            }
          >
            {creating ? "Creating…" : "Create task"}
          </button>
        </div>
        {selectedProject !== null && !linked ? (
          <p className="text-xs text-muted-foreground">
            Link this Tasks project to a BB project in Tasks to run triggers.
          </p>
        ) : config !== null && !defaultsReady ? (
          <p className="text-xs text-muted-foreground">
            Choose a default provider and model in Settings before starting threads.{" "}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={openSettings}
            >
              Open settings
            </button>
          </p>
        ) : null}
      </form>

      {config === null ? null : (
        <section aria-label="Task board" className="space-y-2">
          {board === null ? (
            loading ? (
              <p className="text-sm text-muted-foreground">Loading tasks…</p>
            ) : null
          ) : board.projects.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              No Tasks projects yet. Create one in Tasks to get started.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <div
                className="grid gap-3"
                style={{
                  gridTemplateColumns: `repeat(${enabledStatuses.length}, minmax(220px, 1fr))`,
                }}
              >
                {enabledStatuses.map((status) => {
                  const tasks = board.tasks.filter((task) => task.status === status);
                  return (
                    <section
                      key={status}
                      aria-label={`${STATUS_LABELS[status]} tasks`}
                      className="space-y-2 rounded-lg border border-border p-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-xs font-medium">{STATUS_LABELS[status]}</h2>
                        <span className="text-xs text-muted-foreground">{tasks.length}</span>
                      </div>
                      {tasks.length === 0 ? (
                        <p className="text-xs text-muted-foreground">No tasks</p>
                      ) : (
                        <div className="space-y-2">
                          {tasks.map((task) => (
                            <article
                              key={task.id}
                              className="space-y-1.5 rounded-md border border-border p-2"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                  {task.key}
                                </span>
                                <TaskTypeBadge taskType={task.taskType} />
                                <span className="min-w-0 break-words text-sm font-medium">
                                  {task.title}
                                </span>
                              </div>
                              {task.runs.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {task.runs.map((run) => (
                                    <RunChip
                                      key={run.id}
                                      run={run}
                                      taskKey={task.key}
                                      onOpenThread={(threadId) =>
                                        navigate.toThread(threadId, { split: true })
                                      }
                                    />
                                  ))}
                                </div>
                              ) : null}
                              <select
                                aria-label={`Status for ${task.key}`}
                                value={task.status}
                                disabled={movingTaskId !== null}
                                onChange={(event) => {
                                  const next = event.target.value as TaskStatus;
                                  if (next !== task.status) void moveTask(task, next);
                                }}
                                className={`${SELECT_CLASS} w-full text-xs`}
                              >
                                {TASK_STATUSES.map((option) => (
                                  <option key={option} value={option}>
                                    {STATUS_LABELS[option]}
                                  </option>
                                ))}
                              </select>
                            </article>
                          ))}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}
    </PageFrame>
  );
}

function TriggerEditor({
  statusLabel,
  index,
  trigger,
  skills,
  onChange,
  onRemove,
}: {
  statusLabel: string;
  index: number;
  trigger: Trigger;
  skills: SkillOption[] | null;
  onChange: (next: Trigger) => void;
  onRemove: () => void;
}) {
  const validMentions = useMemo(
    () => reconcilePromptMentions(trigger.prompt.text, trigger.prompt.mentions),
    [trigger.prompt],
  );
  const skillValue = (skill: SkillOption) => `${skill.origin}:${skill.name}`;
  const handleAddSkill = (value: string) => {
    if (value === "") return;
    const skill = skills?.find((entry) => skillValue(entry) === value);
    if (skill === undefined) return;
    onChange({ ...trigger, prompt: addSkillMention(trigger.prompt, skill) });
  };

  return (
    <div className="space-y-1.5 rounded-md border border-border p-2">
      <div className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          style={{ color: TASK_TYPE_COLORS[trigger.taskType] }}
          className="inline-flex shrink-0"
        >
          <TaskTypeGlyph taskType={trigger.taskType} />
        </span>
        <select
          aria-label={`${statusLabel} trigger ${index + 1} task type`}
          value={trigger.taskType}
          onChange={(event) =>
            onChange({ ...trigger, taskType: event.target.value as TaskType })
          }
          className={`${SELECT_CLASS} text-xs`}
        >
          {TASK_TYPES.map((taskType) => (
            <option key={taskType} value={taskType}>
              {TASK_TYPE_LABELS[taskType]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          aria-label={`${statusLabel} trigger ${index + 1} name`}
          placeholder="Name (optional)"
          value={trigger.name}
          maxLength={120}
          onChange={(event) => onChange({ ...trigger, name: event.target.value })}
          className={`${INPUT_CLASS} min-w-0 flex-1`}
        />
        <button
          type="button"
          className={SECONDARY_BUTTON_SMALL}
          aria-label={`Remove ${statusLabel} trigger ${index + 1}`}
          onClick={onRemove}
        >
          Remove
        </button>
      </div>
      <VoiceInputTextarea
        aria-label={`${statusLabel} trigger ${index + 1} prompt`}
        placeholder="Describe what this trigger's thread should do. Add skills with the picker below."
        value={trigger.prompt.text}
        onValueChange={(text) =>
          onChange({ ...trigger, prompt: { text, mentions: trigger.prompt.mentions } })
        }
        className={TEXTAREA_CLASS}
      />
      {validMentions.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {validMentions.map((mention) => (
            <span
              key={`${mention.start}:${mention.end}:${mention.resource.name}`}
              className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-xs font-medium"
            >
              /{mention.resource.name}
              <button
                type="button"
                aria-label={`Remove skill ${mention.resource.name}`}
                className="text-muted-foreground hover:text-foreground"
                onClick={() =>
                  onChange({ ...trigger, prompt: removeSkillMention(trigger.prompt, mention) })
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={`Add skill to ${statusLabel} trigger ${index + 1}`}
          value=""
          disabled={skills === null || skills.length === 0}
          onChange={(event) => handleAddSkill(event.target.value)}
          className={`${SELECT_CLASS} max-w-full text-xs`}
        >
          <option value="">
            {skills === null
              ? "Loading skills…"
              : skills.length === 0
                ? "No skills available"
                : "Add skill…"}
          </option>
          {(skills ?? []).map((skill) => (
            <option key={skillValue(skill)} value={skillValue(skill)}>
              {skill.name} ({skill.origin}
              {skill.description ? ` — ${clipText(skill.description, 48)}` : ""})
            </option>
          ))}
        </select>
      </div>
      <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={trigger.firstEntryOnly}
          aria-label={`${statusLabel} trigger ${index + 1} only create a thread on first entry`}
          onChange={(event) =>
            onChange({ ...trigger, firstEntryOnly: event.target.checked })
          }
          className="h-3.5 w-3.5 accent-primary"
        />
        Only create a thread on first entry into this status
      </label>
    </div>
  );
}

function ThinFactorySettings() {
  const rpc = useRpc<typeof rpcContract>();
  const [draft, setDraft] = useState<ThinFactoryConfig | null>(null);
  const [skills, setSkills] = useState<SkillOption[] | null>(null);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const result = await rpc.call("config_get", null);
        if (active) {
          setDraft(result.config);
          setLoadError(null);
        }
      } catch (cause) {
        if (active) setLoadError(errorMessage(cause));
      }
    })();
    void (async () => {
      try {
        const result = await rpc.call("skills_list", null);
        if (active) {
          setSkills(result.skills);
          setSkillsError(null);
        }
      } catch (cause) {
        if (active) {
          setSkills([]);
          setSkillsError(errorMessage(cause));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [rpc]);

  if (draft === null) {
    return loadError === null ? (
      <p className="text-sm text-muted-foreground">Loading settings…</p>
    ) : (
      <Alert>{loadError}</Alert>
    );
  }

  const enabledOrder = enabledStatusesInOrder(draft);

  const onProviderModelChange = (next: ExperimentalProviderModelPickerValue) => {
    setDraft((current) => {
      if (current === null) return null;
      const defaults: ThreadDefaults = {
        providerId: next.providerId,
        model: next.model,
        reasoningLevel: next.reasoningLevel,
        permissionMode: current.defaults.permissionMode,
        ...(next.serviceTier !== undefined ? { serviceTier: next.serviceTier } : {}),
      };
      return { ...current, defaults };
    });
    setNotice(null);
  };

  const setPermissionMode = (mode: ThreadDefaults["permissionMode"]) => {
    setDraft((current) =>
      current === null
        ? null
        : { ...current, defaults: { ...current.defaults, permissionMode: mode } },
    );
    setNotice(null);
  };

  const toggleStatus = (status: TaskStatus, checked: boolean) => {
    setDraft((current) => {
      if (current === null) return null;
      const enabledStatuses = checked
        ? TASK_STATUSES.filter(
            (entry) => current.enabledStatuses.includes(entry) || entry === status,
          )
        : current.enabledStatuses.filter((entry) => entry !== status);
      return { ...current, enabledStatuses };
    });
    setNotice(null);
  };

  const addTrigger = (status: TaskStatus) => {
    setDraft((current) => {
      if (current === null) return null;
      const trigger: Trigger = {
        id: createTriggerId(),
        name: "",
        taskType: DEFAULT_TASK_TYPE,
        prompt: { text: "", mentions: [] },
        firstEntryOnly: true,
      };
      return {
        ...current,
        triggers: { ...current.triggers, [status]: [...current.triggers[status], trigger] },
      };
    });
    setNotice(null);
  };

  const replaceTrigger = (status: TaskStatus, triggerId: string, next: Trigger) => {
    setDraft((current) => {
      if (current === null) return null;
      return {
        ...current,
        triggers: {
          ...current.triggers,
          [status]: current.triggers[status].map((trigger) =>
            trigger.id === triggerId ? next : trigger,
          ),
        },
      };
    });
    setNotice(null);
  };

  const removeTrigger = (status: TaskStatus, triggerId: string) => {
    setDraft((current) => {
      if (current === null) return null;
      return {
        ...current,
        triggers: {
          ...current.triggers,
          [status]: current.triggers[status].filter((trigger) => trigger.id !== triggerId),
        },
      };
    });
    setNotice(null);
  };

  const save = async () => {
    if (saving) return;
    setSaveError(null);
    setNotice(null);
    const normalized: ThinFactoryConfig = {
      defaults: {
        ...draft.defaults,
        providerId: draft.defaults.providerId.trim(),
        model: draft.defaults.model.trim(),
      },
      enabledStatuses: TASK_STATUSES.filter((status) =>
        draft.enabledStatuses.includes(status),
      ),
      triggers: Object.fromEntries(
        TASK_STATUSES.map((status) => [
          status,
          draft.triggers[status].map((trigger) => ({
            ...trigger,
            name: trigger.name.trim(),
            prompt: {
              text: trigger.prompt.text,
              mentions: reconcilePromptMentions(
                trigger.prompt.text,
                trigger.prompt.mentions,
              ),
            },
          })),
        ]),
      ) as Record<TaskStatus, Trigger[]>,
    };
    if (normalized.enabledStatuses.length === 0) {
      setSaveError("Enable at least one status.");
      return;
    }
    if (
      normalized.enabledStatuses.some((status) =>
        normalized.triggers[status].some((trigger) => trigger.prompt.text.trim() === ""),
      )
    ) {
      setSaveError("Fill in or remove empty trigger prompts before saving.");
      return;
    }
    const hasEnabledTriggers = normalized.enabledStatuses.some(
      (status) => normalized.triggers[status].length > 0,
    );
    if (hasEnabledTriggers && !isDefaultsReady(normalized.defaults)) {
      setSaveError("Choose a default provider and model before saving triggers.");
      return;
    }
    setSaving(true);
    try {
      const result = await rpc.call("config_set", { config: normalized });
      setDraft(result.config);
      setNotice("Saved.");
    } catch (cause) {
      setSaveError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <div className="text-sm font-medium">Thread defaults</div>
        <p className="text-xs text-muted-foreground">
          Every thread started by a trigger uses these settings in the project&apos;s
          default environment, like a new BB thread.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <ProviderModelPicker
            value={{
              providerId: draft.defaults.providerId,
              model: draft.defaults.model,
              reasoningLevel: draft.defaults.reasoningLevel,
              ...(draft.defaults.serviceTier !== undefined
                ? { serviceTier: draft.defaults.serviceTier }
                : {}),
            }}
            onChange={onProviderModelChange}
          />
          {draft.defaults.providerId.trim() === "" ? (
            <span className="text-xs text-muted-foreground">
              Pick a provider and model first.
            </span>
          ) : (
            <PermissionModePicker
              providerId={draft.defaults.providerId}
              value={draft.defaults.permissionMode}
              onChange={setPermissionMode}
            />
          )}
        </div>
      </section>

      <section className="space-y-2">
        <div className="text-sm font-medium">Statuses to use</div>
        <p className="text-xs text-muted-foreground">
          Enabled statuses show on the board and in quick-add. Unchecked statuses keep their
          triggers but do not show or start them.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {TASK_STATUSES.map((status) => {
            const checked = draft.enabledStatuses.includes(status);
            return (
              <label
                key={status}
                className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-sm"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={checked && draft.enabledStatuses.length === 1}
                  onChange={(event) => toggleStatus(status, event.target.checked)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                {STATUS_LABELS[status]}
              </label>
            );
          })}
        </div>
      </section>

      <section className="space-y-2">
        <div className="text-sm font-medium">Triggers</div>
        <p className="text-xs text-muted-foreground">
          Triggers start threads automatically when a task enters an enabled status.
        </p>
        {skillsError === null ? null : (
          <p className="text-xs text-destructive">Skills unavailable: {skillsError}</p>
        )}
        {enabledOrder.map((status) => (
          <div key={status} className="space-y-2 rounded-lg border border-border p-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-medium">{STATUS_LABELS[status]}</div>
              <button
                type="button"
                className={SECONDARY_BUTTON_SMALL}
                aria-label={`Add trigger for ${STATUS_LABELS[status]}`}
                onClick={() => addTrigger(status)}
              >
                Add trigger
              </button>
            </div>
            {draft.triggers[status].length === 0 ? (
              <p className="text-xs text-muted-foreground">No triggers.</p>
            ) : (
              <div className="space-y-2">
                {draft.triggers[status].map((trigger, index) => (
                  <TriggerEditor
                    key={trigger.id}
                    statusLabel={STATUS_LABELS[status]}
                    index={index}
                    trigger={trigger}
                    skills={skills}
                    onChange={(next) => replaceTrigger(status, trigger.id, next)}
                    onRemove={() => removeTrigger(status, trigger.id)}
                  />
                ))}
              </div>
            )}
          </div>
        ))}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={PRIMARY_BUTTON}
          disabled={saving}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save settings"}
        </button>
        {notice === null ? null : (
          <span role="status" className="text-xs text-muted-foreground">
            {notice}
          </span>
        )}
      </div>
      {saveError === null ? null : <Alert>{saveError}</Alert>}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "thin-factory",
    title: "Thin Factory",
    icon: "thin-factory/robot-factory",
    path: "thin-factory",
    component: ThinFactoryPage,
  });
  app.slots.settingsSection({
    id: "thin-factory",
    title: "Thin Factory",
    description:
      "Default model, statuses, and the triggers that start threads when a task enters a status.",
    component: ThinFactorySettings,
  });
});
