import {
  THREAD_MODES,
  TRIGGER_TASK_TYPES,
  type ModelSelection,
  type SkillOption,
  type ThreadDefaults,
  type ThreadMode,
  type Trigger,
  type TriggerTaskType,
} from "../shared/model";
import {
  THREAD_MODE_LABELS,
  TRIGGER_TASK_TYPE_COLORS,
  TRIGGER_TASK_TYPE_LABELS,
} from "./labels";
import { INPUT_CLASS, SECONDARY_BUTTON_SMALL, SELECT_CLASS, TEXTAREA_CLASS } from "./styles";
import { MentionChips } from "./components/mention-chips";
import { ModelOverridePicker } from "./components/model-override-picker";
import { SkillMentionTextarea } from "./components/skill-mention-textarea";
import { TaskTypeGlyph } from "./components/task-type";
import { ThreadEnvironmentSelect } from "./components/thread-environment-select";

export function TriggerEditor({
  statusLabel,
  index,
  trigger,
  defaults,
  skills,
  onChange,
  onRemove,
}: {
  statusLabel: string;
  index: number;
  trigger: Trigger;
  defaults: ThreadDefaults;
  skills: SkillOption[] | null;
  onChange: (next: Trigger) => void;
  onRemove: () => void;
}) {
  const updateModel = (model: ModelSelection | null) => {
    if (model === null) {
      const next = { ...trigger };
      delete next.model;
      onChange(next);
      return;
    }
    onChange({ ...trigger, model });
  };

  return (
    <div className="space-y-1.5 rounded-md border border-border p-2">
      <div className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          style={{ color: TRIGGER_TASK_TYPE_COLORS[trigger.taskType] }}
          className="inline-flex shrink-0"
        >
          <TaskTypeGlyph taskType={trigger.taskType} />
        </span>
        <select
          aria-label={`${statusLabel} trigger ${index + 1} task type`}
          value={trigger.taskType}
          onChange={(event) =>
            onChange({ ...trigger, taskType: event.target.value as TriggerTaskType })
          }
          className={`${SELECT_CLASS} text-xs`}
        >
          {TRIGGER_TASK_TYPES.map((taskType) => (
            <option key={taskType} value={taskType}>
              {TRIGGER_TASK_TYPE_LABELS[taskType]}
            </option>
          ))}
        </select>
        <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          Environment:
          <ThreadEnvironmentSelect
            ariaLabel={`${statusLabel} trigger ${index + 1} environment`}
            value={trigger.environment}
            onChange={(environment) => onChange({ ...trigger, environment })}
            className="text-xs"
          />
        </label>
        <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          Thread mode:
          <select
            aria-label={`${statusLabel} trigger ${index + 1} thread mode`}
            value={trigger.mode}
            onChange={(event) =>
              onChange({ ...trigger, mode: event.target.value as ThreadMode })
            }
            className={`${SELECT_CLASS} text-xs`}
          >
            {THREAD_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {THREAD_MODE_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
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
      <ModelOverridePicker
        label={`${statusLabel} trigger ${index + 1} model`}
        defaults={defaults}
        value={trigger.model ?? null}
        onChange={updateModel}
      />
      <SkillMentionTextarea
        aria-label={`${statusLabel} trigger ${index + 1} prompt`}
        placeholder="Describe what this trigger's thread should do. Type / to add a skill."
        skills={skills}
        value={trigger.prompt}
        onValueChange={(prompt) => onChange({ ...trigger, prompt })}
        className={TEXTAREA_CLASS}
      />
      <MentionChips
        prompt={trigger.prompt}
        onChange={(prompt) => onChange({ ...trigger, prompt })}
      />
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
