import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { experimental_usePluginId as usePluginId } from "@get-bb/plugin-sdk/app";
import {
  DEFAULT_TASK_TYPE,
  defaultConfig,
  isDefaultsReady,
  isModelReady,
  resolveThreadDefaults,
  triggersForTaskType,
  type BoardData,
  type ModelSelection,
  type PromptDraft,
  type TaskStatus,
  type TaskType,
  type ThinFactoryConfig,
} from "../../../shared/model";
import { TEXTAREA_CLASS } from "../../styles";
import { PromptMentionTextarea } from "../skill-mention-textarea";
import type { QuickAddInput } from "../../use-board-state";
import { usePromptMentionOptions } from "../../use-prompt-mention-options";
import { MentionChips } from "../mention-chips";
import { AttachmentPicker } from "./quick-add-form/attachment-picker";
import { FormMessages } from "./quick-add-form/form-messages";
import { readStoredPrompt, writeStoredPrompt } from "./quick-add-form/prompt-storage";
import { TaskControls } from "./quick-add-form/task-controls";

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
  const pluginId = usePluginId();
  const promptStorageKey = `${pluginId}:quick-add-prompt`;
  const [prompt, setPrompt] = useState<PromptDraft>(() => readStoredPrompt(promptStorageKey));
  const { skills, threads, skillsError, threadsError } = usePromptMentionOptions();
  const promptText = prompt.text;
  const [voiceActive, setVoiceActive] = useState(false);
  const [creating, setCreating] = useState(false);
  const [initialStatus, setInitialStatus] = useState<TaskStatus>("backlog");
  const [initialTaskType, setInitialTaskType] = useState<TaskType>(DEFAULT_TASK_TYPE);
  const [model, setModel] = useState<ModelSelection | null>(null);
  const [uncheckedTriggers, setUncheckedTriggers] = useState<Set<string>>(() => new Set());
  const [files, setFiles] = useState<File[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const updatePrompt = (next: PromptDraft) => {
    setPrompt(next);
    writeStoredPrompt(promptStorageKey, next);
  };

  useEffect(() => {
    if (config === null) return;
    if (!config.enabledStatuses.includes(initialStatus)) {
      setInitialStatus(enabledStatuses[0] ?? "backlog");
    }
  }, [config, enabledStatuses, initialStatus]);

  useEffect(() => {
    setUncheckedTriggers(new Set());
  }, [config, initialStatus, initialTaskType]);

  const defaults = config?.defaults ?? defaultConfig().defaults;
  const triggersForStatus = useMemo(
    () => triggersForTaskType(config?.triggers[initialStatus] ?? [], initialTaskType),
    [config, initialStatus, initialTaskType],
  );
  const triggersReady =
    triggersForStatus.length > 0 &&
    triggersForStatus.every((trigger) =>
      isDefaultsReady(resolveThreadDefaults(defaults, model ?? trigger.model)),
    );
  const modelReady = model === null ? defaultsReady || triggersReady : isModelReady(model);
  const canStart = canCreate && modelReady;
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
        prompt,
        status: initialStatus,
        taskType: initialTaskType,
        triggerIds: selectedTriggerIds,
        attachments: files,
        ...(model === null ? {} : { model }),
      });
      if (created) {
        updatePrompt({ text: "", mentions: [] });
        setModel(null);
        setFiles([]);
        setAttachmentError(null);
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

  const toggleTrigger = (triggerId: string, checked: boolean) => {
    setUncheckedTriggers((current) => {
      const next = new Set(current);
      if (checked) next.delete(triggerId);
      else next.add(triggerId);
      return next;
    });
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
      <AttachmentPicker
        files={files}
        error={attachmentError}
        disabled={creating}
        onFilesChange={setFiles}
        onErrorChange={setAttachmentError}
      />
      <MentionChips prompt={prompt} onChange={updatePrompt} />
      <TaskControls
        board={board}
        configLoaded={config !== null}
        loading={loading}
        boardError={boardError}
        selectedProjectId={selectedProjectId}
        statusValue={statusValue}
        enabledStatuses={enabledStatuses}
        initialTaskType={initialTaskType}
        defaults={defaults}
        model={model}
        triggers={triggersForStatus}
        uncheckedTriggers={uncheckedTriggers}
        canCreate={canCreate}
        canStart={canStart}
        creating={creating}
        voiceActive={voiceActive}
        promptEmpty={promptText.trim() === ""}
        onSelectProject={onSelectProject}
        onSelectStatus={selectStatus}
        onSelectTaskType={selectTaskType}
        onSelectModel={setModel}
        onToggleTrigger={toggleTrigger}
      />
      <FormMessages
        skillsError={skillsError}
        threadsError={threadsError}
        projectLinkError={projectLinkError}
        configLoaded={config !== null}
        defaultsReady={modelReady}
        onOpenSettings={onOpenSettings}
      />
    </form>
  );
}
