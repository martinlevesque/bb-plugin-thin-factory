import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  experimental_VoiceInputTextarea as VoiceInputTextarea,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server/contract";
import {
  DEFAULT_TASK_TYPE,
  TASK_STATUSES,
  TASK_TYPES,
  enabledStatusesInOrder,
  isDefaultsReady,
  type BoardData,
  type BoardTask,
  type TaskStatus,
  type TaskType,
  type ThinFactoryConfig,
} from "../shared/model";
import { errorMessage } from "../shared/util";
import { taskTitleFromPrompt, triggerDisplayName } from "../shared/prompt";
import { STATUS_LABELS, TASK_TYPE_COLORS, TASK_TYPE_LABELS } from "./labels";
import { PRIMARY_BUTTON, SECONDARY_BUTTON, SELECT_CLASS, TEXTAREA_CLASS } from "./styles";
import { Alert, PageFrame } from "./components/layout";
import { RunChip } from "./components/run-chip";
import { TaskTypeBadge, TaskTypeGlyph } from "./components/task-type";

function runNotice(action: string, runs: BoardData["tasks"][number]["runs"]): string {
  const started = runs.filter((run) => run.state === "started").length;
  const failed = runs.length - started;
  const parts = [action];
  if (started > 0) parts.push(`started ${started} thread${started === 1 ? "" : "s"}`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(" · ");
}

export function ThinFactoryPage() {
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
