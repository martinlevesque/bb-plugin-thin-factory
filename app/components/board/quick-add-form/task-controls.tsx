import type {
  BoardData,
  ModelSelection,
  TaskStatus,
  TaskType,
  ThreadDefaults,
  Trigger,
} from "../../../../shared/model";
import { TASK_TYPES } from "../../../../shared/model";
import { triggerDisplayName } from "../../../../shared/prompt";
import {
  STATUS_LABELS,
  TASK_TYPE_LABELS,
  TRIGGER_TASK_TYPE_COLORS,
  TRIGGER_TASK_TYPE_LABELS,
} from "../../../labels";
import { PRIMARY_BUTTON, SELECT_CLASS } from "../../../styles";
import { ModelOverridePicker } from "../../model-override-picker";
import { TaskTypeGlyph } from "../../task-type";

interface TaskControlsProps {
  board: BoardData | null;
  configLoaded: boolean;
  loading: boolean;
  boardError: string | null;
  selectedProjectId: string | null;
  statusValue: string;
  enabledStatuses: readonly TaskStatus[];
  initialTaskType: TaskType;
  defaults: ThreadDefaults;
  model: ModelSelection | null;
  triggers: readonly Trigger[];
  uncheckedTriggers: ReadonlySet<string>;
  canCreate: boolean;
  canStart: boolean;
  creating: boolean;
  voiceActive: boolean;
  promptEmpty: boolean;
  onSelectProject: (projectId: string) => void;
  onSelectStatus: (status: TaskStatus) => void;
  onSelectTaskType: (taskType: TaskType) => void;
  onSelectModel: (model: ModelSelection | null) => void;
  onToggleTrigger: (triggerId: string, checked: boolean) => void;
}

export function TaskControls({
  board,
  configLoaded,
  loading,
  boardError,
  selectedProjectId,
  statusValue,
  enabledStatuses,
  initialTaskType,
  defaults,
  model,
  triggers,
  uncheckedTriggers,
  canCreate,
  canStart,
  creating,
  voiceActive,
  promptEmpty,
  onSelectProject,
  onSelectStatus,
  onSelectTaskType,
  onSelectModel,
  onToggleTrigger,
}: TaskControlsProps) {
  return (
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
        onChange={(event) => onSelectStatus(event.target.value as TaskStatus)}
        className={SELECT_CLASS}
      >
        {enabledStatuses.length === 0 ? (
          <option value="">{configLoaded ? "No statuses" : "Loading…"}</option>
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
        onChange={(event) => onSelectTaskType(event.target.value as TaskType)}
        className={SELECT_CLASS}
      >
        {TASK_TYPES.map((taskType) => (
          <option key={taskType} value={taskType}>
            {TASK_TYPE_LABELS[taskType]}
          </option>
        ))}
      </select>
      {configLoaded ? (
        <ModelOverridePicker
          label="Model for new task"
          defaults={defaults}
          value={model}
          disabled={creating}
          allowDefaultReset={false}
          routing={
            selectedProjectId === null
              ? undefined
              : { kind: "project", projectId: selectedProjectId }
          }
          onChange={onSelectModel}
        />
      ) : null}
      {triggers.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {triggers.map((trigger) => (
            <label
              key={trigger.id}
              className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs"
            >
              <input
                type="checkbox"
                checked={!uncheckedTriggers.has(trigger.id)}
                disabled={!canStart || creating}
                onChange={(event) => onToggleTrigger(trigger.id, event.target.checked)}
                className="h-3.5 w-3.5 accent-primary"
              />
              <span
                aria-hidden="true"
                title={TRIGGER_TASK_TYPE_LABELS[trigger.taskType]}
                data-task-type={trigger.taskType}
                style={{ color: TRIGGER_TASK_TYPE_COLORS[trigger.taskType] }}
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
          !canCreate ||
          promptEmpty
        }
      >
        {creating ? "Creating…" : "Create task"}
      </button>
    </div>
  );
}
