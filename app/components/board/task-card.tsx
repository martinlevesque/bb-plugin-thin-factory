import { useState } from "react";
import { UrlLink } from "@get-bb/plugin-sdk/app";
import type { BoardTask } from "../../../shared/model";
import { SECONDARY_BUTTON_SMALL, TEXTAREA_CLASS } from "../../styles";
import { STATUS_LABELS } from "../../labels";
import { RunChip } from "../run-chip";
import { TaskTypeBadge } from "../task-type";

interface TaskCardProps {
  task: BoardTask;
  archived: boolean;
  dragging: boolean;
  movingDisabled: boolean;
  onDragStart: (taskId: string) => void;
  onDragEnd: () => void;
  onRenameTask: (task: BoardTask, title: string) => Promise<boolean>;
  onUnarchiveTask: (task: BoardTask) => Promise<void>;
  onOpenThread: (threadId: string) => void;
}

function taskInTasksHref(taskKey: string): string {
  return `/plugins/tasks/tasks/task/${encodeURIComponent(taskKey)}`;
}

interface RenameTaskDialogProps {
  task: BoardTask;
  draftTitle: string;
  saving: boolean;
  onDraftTitleChange: (title: string) => void;
  onCancel: () => void;
  onSave: () => Promise<void>;
}

function RenameTaskDialog({
  task,
  draftTitle,
  saving,
  onDraftTitleChange,
  onCancel,
  onSave,
}: RenameTaskDialogProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Rename task ${task.key}`}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) {
            event.preventDefault();
            onCancel();
          }
        }}
        className="w-full max-w-md rounded-lg border border-border bg-background p-4 shadow-lg"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void onSave();
          }}
          className="space-y-3"
        >
          <h2 className="text-sm font-medium">Rename {task.key}</h2>
          <textarea
            autoFocus
            aria-label={`Task title for ${task.key}`}
            rows={3}
            value={draftTitle}
            disabled={saving}
            onChange={(event) => onDraftTitleChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void onSave();
              }
            }}
            className={TEXTAREA_CLASS}
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="submit"
              className={SECONDARY_BUTTON_SMALL}
              disabled={saving || draftTitle.trim() === ""}
            >
              {saving ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              className={SECONDARY_BUTTON_SMALL}
              disabled={saving}
              onClick={onCancel}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function TaskCard({
  task,
  archived,
  dragging,
  movingDisabled,
  onDragStart,
  onDragEnd,
  onRenameTask,
  onUnarchiveTask,
  onOpenThread,
}: TaskCardProps) {
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState(task.title);
  const [saving, setSaving] = useState(false);
  const [unarchiving, setUnarchiving] = useState(false);

  const startRenaming = () => {
    setDraftTitle(task.title);
    setRenaming(true);
  };

  const cancelRenaming = () => {
    setDraftTitle(task.title);
    setRenaming(false);
  };

  const rename = async () => {
    const title = draftTitle.trim();
    if (title === "" || saving) return;
    if (title === task.title) {
      setRenaming(false);
      return;
    }
    setSaving(true);
    try {
      if (await onRenameTask(task, title)) setRenaming(false);
    } finally {
      setSaving(false);
    }
  };

  const unarchive = async () => {
    if (unarchiving) return;
    setUnarchiving(true);
    try {
      await onUnarchiveTask(task);
    } finally {
      setUnarchiving(false);
    }
  };

  return (
    <article
      draggable={!archived && !movingDisabled && !renaming}
      onDragStart={(event) => {
        if (archived || movingDisabled || renaming) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", task.id);
        onDragStart(task.id);
      }}
      onDragEnd={onDragEnd}
      className={`space-y-1.5 rounded-md border border-border p-2 transition-opacity ${
        archived || movingDisabled || renaming ? "" : "cursor-grab active:cursor-grabbing"
      } ${dragging ? "opacity-50" : ""}`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <UrlLink
          href={taskInTasksHref(task.key)}
          aria-label={`Open ${task.key} in Tasks`}
          title="Open in Tasks"
          className="shrink-0 rounded-sm font-mono text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={(event) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey ||
              event.currentTarget.hasAttribute("target")
            ) {
              return;
            }
            event.preventDefault();
            event.currentTarget.dispatchEvent(
              new MouseEvent("click", {
                bubbles: true,
                cancelable: true,
                button: 0,
                ctrlKey: true,
              }),
            );
          }}
        >
          {task.key}
        </UrlLink>
        <TaskTypeBadge taskType={task.taskType} />
        <span className="min-w-0 break-words text-sm font-medium">{task.title}</span>
        {archived ? (
          <span className="text-xs text-muted-foreground">{STATUS_LABELS[task.status]}</span>
        ) : null}
        {archived ? (
          <button
            type="button"
            aria-label={`Unarchive ${task.key}`}
            disabled={unarchiving}
            onClick={() => void unarchive()}
            className={`${SECONDARY_BUTTON_SMALL} ml-auto`}
          >
            {unarchiving ? "Unarchiving…" : "Unarchive"}
          </button>
        ) : (
          <button
            type="button"
            aria-label={`Rename task ${task.key}`}
            title="Rename task"
            onClick={startRenaming}
            className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-3.5 w-3.5"
            >
              <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
              <path d="m15 5 4 4" />
            </svg>
          </button>
        )}
      </div>
      {task.runs.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {task.runs.map((run) => (
            <RunChip key={run.id} run={run} taskKey={task.key} onOpenThread={onOpenThread} />
          ))}
        </div>
      ) : null}
      {renaming && !archived ? (
        <RenameTaskDialog
          task={task}
          draftTitle={draftTitle}
          saving={saving}
          onDraftTitleChange={setDraftTitle}
          onCancel={cancelRenaming}
          onSave={rename}
        />
      ) : null}
    </article>
  );
}
