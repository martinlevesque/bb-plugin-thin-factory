import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  experimental_threadDisplayTitle as threadDisplayTitle,
  experimental_usePluginId as usePluginId,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../../server/contract";
import {
  DEFAULT_TASK_TYPE,
  TASK_TYPES,
  type BoardData,
  type PromptDraft,
  type SkillOption,
  type TaskStatus,
  type TaskType,
  type ThinFactoryConfig,
  type ThreadOption,
} from "../../../shared/model";
import {
  promptMentionDisplayText,
  promptMentionToken,
  reconcilePromptMentions,
  removePromptMention,
  triggerDisplayName,
} from "../../../shared/prompt";
import { errorMessage } from "../../../shared/util";
import { STATUS_LABELS, TASK_TYPE_COLORS, TASK_TYPE_LABELS } from "../../labels";
import { PRIMARY_BUTTON, SELECT_CLASS, TEXTAREA_CLASS } from "../../styles";
import { PromptMentionTextarea } from "../skill-mention-textarea";
import { TaskTypeGlyph } from "../task-type";
import type { QuickAddInput } from "../../use-board-state";

interface QuickAddFormProps {
  config: ThinFactoryConfig | null;
  board: BoardData | null;
  enabledStatuses: TaskStatus[];
  selectedProjectId: string | null;
  projectLinkError: string | null;
  canCreate: boolean;
  defaultsReady: boolean;
  loading: boolean;
  boardError: string | null;
  onSelectProject: (projectId: string) => void;
  onCreate: (input: QuickAddInput) => Promise<boolean>;
  onOpenSettings: () => void;
}

function readStoredPrompt(storageKey: string): PromptDraft {
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (stored === null) return { text: "", mentions: [] };
    const parsed = JSON.parse(stored) as Partial<PromptDraft> | null;
    if (typeof parsed?.text !== "string" || !Array.isArray(parsed.mentions)) {
      return { text: "", mentions: [] };
    }
    return {
      text: parsed.text,
      mentions: reconcilePromptMentions(parsed.text, parsed.mentions),
    };
  } catch {
    return { text: "", mentions: [] };
  }
}

function writeStoredPrompt(storageKey: string, prompt: PromptDraft): void {
  try {
    if (prompt.text === "" && prompt.mentions.length === 0) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(prompt));
    }
  } catch {
    // Embedded or privacy-restricted contexts can make local storage unavailable.
  }
}

export function QuickAddForm({
  config,
  board,
  enabledStatuses,
  selectedProjectId,
  projectLinkError,
  canCreate,
  defaultsReady,
  loading,
  boardError,
  onSelectProject,
  onCreate,
  onOpenSettings,
}: QuickAddFormProps) {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const pluginId = usePluginId();
  const promptStorageKey = `${pluginId}:quick-add-prompt`;
  const [prompt, setPrompt] = useState<PromptDraft>(() => readStoredPrompt(promptStorageKey));
  const [skills, setSkills] = useState<SkillOption[] | null>(null);
  const [threads, setThreads] = useState<ThreadOption[] | null>(null);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const promptText = prompt.text;
  const [voiceActive, setVoiceActive] = useState(false);
  const [creating, setCreating] = useState(false);
  const [initialStatus, setInitialStatus] = useState<TaskStatus>("backlog");
  const [initialTaskType, setInitialTaskType] = useState<TaskType>(DEFAULT_TASK_TYPE);
  const [uncheckedTriggers, setUncheckedTriggers] = useState<Set<string>>(() => new Set());

  const updatePrompt = (next: PromptDraft) => {
    setPrompt(next);
    writeStoredPrompt(promptStorageKey, next);
  };

  useEffect(() => {
    let active = true;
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
    void (async () => {
      try {
        const result = await sdk.threads.list({
          archived: false,
          includeHidden: false,
          limit: 200,
        });
        if (active) {
          setThreads(
            result.map((thread) => ({
              id: thread.id,
              projectId: thread.projectId,
              label: threadDisplayTitle(thread),
            })),
          );
          setThreadsError(null);
        }
      } catch (cause) {
        if (active) {
          setThreads([]);
          setThreadsError(errorMessage(cause));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [rpc, sdk]);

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
  const canStart = canCreate && defaultsReady;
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
  const validMentions = useMemo(
    () => reconcilePromptMentions(prompt.text, prompt.mentions),
    [prompt],
  );

  const createTask = async () => {
    if (creating || voiceActive) return;
    setCreating(true);
    try {
      const created = await onCreate({
        prompt,
        status: initialStatus,
        taskType: initialTaskType,
        triggerIds: selectedTriggerIds,
      });
      if (created) {
        updatePrompt({ text: "", mentions: [] });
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
      <PromptMentionTextarea
        aria-label="Task prompt"
        role="textbox"
        placeholder="Describe a task to add… Type / for a skill or @ for a thread."
        skills={skills}
        threads={threads}
        value={prompt}
        disabled={creating}
        onValueChange={updatePrompt}
        onVoiceInputActiveChange={setVoiceActive}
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
                  onClick={() => updatePrompt(removePromptMention(prompt, mention))}
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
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
            !canCreate ||
            promptText.trim() === ""
          }
        >
          {creating ? "Creating…" : "Create task"}
        </button>
      </div>
      {skillsError === null ? null : (
        <p className="text-xs text-destructive">Skills unavailable: {skillsError}</p>
      )}
      {threadsError === null ? null : (
        <p className="text-xs text-destructive">Threads unavailable: {threadsError}</p>
      )}
      {projectLinkError !== null ? (
        <p className="text-xs text-muted-foreground">{projectLinkError}</p>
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
