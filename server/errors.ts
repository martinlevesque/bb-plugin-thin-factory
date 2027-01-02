export type ThinFactoryErrorCode =
  | "project_not_found"
  | "project_ambiguous"
  | "project_tracker_conflict"
  | "project_not_linked"
  | "task_not_found"
  | "task_ambiguous"
  | "run_not_found"
  | "run_not_retryable"
  | "tasks_unavailable"
  | "status_disabled"
  | "defaults_not_ready"
  | "invalid_prompt"
  | "task_archived"
  | "trigger_not_found"
  | "trigger_ambiguous"
  | "invalid_value";

export class ThinFactoryError extends Error {
  readonly code: ThinFactoryErrorCode;
  readonly hint: string | undefined;

  constructor(
    code: ThinFactoryErrorCode,
    message: string,
    options: { hint?: string } = {},
  ) {
    super(message);
    this.name = "ThinFactoryError";
    this.code = code;
    this.hint = options.hint;
  }
}
