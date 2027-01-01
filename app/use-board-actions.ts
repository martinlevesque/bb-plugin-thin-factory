import { useCallback } from "react";
import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import {
  isDefaultsReady,
  resolveThreadDefaults,
  type AttachmentFailure,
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
import type { BoardRpc } from "./use-board-data";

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

async function uploadQuickAddAttachments(
  sdk: PluginBrowserBbSdk,
  projectId: string,
  files: readonly File[],
): Promise<{ attachments: QuickAddAttachment[] } | { error: string }> {
  const attachments: QuickAddAttachment[] = [];
  for (const file of files) {
    try {
      const uploaded = await sdk.projects.attachments.upload({
        projectId,
        clientFile: file,
      });
      attachments.push({
        path: uploaded.path,
        name: uploaded.name.trim() || file.name,
        ...(uploaded.mimeType === undefined ? {} : { mimeType: uploaded.mimeType }),
        sizeBytes: uploaded.sizeBytes,
      });
    } catch (cause) {
      return { error: `Could not upload "${file.name}": ${errorMessage(cause)}` };
    }
  }
  return { attachments };
}

interface BoardActionContext {
  rpc: BoardRpc;
  config: ThinFactoryConfig | null;
  selectedProjectId: string | null;
  canCreate: boolean;
  projectLinkError: string | null;
  refreshBoard: (projectId: string | null) => Promise<void>;
  refreshSelectedBoard: () => Promise<void>;
  invalidateBoardRefresh: () => void;
  resetFeedback: () => void;
  setActionError: (message: string | null) => void;
  setNotice: (message: string | null) => void;
}

interface UseBoardActionsArgs extends BoardActionContext {
  sdk: PluginBrowserBbSdk;
}

function useCreateTaskAction({
  rpc,
  sdk,
  selectedProjectId,
  canCreate,
  projectLinkError,
  refreshBoard,
  invalidateBoardRefresh,
  resetFeedback,
  setActionError,
  setNotice,
}: UseBoardActionsArgs) {
  const createTask = useCallback(
    async (input: QuickAddInput): Promise<boolean> => {
      resetFeedback();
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
      const upload = await uploadQuickAddAttachments(
        sdk,
        selectedProjectId,
        input.attachments,
      );
      if ("error" in upload) {
        setActionError(upload.error);
        return false;
      }
      invalidateBoardRefresh();
      try {
        const result = await rpc.call("quick_add", {
          projectId: selectedProjectId,
          prompt: input.prompt,
          status: input.status,
          taskType: input.taskType,
          triggerIds: input.triggerIds,
          attachments: upload.attachments,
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
    [
      canCreate,
      invalidateBoardRefresh,
      projectLinkError,
      refreshBoard,
      resetFeedback,
      rpc,
      sdk,
      selectedProjectId,
      setActionError,
      setNotice,
    ],
  );
  return { createTask };
}

function useRunActions({
  rpc,
  config,
  refreshSelectedBoard,
  invalidateBoardRefresh,
  resetFeedback,
  setActionError,
  setNotice,
}: BoardActionContext) {
  const runTask = useCallback(
    async (task: BoardTask, input: RunTaskInput): Promise<boolean> => {
      resetFeedback();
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
      invalidateBoardRefresh();
      try {
        const result = await rpc.call("run_task", {
          taskId: task.id,
          name: input.name.trim(),
          environment: input.environment,
          prompt,
          ...(input.model === undefined ? {} : { model: input.model }),
        });
        setNotice(runNotice(`Added run to ${task.key}`, result.runs));
        await refreshSelectedBoard();
        return true;
      } catch (cause) {
        await refreshSelectedBoard();
        throw cause;
      }
    },
    [config, invalidateBoardRefresh, refreshSelectedBoard, resetFeedback, rpc, setNotice],
  );

  const retryRun = useCallback(
    async (run: BoardRun): Promise<boolean> => {
      resetFeedback();
      invalidateBoardRefresh();
      try {
        const result = await rpc.call("retry_run", { runId: run.id });
        setNotice(runNotice(`Retried run for ${run.taskKey}`, [result.run]));
        await refreshSelectedBoard();
        return true;
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshSelectedBoard();
        return false;
      }
    },
    [invalidateBoardRefresh, refreshSelectedBoard, resetFeedback, rpc, setActionError, setNotice],
  );

  return { runTask, retryRun };
}

function useTaskCardActions({
  rpc,
  refreshSelectedBoard,
  invalidateBoardRefresh,
  resetFeedback,
  setActionError,
  setNotice,
}: BoardActionContext) {
  const moveTask = useCallback(
    async (task: BoardTask, status: TaskStatus) => {
      resetFeedback();
      invalidateBoardRefresh();
      try {
        const result = await rpc.call("move_task", { taskId: task.id, status });
        setNotice(runNotice(`Moved ${task.key} to ${STATUS_LABELS[status]}`, result.runs));
        await refreshSelectedBoard();
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshSelectedBoard();
      }
    },
    [invalidateBoardRefresh, refreshSelectedBoard, resetFeedback, rpc, setActionError, setNotice],
  );

  const editTask = useCallback(
    async (task: BoardTask, input: PromptDraft): Promise<boolean> => {
      resetFeedback();
      const text = input.text.trim();
      if (taskTitleFromPrompt(text) === null) {
        setActionError("Write a task prompt first.");
        return false;
      }
      const prompt = { text, mentions: reconcilePromptMentions(text, input.mentions) };
      if (promptDraftsEqual(prompt, task.prompt)) return true;
      invalidateBoardRefresh();
      try {
        const result = await rpc.call("edit_task", { taskId: task.id, prompt });
        setNotice(`Updated ${result.task.key}`);
        await refreshSelectedBoard();
        return true;
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshSelectedBoard();
        return false;
      }
    },
    [invalidateBoardRefresh, refreshSelectedBoard, resetFeedback, rpc, setActionError, setNotice],
  );

  const setTaskType = useCallback(
    async (task: BoardTask, taskType: TaskType): Promise<boolean> => {
      resetFeedback();
      if (taskType === task.taskType) return true;
      invalidateBoardRefresh();
      try {
        const result = await rpc.call("set_task_type", { taskId: task.id, taskType });
        setNotice(
          `Changed ${result.task.key} type to ${TASK_TYPE_LABELS[result.task.taskType]}`,
        );
        await refreshSelectedBoard();
        return true;
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshSelectedBoard();
        return false;
      }
    },
    [invalidateBoardRefresh, refreshSelectedBoard, resetFeedback, rpc, setActionError, setNotice],
  );

  const unarchiveTask = useCallback(
    async (task: BoardTask) => {
      resetFeedback();
      invalidateBoardRefresh();
      try {
        const result = await rpc.call("unarchive_task", { taskId: task.id });
        setNotice(`Unarchived ${result.task.key}`);
        await refreshSelectedBoard();
      } catch (cause) {
        setActionError(errorMessage(cause));
        await refreshSelectedBoard();
      }
    },
    [invalidateBoardRefresh, refreshSelectedBoard, resetFeedback, rpc, setActionError, setNotice],
  );

  return { moveTask, editTask, setTaskType, unarchiveTask };
}

export function useBoardActions(args: UseBoardActionsArgs) {
  return {
    ...useCreateTaskAction(args),
    ...useRunActions(args),
    ...useTaskCardActions(args),
  };
}
