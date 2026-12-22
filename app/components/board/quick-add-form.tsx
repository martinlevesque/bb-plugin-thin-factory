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
  type BoardData,
  type PromptDraft,
  type SkillOption,
  type TaskStatus,
  type TaskType,
  type ThinFactoryConfig,
  type ThreadOption,
} from "../../../shared/model";
import { errorMessage } from "../../../shared/util";
import { TEXTAREA_CLASS } from "../../styles";
import { PromptMentionTextarea } from "../skill-mention-textarea";
import type { QuickAddInput } from "../../use-board-state";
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
  const [files, setFiles] = useState<File[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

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
      });
      if (created) {
        updatePrompt({ text: "", mentions: [] });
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
        onToggleTrigger={toggleTrigger}
      />
      <FormMessages
        skillsError={skillsError}
        threadsError={threadsError}
        projectLinkError={projectLinkError}
        configLoaded={config !== null}
        defaultsReady={defaultsReady}
        onOpenSettings={onOpenSettings}
      />
    </form>
  );
}
