import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server/contract";
import {
  enabledStatusesInOrder,
  isDefaultsReady,
  multipleLinkedTasksProjectsMessage,
  type BoardData,
  type ThinFactoryConfig,
} from "../shared/model";
import { errorMessage } from "../shared/util";

export type BoardRpc = PluginRpcClient<typeof rpcContract>;

interface BoardRefreshRequest {
  projectId: string | null;
  preferredBbProjectId: string | null;
  showArchived: boolean;
  generation: number;
}

interface BoardRefreshState {
  running: boolean;
  latest: BoardRefreshRequest | null;
  waiters: Array<() => void>;
}

function boardRefreshRequestsEqual(
  left: BoardRefreshRequest | null,
  right: BoardRefreshRequest,
): boolean {
  return (
    left !== null &&
    left.projectId === right.projectId &&
    left.preferredBbProjectId === right.preferredBbProjectId &&
    left.showArchived === right.showArchived &&
    left.generation === right.generation
  );
}

interface UseBoardDataArgs {
  rpc: BoardRpc;
  contextProjectId: string | null;
  resetFeedback: () => void;
}

export function useBoardData({
  rpc,
  contextProjectId,
  resetFeedback,
}: UseBoardDataArgs) {
  const [config, setConfig] = useState<ThinFactoryConfig | null>(null);
  const [board, setBoard] = useState<BoardData | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);

  const selectedProjectRef = useRef<string | null>(null);
  const showArchivedRef = useRef(false);
  const preferredBbProjectRef = useRef<string | null>(contextProjectId);
  const boardRef = useRef<BoardData | null>(null);
  const boardRefreshRef = useRef<BoardRefreshState>({
    running: false,
    latest: null,
    waiters: [],
  });
  const boardGenerationRef = useRef(0);
  const configSeqRef = useRef(0);

  useEffect(() => {
    preferredBbProjectRef.current = contextProjectId;
  }, [contextProjectId]);

  const invalidateBoardRefresh = useCallback(() => {
    boardGenerationRef.current += 1;
    const state = boardRefreshRef.current;
    if (state.latest !== null) {
      state.latest = { ...state.latest, generation: boardGenerationRef.current };
    }
  }, []);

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
    (projectId: string | null): Promise<void> => {
      const request: BoardRefreshRequest = {
        projectId,
        preferredBbProjectId: preferredBbProjectRef.current,
        showArchived: showArchivedRef.current,
        generation: boardGenerationRef.current,
      };
      const state = boardRefreshRef.current;
      state.latest = request;
      return new Promise<void>((resolve) => {
        state.waiters.push(resolve);
        if (state.running) return;
        state.running = true;
        void (async () => {
          try {
            while (true) {
              const current = state.latest;
              if (current === null) break;
              const isCurrent = () => boardRefreshRequestsEqual(state.latest, current);
              try {
                const result = await rpc.call("board_get", {
                  projectId: current.projectId,
                  preferredBbProjectId: current.preferredBbProjectId,
                  showArchived: current.showArchived,
                });
                if (isCurrent()) {
                  boardRef.current = result;
                  setBoard(result);
                  selectedProjectRef.current = result.selectedProjectId;
                  setSelectedProjectId(result.selectedProjectId);
                  setBoardError(null);
                }
              } catch (cause) {
                if (isCurrent()) setBoardError(errorMessage(cause));
              }
              if (isCurrent()) break;
            }
          } finally {
            const waiters = state.waiters;
            state.waiters = [];
            state.running = false;
            state.latest = null;
            for (const resolveWaiter of waiters) resolveWaiter();
          }
        })();
      });
    },
    [rpc],
  );

  const refreshSelectedBoard = useCallback(
    () => refreshBoard(selectedProjectRef.current),
    [refreshBoard],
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

  const handleBoardChanged = useCallback(
    (payload: unknown) => {
      const selectedProjectId = selectedProjectRef.current;
      const changedProjectId =
        typeof payload === "object" &&
        payload !== null &&
        "projectId" in payload &&
        typeof payload.projectId === "string"
          ? payload.projectId
          : null;
      if (changedProjectId !== null && selectedProjectId !== null && boardRef.current !== null) {
        const selectedTasksProjectId =
          boardRef.current.projects.find((project) => project.id === selectedProjectId)
            ?.tasksProjectId ?? null;
        if (
          changedProjectId !== selectedProjectId &&
          changedProjectId !== selectedTasksProjectId
        ) {
          return;
        }
      }
      invalidateBoardRefresh();
      void refreshBoard(selectedProjectId);
    },
    [invalidateBoardRefresh, refreshBoard],
  );

  const handleConfigChanged = useCallback(() => {
    void refreshConfig();
  }, [refreshConfig]);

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
      resetFeedback();
      void refreshBoard(nextId);
    },
    [refreshBoard, resetFeedback],
  );

  const toggleArchived = useCallback(() => {
    const next = !showArchivedRef.current;
    showArchivedRef.current = next;
    setShowArchived(next);
    boardRef.current = null;
    setBoard(null);
    resetFeedback();
    void refreshBoard(selectedProjectRef.current);
  }, [refreshBoard, resetFeedback]);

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
    refreshBoard,
    refreshSelectedBoard,
    invalidateBoardRefresh,
    selectProject,
    toggleArchived,
  };
}
