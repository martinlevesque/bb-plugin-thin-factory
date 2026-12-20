import { experimental_useThread } from "@get-bb/plugin-sdk/app";
import type { ExperimentalThreadState } from "@get-bb/plugin-sdk/app";
import type { BoardRun } from "../../shared/model";

type RunThreadStatus = "running" | "failed" | "done";

const RUN_THREAD_STATUS_LABELS: Record<RunThreadStatus, string> = {
  running: "Running",
  failed: "Failed",
  done: "Done",
};

const BUSY_THREAD_STATUSES = new Set([
  "active",
  "pending",
  "provisioning",
  "starting",
  "stopping",
  "waiting-for-host",
]);

function resolveRunThreadStatus(
  run: BoardRun,
  threadState: ExperimentalThreadState,
): RunThreadStatus {
  if (run.state === "failed" || run.threadId === null) return "failed";
  if (threadState.status === "loading") return "running";
  if (threadState.status !== "ready") return "done";
  const { runtime, status } = threadState.thread;
  if (runtime.displayStatus === "error" || status === "error") return "failed";
  if (runtime.displayStatus === "idle" || status === "idle") return "done";
  if (BUSY_THREAD_STATUSES.has(runtime.displayStatus) || BUSY_THREAD_STATUSES.has(status)) {
    return "running";
  }
  return "done";
}

function RunStatusIcon({ status }: { status: RunThreadStatus }) {
  const label = RUN_THREAD_STATUS_LABELS[status];
  if (status === "running") {
    return (
      <span
        role="img"
        aria-label={label}
        data-run-status={status}
        className="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={label}
      data-run-status={status}
      className={`inline-block h-3 w-3 shrink-0 rounded-full ${
        status === "failed" ? "bg-destructive" : "bg-success"
      }`}
    />
  );
}

export function RunChip({
  run,
  taskKey,
  onOpenThread,
}: {
  run: BoardRun;
  taskKey: string;
  onOpenThread: (threadId: string) => void;
}) {
  const threadState = experimental_useThread(run.threadId ?? "");
  const status = resolveRunThreadStatus(run, threadState);
  const statusLabel = RUN_THREAD_STATUS_LABELS[status];

  if (run.state === "started" && run.threadId !== null) {
    return (
      <button
        type="button"
        aria-label={`Open thread ${run.triggerName} for ${taskKey}`}
        title={`Open thread: ${run.triggerName} · ${statusLabel}`}
        className="inline-flex max-w-full items-center gap-1.5 rounded border border-border px-1.5 py-0.5 text-left text-xs hover:bg-state-hover"
        onClick={() => onOpenThread(run.threadId!)}
      >
        <RunStatusIcon status={status} />
        <span className="min-w-0 truncate">{run.triggerName}</span>
      </button>
    );
  }

  return (
    <span
      title={run.error ?? statusLabel}
      className="inline-flex max-w-full items-center gap-1.5 rounded border border-destructive/40 px-1.5 py-0.5 text-xs text-destructive"
    >
      <RunStatusIcon status={status} />
      <span className="min-w-0 truncate">{run.triggerName}: failed</span>
    </span>
  );
}
