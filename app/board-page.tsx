import { useBbContext, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Alert, PageFrame } from "./components/layout";
import { QuickAddForm } from "./components/board/quick-add-form";
import { TaskBoard } from "./components/board/task-board";
import { useBoardState } from "./use-board-state";
import { SECONDARY_BUTTON } from "./styles";

export function ThinFactoryPage() {
  const navigate = useBbNavigate();
  const context = useBbContext();
  const state = useBoardState(context.projectId);

  const openSettings = () => navigate.experimental_toSettings();

  return (
    <PageFrame wide>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Add a task, then let its triggers start it.</p>
        <div className="flex items-center gap-2">
          <button type="button" className={SECONDARY_BUTTON} onClick={state.toggleArchived}>
            {state.showArchived ? "Show active" : "Show archived"}
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={openSettings}>
            Settings
          </button>
        </div>
      </div>

      {state.configError === null ? null : <Alert>{state.configError}</Alert>}
      {state.boardError === null ? null : <Alert>{state.boardError}</Alert>}
      {state.actionError === null ? null : <Alert>{state.actionError}</Alert>}
      {state.notice === null ? null : (
        <p role="status" className="text-sm text-muted-foreground">
          {state.notice}
        </p>
      )}

      <QuickAddForm
        config={state.config}
        board={state.board}
        enabledStatuses={state.enabledStatuses}
        selectedProjectId={state.selectedProjectId}
        projectLinkError={state.projectLinkError}
        canCreate={state.canCreate}
        defaultsReady={state.defaultsReady}
        loading={state.loading}
        boardError={state.boardError}
        onSelectProject={state.selectProject}
        onCreate={state.createTask}
        onOpenSettings={openSettings}
      />

      <TaskBoard
        config={state.config}
        board={state.board}
        enabledStatuses={state.enabledStatuses}
        loading={state.loading}
        showArchived={state.showArchived}
        defaultsReady={state.defaultsReady}
        onMoveTask={state.moveTask}
        onEditTask={state.editTask}
        onSetTaskType={state.setTaskType}
        onRunTask={state.runTask}
        onRetryRun={state.retryRun}
        onUnarchiveTask={state.unarchiveTask}
        onOpenThread={(threadId) => navigate.toThread(threadId, { split: true })}
      />
    </PageFrame>
  );
}
