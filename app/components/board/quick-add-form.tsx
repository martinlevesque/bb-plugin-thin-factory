import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { experimental_VoiceInputTextarea as VoiceInputTextarea } from "@get-bb/plugin-sdk/app";
import {
  DEFAULT_TASK_TYPE,
  NO_LINKED_TASKS_PROJECT_MESSAGE,
  TASK_TYPES,
  type BoardData,
  type BoardProject,
  type TaskStatus,
  type TaskType,
  type ThinFactoryConfig,
} from "../../../shared/model";
import { triggerDisplayName } from "../../../shared/prompt";
import { STATUS_LABELS, TASK_TYPE_COLORS, TASK_TYPE_LABELS } from "../../labels";
import { PRIMARY_BUTTON, SELECT_CLASS, TEXTAREA_CLASS } from "../../styles";
import { TaskTypeGlyph } from "../task-type";
import type { QuickAddInput } from "../../use-board-state";

interface QuickAddFormProps {
  config: ThinFactoryConfig | null;
  board: BoardData | null;
  enabledStatuses: TaskStatus[];
  selectedProjectId: string | null;
  selectedProject: BoardProject | null;
  linked: boolean;
  defaultsReady: boolean;
  loading: boolean;
  boardError: string | null;
  onSelectProject: (projectId: string) => void;
  onCreate: (input: QuickAddInput) => Promise<boolean>;
  onOpenSettings: () => void;
}

export function QuickAddForm({
  config,
  board,
  enabledStatuses,
  selectedProjectId,
  selectedProject,
  linked,
  defaultsReady,
  loading,
  boardError,
  onSelectProject,
  onCreate,
  onOpenSettings,
}: QuickAddFormProps) {
  const [promptText, setPromptText] = useState("");
  const [voiceActive, setVoiceActive] = useState(false);
  const [creating, setCreating] = useState(false);
  const [initialStatus, setInitialStatus] = useState<TaskStatus>("backlog");
  const [initialTaskType, setInitialTaskType] = useState<TaskType>(DEFAULT_TASK_TYPE);
  const [uncheckedTriggers, setUncheckedTriggers] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (config === null) return;
    if (!config.enabledStatuses.includes(initialStatus)) {
      setInitialStatus(enabledStatuses[0] ?? "backlog");
    }
  }, [config, enabledStatuses, initialStatus]);

  useEffect(() => {
    setUncheckedTriggers(new Set());
  }, [config, initialStatus, initialTaskType]);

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
            .filter((trigger) => !uncheckedTriggers.has(trigger.id))
            .map((trigger) => trigger.id)
        : [],
    [canStart, triggersForStatus, uncheckedTriggers],
  );
  const statusValue = enabledStatuses.includes(initialStatus)
    ? initialStatus
    : (enabledStatuses[0] ?? "");

  const createTask = async () => {
    if (creating || voiceActive) return;
    setCreating(true);
    try {
      const created = await onCreate({
        prompt: promptText,
        status: initialStatus,
        taskType: initialTaskType,
        triggerIds: selectedTriggerIds,
      });
      if (created) {
        setPromptText("");
        setVoiceActive(false);
      }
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
    setUncheckedTriggers(new Set());
  };

  const selectTaskType = (next: TaskType) => {
    setInitialTaskType(next);
    setUncheckedTriggers(new Set());
  };

  return (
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
          aria-label="BB project"
          value={selectedProjectId ?? ""}
          disabled={(board?.projects.length ?? 0) === 0}
          onChange={(event) => onSelectProject(event.target.value)}
          className={`${SELECT_CLASS} max-w-56`}
        >
          {(board?.projects.length ?? 0) === 0 ? (
            <option value="">
              {loading
                ? "Loading projects…"
                : boardError !== null
                  ? "Projects unavailable"
                  : "No BB projects"}
            </option>
          ) : null}
          {(board?.projects ?? []).map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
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
                  checked={!uncheckedTriggers.has(trigger.id)}
                  disabled={!canStart || creating}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setUncheckedTriggers((current) => {
                      const next = new Set(current);
                      if (checked) next.delete(trigger.id);
                      else next.add(trigger.id);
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
            !linked ||
            promptText.trim() === ""
          }
        >
          {creating ? "Creating…" : "Create task"}
        </button>
      </div>
      {selectedProject !== null && !linked ? (
        <p className="text-xs text-muted-foreground">{NO_LINKED_TASKS_PROJECT_MESSAGE}</p>
      ) : config !== null && !defaultsReady ? (
        <p className="text-xs text-muted-foreground">
          Choose a default provider and model in Settings before starting threads.{" "}
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={onOpenSettings}
          >
            Open settings
          </button>
        </p>
      ) : null}
    </form>
  );
}
