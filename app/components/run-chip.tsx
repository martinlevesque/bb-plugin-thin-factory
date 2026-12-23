import { useState } from "react";
import { experimental_useThread } from "@get-bb/plugin-sdk/app";
import type { ExperimentalThreadState } from "@get-bb/plugin-sdk/app";
import type { BoardRun } from "../../shared/model";
import { ModalDialog } from "./modal-dialog";
import { SECONDARY_BUTTON_SMALL } from "../styles";

type RunThreadStatus = "pending" | "running" | "failed" | "done";

const RUN_THREAD_STATUS_LABELS: Record<RunThreadStatus, string> = {
  pending: "Pending",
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

function didRunFailToStart(run: BoardRun): boolean {
  return run.state === "failed" || (run.state !== "pending" && run.threadId === null);
}

function resolveRunThreadStatus(
  run: BoardRun,
  threadState: ExperimentalThreadState,
): RunThreadStatus {
  if (run.state === "pending") return "pending";
  if (didRunFailToStart(run)) return "failed";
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

function resolveFailureMessage(
  run: BoardRun,
  threadState: ExperimentalThreadState,
): string {
  const error = run.error?.trim();
  if (error !== undefined && error !== "") return error;
  if (didRunFailToStart(run)) return "The run could not start.";
  if (
    threadState.status === "ready" &&
    threadState.thread.runtime.failure === "provisioning"
  ) {
    return "The thread's environment could not be provisioned.";
  }
  return "The thread ended with an error.";
}

function RunStatusIcon({ status }: { status: RunThreadStatus }) {
  const label = RUN_THREAD_STATUS_LABELS[status];
  if (status === "running" || status === "pending") {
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

interface RunFailureDialogProps {
  run: BoardRun;
  taskKey: string;
  message: string;
  onClose: () => void;
  onOpenThread: (threadId: string) => void;
  onRetry: () => Promise<boolean>;
}

function RunFailureDialog({
  run,
  taskKey,
  message,
  onClose,
  onOpenThread,
  onRetry,
}: RunFailureDialogProps) {
  const threadId = run.threadId;
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      if (await onRetry()) onClose();
    } finally {
      setRetrying(false);
    }
  };
  return (
    <ModalDialog label={`Failure details for ${run.triggerName}`} onCancel={onClose}>
      <div className="space-y-3">
        <h2 className="text-sm font-medium">Run failed</h2>
        <dl className="space-y-1.5 text-xs">
          <div>
            <dt className="text-muted-foreground">Trigger</dt>
            <dd className="break-words">{run.triggerName}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Task</dt>
            <dd className="break-words">{taskKey}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Error</dt>
            <dd className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded border border-border p-2 text-destructive">
              {message}
            </dd>
          </div>
        </dl>
        <div className="flex items-center justify-end gap-1.5">
          {run.state === "failed" ? (
            <button
              type="button"
              className={SECONDARY_BUTTON_SMALL}
              disabled={retrying}
              onClick={() => void retry()}
            >
              {retrying ? "Retrying…" : "Retry"}
            </button>
          ) : null}
          {threadId === null ? null : (
            <button
              type="button"
              className={SECONDARY_BUTTON_SMALL}
              onClick={() => {
                onClose();
                onOpenThread(threadId);
              }}
            >
              Open thread
            </button>
          )}
          <button
            type="button"
            autoFocus
            className={SECONDARY_BUTTON_SMALL}
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}

export function RunChip({
  run,
  taskKey,
  onOpenThread,
  onRetryRun,
}: {
  run: BoardRun;
  taskKey: string;
  onOpenThread: (threadId: string) => void;
  onRetryRun: (run: BoardRun) => Promise<boolean>;
}) {
  const threadState = experimental_useThread(run.threadId ?? "");
  const [showFailure, setShowFailure] = useState(false);
  const status = resolveRunThreadStatus(run, threadState);

  if (status === "pending") {
    return (
      <span
        className="inline-flex max-w-full items-center gap-1.5 rounded border border-border px-1.5 py-0.5 text-xs text-muted-foreground"
        title={run.error ?? "Waiting to start"}
      >
        <RunStatusIcon status={status} />
        <span className="min-w-0 truncate">{run.triggerName}: pending</span>
      </span>
    );
  }

  if (status === "failed") {
    const message = resolveFailureMessage(run, threadState);
    return (
      <>
        <button
          type="button"
          aria-label={`Show failure details for ${run.triggerName} on ${taskKey}`}
          aria-haspopup="dialog"
          aria-expanded={showFailure}
          onClick={() => setShowFailure(true)}
          className="inline-flex max-w-full items-center gap-1.5 rounded border border-destructive/40 px-1.5 py-0.5 text-left text-xs text-destructive hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <RunStatusIcon status={status} />
          <span className="min-w-0 truncate">{run.triggerName}: failed</span>
        </button>
        {showFailure ? (
          <RunFailureDialog
            run={run}
            taskKey={taskKey}
            message={message}
            onClose={() => setShowFailure(false)}
            onOpenThread={onOpenThread}
            onRetry={() => onRetryRun(run)}
          />
        ) : null}
      </>
    );
  }

  const threadId = run.threadId;
  if (threadId === null) return null;
  const statusLabel = RUN_THREAD_STATUS_LABELS[status];

  return (
    <button
      type="button"
      aria-label={`Open thread ${run.triggerName} for ${taskKey}`}
      title={`Open thread: ${run.triggerName} · ${statusLabel}`}
      className="inline-flex max-w-full items-center gap-1.5 rounded border border-border px-1.5 py-0.5 text-left text-xs hover:bg-state-hover"
      onClick={() => onOpenThread(threadId)}
    >
      <RunStatusIcon status={status} />
      <span className="min-w-0 truncate">{run.triggerName}</span>
    </button>
  );
}
