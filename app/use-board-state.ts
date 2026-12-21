import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server/contract";
import {
  NO_LINKED_TASKS_PROJECT_MESSAGE,
  enabledStatusesInOrder,
  isDefaultsReady,
  multipleLinkedTasksProjectsMessage,
  type BoardData,
  type BoardRun,
  type BoardTask,
  type TaskStatus,
  type TaskType,
  type ThinFactoryConfig,
} from "../shared/model";
import { taskTitleFromPrompt } from "../shared/prompt";
import { errorMessage } from "../shared/util";
import { STATUS_LABELS } from "./labels";

export interface QuickAddInput {
  prompt: string;
  status: TaskStatus;
  taskType: TaskType;
  triggerIds: string[];
}

function runNotice(action: string, runs: BoardRun[]): string {
  const started = runs.filter((run) => run.state === "started").length;
  const failed = runs.length - started;
  const parts = [action];
  if (started > 0) parts.push(`started ${started} thread${started === 1 ? "" : "s"}`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(" · ");
}

export function useBoardState(contextProjectId: string | null) {
  const rpc = useRpc<typeof rpcContract>();

  const [config, setConfig] = useState<ThinFactoryConfig | null>(null);
  const [board, setBoard] = useState<BoardData | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedProjectRef = useRef<string | null>(null);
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
    selectedProject === null
      ? null
      : selectedProject.conflictingTasksProjects.length > 0
        ? multipleLinkedTasksProjectsMessage(selectedProject.conflictingTasksProjects)
        : selectedProject.tasksProjectId === null
          ? NO_LINKED_TASKS_PROJECT_MESSAGE
          : null;
  const linked = selectedProject !== null && projectLinkError === null;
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

  const createTask = useCallback(
    async (input: QuickAddInput): Promise<boolean> => {
      setActionError(null);
      setNotice(null);
      if (taskTitleFromPrompt(input.prompt) === null) {
        setActionError("Write a task prompt first.");
        return false;
      }
      if (selectedProjectId === null) {
        setActionError("Choose a BB project first.");
        return false;
      }
      if (!linked) {
        setActionError(projectLinkError ?? NO_LINKED_TASKS_PROJECT_MESSAGE);
        return false;
      }
      try {
        const result = await rpc.call("quick_add", {
          projectId: selectedProjectId,
          prompt: input.prompt,
          status: input.status,
          taskType: input.taskType,
          triggerIds: input.triggerIds,
        });
        setNotice(runNotice(`Created ${result.task.key}`, result.runs));
        await refreshBoard(selectedProjectId);
        return true;
      } catch (cause) {
        setActionError(errorMessage(cause));
        return false;
      }
    },
    [linked, projectLinkError, refreshBoard, rpc, selectedProjectId],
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

  const renameTask = useCallback(
    async (task: BoardTask, title: string): Promise<boolean> => {
      setActionError(null);
      setNotice(null);
      const nextTitle = title.trim();
      if (nextTitle === "") {
        setActionError("Task title cannot be empty.");
        return false;
      }
      if (nextTitle === task.title) return true;
      try {
        const result = await rpc.call("rename_task", { taskId: task.id, title: nextTitle });
        setNotice(`Renamed ${result.task.key}`);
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

  return {
    config,
    board,
    enabledStatuses,
    selectedProjectId,
    selectedProject,
    projectLinkError,
    linked,
    defaultsReady,
    loading,
    configError,
    boardError,
    actionError,
    notice,
    selectProject,
    createTask,
    moveTask,
    renameTask,
  };
}
