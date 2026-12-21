import { useMemo } from "react";
import {
  TASK_TYPES,
  THREAD_MODES,
  TRIGGER_ENVIRONMENTS,
  type SkillOption,
  type TaskType,
  type ThreadMode,
  type Trigger,
  type TriggerEnvironment,
} from "../shared/model";
import {
  promptMentionDisplayText,
  promptMentionToken,
  reconcilePromptMentions,
  removePromptMention,
} from "../shared/prompt";
import {
  TASK_TYPE_COLORS,
  TASK_TYPE_LABELS,
  THREAD_MODE_LABELS,
  TRIGGER_ENVIRONMENT_LABELS,
} from "./labels";
import { INPUT_CLASS, SECONDARY_BUTTON_SMALL, SELECT_CLASS, TEXTAREA_CLASS } from "./styles";
import { SkillMentionTextarea } from "./components/skill-mention-textarea";
import { TaskTypeGlyph } from "./components/task-type";

export function TriggerEditor({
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
        <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          Environment:
          <select
            aria-label={`${statusLabel} trigger ${index + 1} environment`}
            value={trigger.environment}
            onChange={(event) =>
              onChange({
                ...trigger,
                environment: event.target.value as TriggerEnvironment,
              })
            }
            className={`${SELECT_CLASS} text-xs`}
          >
            {TRIGGER_ENVIRONMENTS.map((environment) => (
              <option key={environment} value={environment}>
                {TRIGGER_ENVIRONMENT_LABELS[environment]}
              </option>
            ))}
          </select>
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
      <SkillMentionTextarea
        aria-label={`${statusLabel} trigger ${index + 1} prompt`}
        placeholder="Describe what this trigger's thread should do. Type / to add a skill."
        skills={skills}
        value={trigger.prompt}
        onValueChange={(prompt) => onChange({ ...trigger, prompt })}
        className={TEXTAREA_CLASS}
      />
      {validMentions.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {validMentions.map((mention) => {
            const token = promptMentionToken(mention.resource);
            const name =
              mention.resource.kind === "thread" ? mention.resource.label : mention.resource.name;
            const kind = mention.resource.kind === "thread" ? "thread" : "skill";
            return (
              <span
                key={`${mention.start}:${mention.end}:${token}`}
                className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-xs font-medium"
              >
                {promptMentionDisplayText(mention.resource)}
                <button
                  type="button"
                  aria-label={`Remove ${kind} ${name}`}
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() =>
                    onChange({ ...trigger, prompt: removePromptMention(trigger.prompt, mention) })
                  }
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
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
