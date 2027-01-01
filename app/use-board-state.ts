import { useCallback, useState } from "react";
import { useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server/contract";
import { useBoardActions } from "./use-board-actions";
import { useBoardData } from "./use-board-data";

export type { QuickAddInput, RunTaskInput } from "./use-board-actions";

export function useBoardState(contextProjectId: string | null) {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const resetFeedback = useCallback(() => {
    setActionError(null);
    setNotice(null);
  }, []);

  const data = useBoardData({ rpc, contextProjectId, resetFeedback });
  const actions = useBoardActions({
    rpc,
    sdk,
    config: data.config,
    selectedProjectId: data.selectedProjectId,
    canCreate: data.canCreate,
    projectLinkError: data.projectLinkError,
    refreshBoard: data.refreshBoard,
    refreshSelectedBoard: data.refreshSelectedBoard,
    invalidateBoardRefresh: data.invalidateBoardRefresh,
    resetFeedback,
    setActionError,
    setNotice,
  });

  return {
    config: data.config,
    board: data.board,
    enabledStatuses: data.enabledStatuses,
    selectedProjectId: data.selectedProjectId,
    showArchived: data.showArchived,
    selectedProject: data.selectedProject,
    projectLinkError: data.projectLinkError,
    canCreate: data.canCreate,
    defaultsReady: data.defaultsReady,
    loading: data.loading,
    configError: data.configError,
    boardError: data.boardError,
    actionError,
    notice,
    selectProject: data.selectProject,
    toggleArchived: data.toggleArchived,
    ...actions,
  };
}
