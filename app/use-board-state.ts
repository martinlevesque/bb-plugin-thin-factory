import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server/contract";
import {
  enabledStatusesInOrder,
  isDefaultsReady,
  multipleLinkedTasksProjectsMessage,
  resolveThreadDefaults,
  type AttachmentFailure,
  type BoardData,
  type BoardRun,
  type BoardTask,
  type ModelSelection,
  type PromptDraft,
  type QuickAddAttachment,
  type TaskStatus,
  type TaskType,
  type ThinFactoryConfig,
  type TriggerEnvironment,
} from "../shared/model";
import {
  promptDraftsEqual,
  reconcilePromptMentions,
  taskTitleFromPrompt,
} from "../shared/prompt";
import { errorMessage } from "../shared/util";
import { STATUS_LABELS, TASK_TYPE_LABELS } from "./labels";

export interface QuickAddInput {
  prompt: PromptDraft;
  status: TaskStatus;
  taskType: TaskType;
  triggerIds: string[];
  attachments: File[];
  model?: ModelSelection;
}

export interface RunTaskInput {
  name: string;
  environment: TriggerEnvironment;
  prompt: PromptDraft;
  model?: ModelSelection;
}

function runNotice(action: string, runs: BoardRun[]): string {
  const started = runs.filter((run) => run.state === "started" || run.state === "done").length;
  const pending = runs.filter((run) => run.state === "pending").length;
  const failed = runs.filter((run) => run.state === "failed").length;
  const parts = [action];
  if (started > 0) parts.push(`started ${started} thread${started === 1 ? "" : "s"}`);
  if (pending > 0) parts.push(`${pending} pending`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(" · ");
}

function attachmentFailureNotice(errors: readonly AttachmentFailure[]): string {
  if (errors.length === 0) return "";
  const details = errors.map((entry) => `${entry.name} (${entry.error})`).join(", ");
  return `${errors.length} attachment${errors.length === 1 ? "" : "s"} failed: ${details}`;
}

export function useBoardState(contextProjectId: string | null) {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();

  const [config, setConfig] = useState<ThinFactoryConfig | null>(null);
  const [board, setBoard] = useState<BoardData | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedProjectRef = useRef<string | null>(null);
  const showArchivedRef = useRef(false);
  const preferredBbProjectRef = useRef<string | null>(contextProjectId);
  const boardSeqRef = useRef(0);
  const configSeqRef = useRef(0);

  useEffect(() => {
    preferredBbProjectRef.current = contextProjectId;
  }, [contextProjectId]);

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
          showArchived: showArchivedRef.current,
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
  const selectedProject =
    board?.projects.find((project) => project.id === selectedProjectId) ?? null;
  const projectLinkError =
    selectedProject !== null && selectedProject.conflictingTasksProjects.length > 0
      ? multipleLinkedTasksProjectsMessage(selectedProject.conflictingTasksProjects)
      : null;
  const canCreate = selectedProject !== null && projectLinkError === null;
  const defaultsReady = config !== null && isDefaultsReady(config.defaults);

  const selectProject = useCallback(
    (nextId: string) => {
      selectedProjectRef.current = nextId;
      setSelectedProjectId(nextId);
      setActionError(null);
      setNotice(null);
      void refreshBoard(nextId);
    },
    [refreshBoard],
  );

  const toggleArchived = useCallback(() => {
    const next = !showArchivedRef.current;
    showArchivedRef.current = next;
    setShowArchived(next);
    setBoard(null);
    setActionError(null);
    setNotice(null);
    void refreshBoard(selectedProjectRef.current);
  }, [refreshBoard]);

  const createTask = useCallback(
    async (input: QuickAddInput): Promise<boolean> => {
      setActionError(null);
      setNotice(null);
      if (taskTitleFromPrompt(input.prompt.text) === null) {
        setActionError("Write a task prompt first.");
        return false;
      }
      if (selectedProjectId === null) {
        setActionError("Choose a BB project first.");
        return false;
      }
      if (!canCreate) {
        setActionError(projectLinkError ?? "Choose a BB project first.");
        return false;
      }
      const uploadedAttachments: QuickAddAttachment[] = [];
      for (const file of input.attachments) {
        try {
          const uploaded = await sdk.projects.attachments.upload({
            projectId: selectedProjectId,
            clientFile: file,
          });
          uploadedAttachments.push({
            path: uploaded.path,
            name: uploaded.name.trim() || file.name,
            ...(uploaded.mimeType === undefined ? {} : { mimeType: uploaded.mimeType }),
            sizeBytes: uploaded.sizeBytes,
          });
        } catch (cause) {
          setActionError(`Could not upload "${file.name}": ${errorMessage(cause)}`);
          return false;
        }
      }
      try {
        const result = await rpc.call("quick_add", {
          projectId: selectedProjectId,
          prompt: input.prompt,
          status: input.status,
          taskType: input.taskType,
          triggerIds: input.triggerIds,
          attachments: uploadedAttachments,
          ...(input.model === undefined ? {} : { model: input.model }),
        });
        const parts = [runNotice(`Created ${result.task.key}`, result.runs)];
        const attachmentNotice = attachmentFailureNotice(result.attachmentErrors ?? []);
        if (attachmentNotice !== "") parts.push(attachmentNotice);
        setNotice(parts.join(" · "));
        await refreshBoard(selectedProjectId);
        return true;
      } catch (cause) {
        setActionError(errorMessage(cause));
        return false;
      }
    },
    [canCreate, projectLinkError, refreshBoard, rpc, sdk, selectedProjectId],
  );

  const runTask = useCallback(
    async (task: BoardTask, input: RunTaskInput): Promise<boolean> => {
      setActionError(null);
      setNotice(null);
      const prompt = {
        text: input.prompt.text,
        mentions: reconcilePromptMentions(input.prompt.text, input.prompt.mentions),
      };
      if (prompt.text.trim() === "") {
        throw new Error("Write a run prompt first.");
      }
      if (
        config === null ||
        !isDefaultsReady(resolveThreadDefaults(config.defaults, input.model))
      ) {
        throw new Error("Choose a default provider and model in Settings before starting threads.");
      }
      try {
        const result = await rpc.call("run_task", {
          taskId: task.id,
          name: input.name.trim(),
          environment: input.environment,
          prompt,
          ...(input.model === undefined ? {} : { model: input.model }),
        });
        setNotice(runNotice(`Added run to ${task.key}`, result.runs));
        await refreshBoard(selectedProjectRef.current);
        return true;
      } catch (cause) {
        await refreshBoard(selectedProjectRef.current);
        throw cause;
      }
    },
    [config, refreshBoard, rpc],
  );

  const retryRun = useCallback(
    async (run: BoardRun): Promise<boolean> => {
      setActionError(null);
      setNotice(null);
      try {
        const result = await rpc.call("retry_run", { runId: run.id });
        setNotice(runNotice(`Retried run for ${run.taskKey}`, [result.run]));
        await refreshBoard(selectedProjectRef.current);
        return true;
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshBoard(selectedProjectRef.current);
        return false;
      }
    },
    [refreshBoard, rpc],
  );

  const moveTask = useCallback(
    async (task: BoardTask, status: TaskStatus) => {
      setActionError(null);
      setNotice(null);
      try {
        const result = await rpc.call("move_task", { taskId: task.id, status });
        setNotice(runNotice(`Moved ${task.key} to ${STATUS_LABELS[status]}`, result.runs));
        await refreshBoard(selectedProjectRef.current);
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshBoard(selectedProjectRef.current);
      }
    },
    [refreshBoard, rpc],
  );

  const editTask = useCallback(
    async (task: BoardTask, input: PromptDraft): Promise<boolean> => {
      setActionError(null);
      setNotice(null);
      const text = input.text.trim();
      if (taskTitleFromPrompt(text) === null) {
        setActionError("Write a task prompt first.");
        return false;
      }
      const prompt = { text, mentions: reconcilePromptMentions(text, input.mentions) };
      if (promptDraftsEqual(prompt, task.prompt)) return true;
      try {
        const result = await rpc.call("edit_task", { taskId: task.id, prompt });
        setNotice(`Updated ${result.task.key}`);
        await refreshBoard(selectedProjectRef.current);
        return true;
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshBoard(selectedProjectRef.current);
        return false;
      }
    },
    [refreshBoard, rpc],
  );

  const setTaskType = useCallback(
    async (task: BoardTask, taskType: TaskType): Promise<boolean> => {
      setActionError(null);
      setNotice(null);
      if (taskType === task.taskType) return true;
      try {
        const result = await rpc.call("set_task_type", { taskId: task.id, taskType });
        setNotice(
          `Changed ${result.task.key} type to ${TASK_TYPE_LABELS[result.task.taskType]}`,
        );
        await refreshBoard(selectedProjectRef.current);
        return true;
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshBoard(selectedProjectRef.current);
        return false;
      }
    },
    [refreshBoard, rpc],
  );

  const unarchiveTask = useCallback(
    async (task: BoardTask) => {
      setActionError(null);
      setNotice(null);
      try {
        const result = await rpc.call("unarchive_task", { taskId: task.id });
        setNotice(`Unarchived ${result.task.key}`);
        await refreshBoard(selectedProjectRef.current);
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshBoard(selectedProjectRef.current);
      }
    },
    [refreshBoard, rpc],
  );

  return {
    config,
    board,
    enabledStatuses,
    selectedProjectId,
    showArchived,
    selectedProject,
    projectLinkError,
    canCreate,
    defaultsReady,
    loading,
    configError,
    boardError,
    actionError,
    notice,
    selectProject,
    toggleArchived,
    createTask,
    runTask,
    retryRun,
    moveTask,
    editTask,
    setTaskType,
    unarchiveTask,
  };
}
