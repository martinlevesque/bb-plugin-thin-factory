import type {
  TaskStatus,
  TaskType,
  ThreadMode,
  TriggerEnvironment,
  TriggerTaskType,
} from "../shared/model";

export const STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  canceled: "Canceled",
};

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  documentation: "Documentation",
  task: "Task",
  bug: "Bug",
  pr_review: "PR Review",
  research: "Research",
  investigation: "Investigation",
};

export const TASK_TYPE_COLORS: Record<TaskType, string> = {
  documentation: "#22c55e",
  task: "#3b82f6",
  bug: "#ef4444",
  pr_review: "#a855f7",
  research: "#f59e0b",
  investigation: "#14b8a6",
};

export const TRIGGER_TASK_TYPE_LABELS: Record<TriggerTaskType, string> = {
  any: "Any task type",
  ...TASK_TYPE_LABELS,
};

export const TRIGGER_TASK_TYPE_COLORS: Record<TriggerTaskType, string> = {
  any: "#94a3b8",
  ...TASK_TYPE_COLORS,
};

export const THREAD_MODE_LABELS: Record<ThreadMode, string> = {
  build: "Build",
  plan: "Plan",
};

export const TRIGGER_ENVIRONMENT_LABELS: Record<TriggerEnvironment, string> = {
  "project-checkout": "Project checkout",
  worktree: "Worktree",
};
