import { UrlLink } from "@get-bb/plugin-sdk/app";
import {
  TASK_STATUSES,
  type BoardTask,
  type TaskStatus,
} from "../../../shared/model";
import { STATUS_LABELS } from "../../labels";
import { SELECT_CLASS } from "../../styles";
import { RunChip } from "../run-chip";
import { TaskTypeBadge } from "../task-type";

interface TaskCardProps {
  task: BoardTask;
  movingDisabled: boolean;
  onMoveTask: (task: BoardTask, status: TaskStatus) => void;
  onOpenThread: (threadId: string) => void;
}

function taskInTasksHref(taskKey: string): string {
  return `/plugins/tasks/tasks/task/${encodeURIComponent(taskKey)}`;
}

export function TaskCard({
  task,
  movingDisabled,
  onMoveTask,
  onOpenThread,
}: TaskCardProps) {
  return (
    <article className="space-y-1.5 rounded-md border border-border p-2">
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
      </div>
      {task.runs.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {task.runs.map((run) => (
            <RunChip key={run.id} run={run} taskKey={task.key} onOpenThread={onOpenThread} />
          ))}
        </div>
      ) : null}
      <select
        aria-label={`Status for ${task.key}`}
        value={task.status}
        disabled={movingDisabled}
        onChange={(event) => {
          const next = event.target.value as TaskStatus;
          if (next !== task.status) onMoveTask(task, next);
        }}
        className={`${SELECT_CLASS} w-full text-xs`}
      >
        {TASK_STATUSES.map((option) => (
          <option key={option} value={option}>
            {STATUS_LABELS[option]}
          </option>
        ))}
      </select>
    </article>
  );
}
