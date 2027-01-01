import { useState } from "react";
import { UrlLink } from "@get-bb/plugin-sdk/app";
import {
  TASK_TYPES,
  type BoardRun,
  type BoardTask,
  type PromptDraft,
  type TaskStatus,
  type TaskType,
  type ThreadDefaults,
} from "../../../shared/model";
import { promptDraftsEqual, reconcilePromptMentions } from "../../../shared/prompt";
import type { RunTaskInput } from "../../use-board-state";
import { SECONDARY_BUTTON_SMALL, SELECT_SMALL_CLASS, TEXTAREA_CLASS } from "../../styles";
import { STATUS_LABELS, TASK_TYPE_LABELS } from "../../labels";
import { usePromptMentionOptions } from "../../use-prompt-mention-options";
import { MentionChips } from "../mention-chips";
import { ModalDialog } from "../modal-dialog";
import { PromptMentionTextarea } from "../skill-mention-textarea";
import { RunChip } from "../run-chip";
import { TaskTypeBadge, TaskTypeBadgeFrame } from "../task-type";
import { ManualRunDialog } from "./manual-run-dialog";

interface TaskCardProps {
  task: BoardTask;
  archived: boolean;
  dragging: boolean;
  movingDisabled: boolean;
  enabledStatuses: readonly TaskStatus[];
  defaults: ThreadDefaults;
  onDragStart: (taskId: string) => void;
  onDragEnd: () => void;
  onMoveTask: (task: BoardTask, status: TaskStatus) => Promise<void>;
  onEditTask: (task: BoardTask, prompt: PromptDraft) => Promise<boolean>;
  onSetTaskType: (task: BoardTask, taskType: TaskType) => Promise<boolean>;
  onRunTask: (task: BoardTask, input: RunTaskInput) => Promise<boolean>;
  onRetryRun: (run: BoardRun) => Promise<boolean>;
  onUnarchiveTask: (task: BoardTask) => Promise<void>;
  onOpenThread: (threadId: string) => void;
}

function taskInTasksHref(taskKey: string): string {
  return `/plugins/tasks/tasks/task/${encodeURIComponent(taskKey)}`;
}

interface EditTaskDialogProps {
  task: BoardTask;
  draftPrompt: PromptDraft;
  saving: boolean;
  onDraftPromptChange: (prompt: PromptDraft) => void;
  onCancel: () => void;
  onSave: () => Promise<void>;
}

function EditTaskDialog({
  task,
  draftPrompt,
  saving,
  onDraftPromptChange,
  onCancel,
  onSave,
}: EditTaskDialogProps) {
  const [voiceActive, setVoiceActive] = useState(false);
  const { skills, threads, skillsError, threadsError } = usePromptMentionOptions();

  const save = () => {
    if (!voiceActive) void onSave();
  };

  return (
    <ModalDialog
      label={`Edit task ${task.key}`}
      onCancel={onCancel}
      cancelDisabled={saving}
      className="max-w-lg"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        className="space-y-3"
      >
        <h2 className="text-sm font-medium">Edit {task.key}</h2>
        <PromptMentionTextarea
          autoFocus
          aria-label={`Task prompt for ${task.key}`}
          role="textbox"
          rows={3}
          placeholder="Describe the task… Type / for a skill or @ for a thread."
          skills={skills}
          threads={threads}
          value={draftPrompt}
          disabled={saving}
          onValueChange={onDraftPromptChange}
          onVoiceInputActiveChange={setVoiceActive}
          className={TEXTAREA_CLASS}
        />
        <MentionChips prompt={draftPrompt} onChange={onDraftPromptChange} />
        {skillsError === null ? null : (
          <p className="text-xs text-destructive">Skills unavailable: {skillsError}</p>
        )}
        {threadsError === null ? null : (
          <p className="text-xs text-destructive">Threads unavailable: {threadsError}</p>
        )}
        <div className="flex items-center justify-end gap-1.5">
          <button
            type="submit"
            className={SECONDARY_BUTTON_SMALL}
            disabled={saving || voiceActive || draftPrompt.text.trim() === ""}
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
    </ModalDialog>
  );
}

export function TaskCard({
  task,
  archived,
  dragging,
  movingDisabled,
  enabledStatuses,
  defaults,
  onDragStart,
  onDragEnd,
  onMoveTask,
  onEditTask,
  onSetTaskType,
  onRunTask,
  onRetryRun,
  onUnarchiveTask,
  onOpenThread,
}: TaskCardProps) {
  const [editing, setEditing] = useState(false);
  const [addingRun, setAddingRun] = useState(false);
  const [updatingType, setUpdatingType] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState(task.prompt);
  const [saving, setSaving] = useState(false);
  const [unarchiving, setUnarchiving] = useState(false);

  const startEditing = () => {
    setDraftPrompt(task.prompt);
    setEditing(true);
  };

  const cancelEditing = () => {
    setDraftPrompt(task.prompt);
    setEditing(false);
  };

  const edit = async () => {
    const text = draftPrompt.text.trim();
    if (text === "" || saving) return;
    const prompt = {
      text,
      mentions: reconcilePromptMentions(text, draftPrompt.mentions),
    };
    if (promptDraftsEqual(prompt, task.prompt)) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      if (await onEditTask(task, prompt)) setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const updateTaskType = async (taskType: TaskType) => {
    if (updatingType) return;
    setUpdatingType(true);
    try {
      await onSetTaskType(task, taskType);
    } finally {
      setUpdatingType(false);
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
      draggable={!archived && !movingDisabled && !editing && !addingRun && !updatingType}
      onDragStart={(event) => {
        if (archived || movingDisabled || editing || addingRun || updatingType) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", task.id);
        onDragStart(task.id);
      }}
      onDragEnd={onDragEnd}
      className={`space-y-1.5 rounded-md border border-border p-2 transition-opacity ${
        archived || movingDisabled || editing || addingRun || updatingType
          ? ""
          : "cursor-grab active:cursor-grabbing"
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
        {archived ? (
          <TaskTypeBadge taskType={task.taskType} />
        ) : (
          <TaskTypeBadgeFrame taskType={task.taskType}>
            <select
              aria-label={`Task type for ${task.key}`}
              value={task.taskType}
              data-task-type={task.taskType}
              disabled={movingDisabled || editing || addingRun || updatingType}
              onChange={(event) => {
                const nextTaskType = event.target.value as TaskType;
                if (nextTaskType !== task.taskType) void updateTaskType(nextTaskType);
              }}
              className="max-w-[7rem] min-w-0 cursor-pointer bg-transparent text-[10px] font-medium leading-none outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
            >
              {TASK_TYPES.map((taskType) => (
                <option key={taskType} value={taskType}>
                  {TASK_TYPE_LABELS[taskType]}
                </option>
              ))}
            </select>
          </TaskTypeBadgeFrame>
        )}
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
          <>
            <select
              aria-label={`Status for ${task.key}`}
              value={task.status}
              disabled={movingDisabled || editing || addingRun}
              onChange={(event) => {
                const nextStatus = event.target.value as TaskStatus;
                if (nextStatus === task.status) return;
                void onMoveTask(task, nextStatus);
              }}
              className={`${SELECT_SMALL_CLASS} ml-auto max-w-[8.5rem]`}
            >
              <option value={task.status} disabled>
                {STATUS_LABELS[task.status]}
              </option>
              {enabledStatuses
                .filter((status) => status !== task.status)
                .map((status) => (
                  <option key={status} value={status}>
                    {STATUS_LABELS[status]}
                  </option>
                ))}
            </select>
            <button
              type="button"
              aria-label={`Edit task ${task.key}`}
              title="Edit task"
              onClick={startEditing}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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
          </>
        )}
      </div>
      {!archived || task.runs.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {task.runs.map((run) => (
            <RunChip
              key={run.id}
              run={run}
              taskKey={task.key}
              onOpenThread={onOpenThread}
              onRetryRun={onRetryRun}
            />
          ))}
          {archived ? null : (
            <button
              type="button"
              aria-label={`Add run to ${task.key}`}
              onClick={() => setAddingRun(true)}
              className="inline-flex items-center rounded border border-dashed border-border px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
            >
              + Add run
            </button>
          )}
        </div>
      ) : null}
      {editing && !archived ? (
        <EditTaskDialog
          task={task}
          draftPrompt={draftPrompt}
          saving={saving}
          onDraftPromptChange={setDraftPrompt}
          onCancel={cancelEditing}
          onSave={edit}
        />
      ) : null}
      {addingRun && !archived ? (
        <ManualRunDialog
          task={task}
          defaults={defaults}
          onCancel={() => setAddingRun(false)}
          onStart={(input) => onRunTask(task, input)}
        />
      ) : null}
    </article>
  );
}
