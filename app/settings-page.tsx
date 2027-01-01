import { useEffect, useState } from "react";
import {
  experimental_PermissionModePicker as PermissionModePicker,
  experimental_ProviderModelPicker as ProviderModelPicker,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { ExperimentalProviderModelPickerValue } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server/contract";
import {
  DEFAULT_TASK_TYPE,
  DEFAULT_THREAD_MODE,
  DEFAULT_TRIGGER_ENVIRONMENT,
  TASK_STATUSES,
  enabledStatusesInOrder,
  isDefaultsReady,
  isModelReady,
  type SkillOption,
  type TaskStatus,
  type ThinFactoryConfig,
  type ThreadDefaults,
  type Trigger,
} from "../shared/model";
import { createTriggerId, reconcilePromptMentions } from "../shared/prompt";
import { errorMessage } from "../shared/util";
import { STATUS_LABELS } from "./labels";
import { PRIMARY_BUTTON, SECONDARY_BUTTON_SMALL } from "./styles";
import { Alert } from "./components/layout";
import { TriggerEditor } from "./trigger-editor";

export function ThinFactorySettings() {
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

  const setAutoArchiveDays = (autoArchiveDays: number) => {
    setDraft((current) => (current === null ? null : { ...current, autoArchiveDays }));
    setNotice(null);
  };

  const addTrigger = (status: TaskStatus) => {
    setDraft((current) => {
      if (current === null) return null;
      const trigger: Trigger = {
        id: createTriggerId(),
        name: "",
        taskType: DEFAULT_TASK_TYPE,
        environment: DEFAULT_TRIGGER_ENVIRONMENT,
        mode: DEFAULT_THREAD_MODE,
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
      autoArchiveDays: draft.autoArchiveDays,
      triggers: Object.fromEntries(
        TASK_STATUSES.map((status) => [
          status,
          draft.triggers[status].map((trigger) => {
            const { model, ...rest } = trigger;
            return {
              ...rest,
              name: trigger.name.trim(),
              prompt: {
                text: trigger.prompt.text,
                mentions: reconcilePromptMentions(
                  trigger.prompt.text,
                  trigger.prompt.mentions,
                ),
              },
              ...(model === undefined
                ? {}
                : {
                    model: {
                      providerId: model.providerId.trim(),
                      model: model.model.trim(),
                      reasoningLevel: model.reasoningLevel.trim(),
                      ...(model.serviceTier !== undefined && model.serviceTier !== ""
                        ? { serviceTier: model.serviceTier }
                        : {}),
                    },
                  }),
            };
          }),
        ]),
      ) as Record<TaskStatus, Trigger[]>,
    };
    if (!Number.isSafeInteger(normalized.autoArchiveDays) || normalized.autoArchiveDays < 0) {
      setSaveError("Auto-archive days must be a whole number of 0 or more.");
      return;
    }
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
    if (
      normalized.enabledStatuses.some((status) =>
        normalized.triggers[status].some(
          (trigger) => trigger.model !== undefined && !isModelReady(trigger.model),
        ),
      )
    ) {
      setSaveError("Choose a provider and model for each trigger model override.");
      return;
    }
    const needsDefaultModel = normalized.enabledStatuses.some((status) =>
      normalized.triggers[status].some((trigger) => trigger.model === undefined),
    );
    if (needsDefaultModel && !isDefaultsReady(normalized.defaults)) {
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
          default environment, like a new BB thread, unless the trigger overrides its model.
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
        <label htmlFor="thin-factory-auto-archive-days" className="text-sm font-medium">
          Auto-archive after (days)
        </label>
        <p className="text-xs text-muted-foreground">
          Archive tasks that have stayed Done or Canceled for this many days. Use 0 to disable
          auto-archive.
        </p>
        <input
          id="thin-factory-auto-archive-days"
          type="number"
          min={0}
          step={1}
          value={draft.autoArchiveDays}
          onChange={(event) =>
            setAutoArchiveDays(event.target.value === "" ? 0 : Number(event.target.value))
          }
          className="w-28 rounded-md border border-border bg-background px-2 py-1 text-sm"
        />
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
              <div className="text-lg font-semibold">{STATUS_LABELS[status]}</div>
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
                    defaults={draft.defaults}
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
