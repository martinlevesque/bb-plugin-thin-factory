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
  STATUS_LABELS,
  TASK_STATUSES,
  addSkillMention,
  clipText,
  createStarterId,
  enabledStatusesInOrder,
  errorMessage,
  isDefaultsReady,
  reconcilePromptMentions,
  removeSkillMention,
  starterDisplayName,
  taskTitleFromPrompt,
  type BoardData,
  type BoardRun,
  type BoardTask,
  type SkillOption,
  type Starter,
  type TaskStatus,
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
        aria-label={`Open thread ${run.starterName} for ${taskKey}`}
        title={`Open thread: ${run.starterName} · ${statusLabel}`}
        className="inline-flex max-w-full items-center gap-1.5 rounded border border-border px-1.5 py-0.5 text-left text-xs hover:bg-state-hover"
        onClick={() => onOpenThread(run.threadId!)}
      >
        <RunStatusIcon status={status} />
        <span className="min-w-0 truncate">{run.starterName}</span>
      </button>
    );
  }

  return (
    <span
      title={run.error ?? statusLabel}
      className="inline-flex max-w-full items-center gap-1.5 rounded border border-destructive/40 px-1.5 py-0.5 text-xs text-destructive"
    >
      <RunStatusIcon status={status} />
      <span className="min-w-0 truncate">{run.starterName}: failed</span>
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
  const [checkedStarters, setCheckedStarters] = useState<Set<string>>(() => new Set());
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
    const starters = config?.starters[initialStatus] ?? [];
    setCheckedStarters(new Set(starters.map((starter) => starter.id)));
  }, [config, initialStatus]);

  const selectedProject =
    board?.projects.find((project) => project.id === selectedProjectId) ?? null;
  const linked = selectedProject?.linkedBbProjectId !== null && selectedProject !== null;
  const defaultsReady = config !== null && isDefaultsReady(config.defaults);
  const startersForStatus = config?.starters[initialStatus] ?? [];
  const canStart = linked && defaultsReady;
  const selectedStarterIds = useMemo(
    () =>
      canStart
        ? startersForStatus
            .filter((starter) => checkedStarters.has(starter.id))
            .map((starter) => starter.id)
        : [],
    [canStart, startersForStatus, checkedStarters],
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
        starterIds: selectedStarterIds,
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
    const starters = config?.starters[next] ?? [];
    setCheckedStarters(new Set(starters.map((starter) => starter.id)));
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
          Add a task, then let its initial threads start it.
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
          {startersForStatus.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {startersForStatus.map((starter) => (
                <label
                  key={starter.id}
                  className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={checkedStarters.has(starter.id)}
                    disabled={!canStart || creating}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setCheckedStarters((current) => {
                        const next = new Set(current);
                        if (checked) next.add(starter.id);
                        else next.delete(starter.id);
                        return next;
                      });
                    }}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  {starterDisplayName(starter)}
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
            Link this Tasks project to a BB project in Tasks to run initial threads.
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
                              <div className="flex items-baseline gap-1.5">
                                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                  {task.key}
                                </span>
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

function StarterEditor({
  statusLabel,
  index,
  starter,
  skills,
  onChange,
  onRemove,
}: {
  statusLabel: string;
  index: number;
  starter: Starter;
  skills: SkillOption[] | null;
  onChange: (next: Starter) => void;
  onRemove: () => void;
}) {
  const validMentions = useMemo(
    () => reconcilePromptMentions(starter.prompt.text, starter.prompt.mentions),
    [starter.prompt],
  );
  const skillValue = (skill: SkillOption) => `${skill.origin}:${skill.name}`;
  const handleAddSkill = (value: string) => {
    if (value === "") return;
    const skill = skills?.find((entry) => skillValue(entry) === value);
    if (skill === undefined) return;
    onChange({ ...starter, prompt: addSkillMention(starter.prompt, skill) });
  };

  return (
    <div className="space-y-1.5 rounded-md border border-border p-2">
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          aria-label={`${statusLabel} starter ${index + 1} name`}
          placeholder="Name (optional)"
          value={starter.name}
          maxLength={120}
          onChange={(event) => onChange({ ...starter, name: event.target.value })}
          className={`${INPUT_CLASS} min-w-0 flex-1`}
        />
        <button
          type="button"
          className={SECONDARY_BUTTON_SMALL}
          aria-label={`Remove ${statusLabel} starter ${index + 1}`}
          onClick={onRemove}
        >
          Remove
        </button>
      </div>
      <VoiceInputTextarea
        aria-label={`${statusLabel} starter ${index + 1} prompt`}
        placeholder="Describe what this initial thread should do. Add skills with the picker below."
        value={starter.prompt.text}
        onValueChange={(text) =>
          onChange({ ...starter, prompt: { text, mentions: starter.prompt.mentions } })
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
                  onChange({ ...starter, prompt: removeSkillMention(starter.prompt, mention) })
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
          aria-label={`Add skill to ${statusLabel} starter ${index + 1}`}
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
          checked={starter.firstEntryOnly}
          aria-label={`${statusLabel} starter ${index + 1} only create a thread on first entry`}
          onChange={(event) =>
            onChange({ ...starter, firstEntryOnly: event.target.checked })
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

  const addStarter = (status: TaskStatus) => {
    setDraft((current) => {
      if (current === null) return null;
      const starter: Starter = {
        id: createStarterId(),
        name: "",
        prompt: { text: "", mentions: [] },
        firstEntryOnly: true,
      };
      return {
        ...current,
        starters: { ...current.starters, [status]: [...current.starters[status], starter] },
      };
    });
    setNotice(null);
  };

  const replaceStarter = (status: TaskStatus, starterId: string, next: Starter) => {
    setDraft((current) => {
      if (current === null) return null;
      return {
        ...current,
        starters: {
          ...current.starters,
          [status]: current.starters[status].map((starter) =>
            starter.id === starterId ? next : starter,
          ),
        },
      };
    });
    setNotice(null);
  };

  const removeStarter = (status: TaskStatus, starterId: string) => {
    setDraft((current) => {
      if (current === null) return null;
      return {
        ...current,
        starters: {
          ...current.starters,
          [status]: current.starters[status].filter((starter) => starter.id !== starterId),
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
      starters: Object.fromEntries(
        TASK_STATUSES.map((status) => [
          status,
          draft.starters[status].map((starter) => ({
            ...starter,
            name: starter.name.trim(),
            prompt: {
              text: starter.prompt.text,
              mentions: reconcilePromptMentions(
                starter.prompt.text,
                starter.prompt.mentions,
              ),
            },
          })),
        ]),
      ) as Record<TaskStatus, Starter[]>,
    };
    if (normalized.enabledStatuses.length === 0) {
      setSaveError("Enable at least one status.");
      return;
    }
    if (
      normalized.enabledStatuses.some((status) =>
        normalized.starters[status].some((starter) => starter.prompt.text.trim() === ""),
      )
    ) {
      setSaveError("Fill in or remove empty initial thread prompts before saving.");
      return;
    }
    const hasEnabledStarters = normalized.enabledStatuses.some(
      (status) => normalized.starters[status].length > 0,
    );
    if (hasEnabledStarters && !isDefaultsReady(normalized.defaults)) {
      setSaveError("Choose a default provider and model before saving initial threads.");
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
          Every initial thread starts with these settings in the project&apos;s default
          environment, like a new BB thread.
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
          initial threads but do not show or start them.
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
        <div className="text-sm font-medium">Initial threads</div>
        <p className="text-xs text-muted-foreground">
          Threads started automatically when a task enters an enabled status.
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
                aria-label={`Add starter for ${STATUS_LABELS[status]}`}
                onClick={() => addStarter(status)}
              >
                Add starter
              </button>
            </div>
            {draft.starters[status].length === 0 ? (
              <p className="text-xs text-muted-foreground">No initial threads.</p>
            ) : (
              <div className="space-y-2">
                {draft.starters[status].map((starter, index) => (
                  <StarterEditor
                    key={starter.id}
                    statusLabel={STATUS_LABELS[status]}
                    index={index}
                    starter={starter}
                    skills={skills}
                    onChange={(next) => replaceStarter(status, starter.id, next)}
                    onRemove={() => removeStarter(status, starter.id)}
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
      "Default model, statuses, and the initial threads started when a task enters a status.",
    component: ThinFactorySettings,
  });
});
