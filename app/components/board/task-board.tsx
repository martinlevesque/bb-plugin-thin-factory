import { useRef, useState, type DragEvent } from "react";
import type {
  BoardData,
  BoardRun,
  BoardTask,
  PromptDraft,
  TaskStatus,
  TaskType,
  ThinFactoryConfig,
} from "../../../shared/model";
import { STATUS_LABELS } from "../../labels";
import type { RunTaskInput } from "../../use-board-state";
import { TaskCard } from "./task-card";

interface TaskBoardProps {
  config: ThinFactoryConfig | null;
  board: BoardData | null;
  enabledStatuses: TaskStatus[];
  loading: boolean;
  showArchived: boolean;
  defaultsReady: boolean;
  onMoveTask: (task: BoardTask, status: TaskStatus) => Promise<void>;
  onEditTask: (task: BoardTask, prompt: PromptDraft) => Promise<boolean>;
  onSetTaskType: (task: BoardTask, taskType: TaskType) => Promise<boolean>;
  onRunTask: (task: BoardTask, input: RunTaskInput) => Promise<boolean>;
  onRetryRun: (run: BoardRun) => Promise<boolean>;
  onUnarchiveTask: (task: BoardTask) => Promise<void>;
  onOpenThread: (threadId: string) => void;
}

export function TaskBoard({
  config,
  board,
  enabledStatuses,
  loading,
  showArchived,
  defaultsReady,
  onMoveTask,
  onEditTask,
  onSetTaskType,
  onRunTask,
  onRetryRun,
  onUnarchiveTask,
  onOpenThread,
}: TaskBoardProps) {
  const [movingTaskId, setMovingTaskId] = useState<string | null>(null);
  const movingTaskRef = useRef(false);
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<TaskStatus | null>(null);
  const draggedTask =
    draggedTaskId === null
      ? null
      : (board?.tasks.find((task) => task.id === draggedTaskId) ?? null);

  const moveTask = async (task: BoardTask, status: TaskStatus) => {
    if (movingTaskRef.current || status === task.status) return;
    movingTaskRef.current = true;
    setMovingTaskId(task.id);
    try {
      await onMoveTask(task, status);
    } finally {
      movingTaskRef.current = false;
      setMovingTaskId(null);
    }
  };

  const clearDrag = () => {
    setDraggedTaskId(null);
    setDropTarget(null);
  };

  const canDropOn = (status: TaskStatus) =>
    !showArchived &&
    draggedTask !== null &&
    movingTaskId === null &&
    status !== draggedTask.status;

  const handleDragOver = (event: DragEvent<HTMLElement>, status: TaskStatus) => {
    if (!canDropOn(status)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget(status);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>, status: TaskStatus) => {
    const relatedTarget = event.relatedTarget;
    if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) return;
    setDropTarget((current) => (current === status ? null : current));
  };

  const handleDrop = (event: DragEvent<HTMLElement>, status: TaskStatus) => {
    if (!canDropOn(status) || draggedTask === null) {
      clearDrag();
      return;
    }
    event.preventDefault();
    const task = draggedTask;
    clearDrag();
    void moveTask(task, status);
  };

  if (config === null) return null;

  return (
    <section aria-label={showArchived ? "Archived task board" : "Task board"} className="space-y-2">
      {board === null ? (
        loading ? (
          <p className="text-sm text-muted-foreground">Loading tasks…</p>
        ) : null
      ) : board.projects.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          No active BB projects yet.
        </div>
      ) : showArchived ? (
        board.tasks.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            No archived tasks.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {board.tasks.map((task) => (
              <TaskCard
                key={`archived-${task.id}`}
                task={task}
                archived
                dragging={false}
                movingDisabled
                enabledStatuses={enabledStatuses}
                defaultsReady={defaultsReady}
                onDragStart={setDraggedTaskId}
                onDragEnd={clearDrag}
                onMoveTask={moveTask}
                onEditTask={onEditTask}
                onSetTaskType={onSetTaskType}
                onRunTask={onRunTask}
                onRetryRun={onRetryRun}
                onUnarchiveTask={onUnarchiveTask}
                onOpenThread={onOpenThread}
              />
            ))}
          </div>
        )
      ) : (
        <div className="overflow-x-auto">
          <div
            className="grid gap-3"
            style={{
              gridTemplateColumns: `repeat(${enabledStatuses.length}, minmax(220px, 1fr))`,
            }}
          >
            {enabledStatuses.map((status) => {
              const tasks = board.tasks.filter((task) => task.status === status);
              return (
                <section
                  key={status}
                  aria-label={`${STATUS_LABELS[status]} tasks`}
                  onDragOver={(event) => handleDragOver(event, status)}
                  onDragLeave={(event) => handleDragLeave(event, status)}
                  onDrop={(event) => handleDrop(event, status)}
                  className={`space-y-2 rounded-lg border p-2 transition-colors ${
                    dropTarget === status && canDropOn(status)
                      ? "border-primary bg-state-hover"
                      : "border-border"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-medium">{STATUS_LABELS[status]}</h2>
                    <span className="text-xs text-muted-foreground">{tasks.length}</span>
                  </div>
                  {tasks.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No tasks</p>
                  ) : (
                    <div className="space-y-2">
                      {tasks.map((task) => (
                        <TaskCard
                          key={task.id}
                          task={task}
                          archived={false}
                          dragging={draggedTaskId === task.id}
                          movingDisabled={movingTaskId !== null}
                          enabledStatuses={enabledStatuses}
                          defaultsReady={defaultsReady}
                          onDragStart={setDraggedTaskId}
                          onDragEnd={clearDrag}
                          onMoveTask={moveTask}
                          onEditTask={onEditTask}
                          onSetTaskType={onSetTaskType}
                          onRunTask={onRunTask}
                          onRetryRun={onRetryRun}
                          onUnarchiveTask={onUnarchiveTask}
                          onOpenThread={onOpenThread}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
