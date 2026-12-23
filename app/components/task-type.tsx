import type { HTMLAttributes, ReactNode } from "react";
import type { TaskType, TriggerTaskType } from "../../shared/model";
import { TASK_TYPE_LABELS, TRIGGER_TASK_TYPE_COLORS } from "../labels";

const TASK_TYPE_ICONS: Record<TriggerTaskType, ReactNode> = {
  any: (
    <>
      <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" />
      <path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" />
      <path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" />
    </>
  ),
  documentation: (
    <>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </>
  ),
  task: (
    <>
      <path d="M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.5" />
      <path d="m9 11 3 3L22 4" />
    </>
  ),
  bug: (
    <>
      <path d="m8 2 1.88 1.88" />
      <path d="M14.12 3.88 16 2" />
      <path d="M9 7.13v-1a3 3 0 1 1 6 0v1" />
      <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6Z" />
      <path d="M12 20v-9" />
      <path d="M6.53 9C4.6 8.8 3 7.1 3 5" />
      <path d="M6 13H2" />
      <path d="M3 21c0-2.1 1.7-3.9 3.8-4" />
      <path d="M20.97 5c0 2.1-1.6 3.8-3.5 4" />
      <path d="M22 13h-4" />
      <path d="M17.2 17c2.1.1 3.8 1.9 3.8 4" />
    </>
  ),
  pr_review: (
    <>
      <circle cx="18" cy="18" r="3" />
      <circle cx="6" cy="6" r="3" />
      <path d="M13 6h3a2 2 0 0 1 2 2v7" />
      <path d="M6 9v12" />
    </>
  ),
  research: (
    <>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </>
  ),
  investigation: (
    <>
      <path d="M3 7V5a2 2 0 0 1 2-2h2" />
      <path d="M17 3h2a2 2 0 0 1 2 2v2" />
      <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
      <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
      <circle cx="12" cy="12" r="3" />
      <path d="m16 16-1.9-1.9" />
    </>
  ),
};

export function TaskTypeGlyph({
  taskType,
  className = "h-3.5 w-3.5",
}: {
  taskType: TriggerTaskType;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      {TASK_TYPE_ICONS[taskType]}
    </svg>
  );
}

const TASK_TYPE_BADGE_CLASS =
  "inline-flex shrink-0 items-center gap-1 rounded border px-1 py-0.5 text-[10px] font-medium leading-none";

export function TaskTypeBadgeFrame({
  taskType,
  className = "",
  style,
  children,
  ...props
}: {
  taskType: TriggerTaskType;
  children: ReactNode;
  className?: string;
} & Omit<HTMLAttributes<HTMLSpanElement>, "children" | "className">) {
  const color = TRIGGER_TASK_TYPE_COLORS[taskType];
  return (
    <span
      {...props}
      className={`${TASK_TYPE_BADGE_CLASS} ${className}`.trim()}
      style={{ ...style, color, borderColor: color }}
    >
      <TaskTypeGlyph taskType={taskType} className="h-3 w-3" />
      {children}
    </span>
  );
}

export function TaskTypeBadge({ taskType }: { taskType: TaskType }) {
  const label = TASK_TYPE_LABELS[taskType];
  return (
    <TaskTypeBadgeFrame
      taskType={taskType}
      role="img"
      aria-label={`${label} task type`}
      title={label}
      data-task-type={taskType}
    >
      <span>{label}</span>
    </TaskTypeBadgeFrame>
  );
}
