---
name: thin-factory
description: "Drive Thin Factory board tasks, runs, status triggers, and archives from the bb CLI with `bb thin-factory`."
---

# Thin Factory CLI

Thin Factory exposes its Kanban board, task prompts, triggers, and runs through
`bb thin-factory`. Commands run on the bb server and go through Thin Factory's
core, so the board updates over its normal realtime events.

Use `--json` on any command for one JSON document shaped like the corresponding
Thin Factory result. Errors return exit code 1; with `--json` they also print
`{"ok":false,"error":{"code","message","hint"}}` on stdout while stderr keeps
the readable message. Common error codes include `tasks_unavailable`,
`project_not_found`, `project_ambiguous`, `project_required`,
`project_tracker_conflict`, `task_not_found`, `task_ambiguous`,
`run_not_found`, `invalid_prompt`, `defaults_not_ready`, `status_disabled`,
and `task_archived`.

## Read

```sh
bb thin-factory projects [--json]
bb thin-factory list [--project <id|name|prefix>] [--status <status>]... [--type <task-type>]... [--archived] [--limit <1-500>] [--json]
bb thin-factory show <task> [--json]
bb thin-factory runs [<task>] [--state <pending|started|done|failed>]... [--limit <1-200>] [--json]
bb thin-factory config get [--json]
```

- `projects` lists BB projects with their linked Tasks tracker (`id`, name,
  prefix, `tasksProjectId`) and any conflicting trackers.
- `list` returns active, non-archived tasks by default with each task's latest
  run state. `--archived` lists archived tasks instead. Status and type filters
  are repeatable. The limit defaults to 100 and caps at 500.
- `show` includes the prompt, mentions, task type, status, archived state, and
  up to 20 recent runs (run id, state, trigger, thread id, error).
- `runs` returns newest runs first. Filter by task and repeatable state. The
  limit defaults to 50 and caps at 200.
- `config get` shows defaults, enabled statuses, auto-archive days, and
  configured triggers. It is read-only; edit configuration in Settings.

## Write

```sh
bb thin-factory create --prompt <text> [--project <id|name|prefix>] [--status <status>] [--type <task-type>] [--trigger <name-or-id>]... [--no-triggers] [--json]
bb thin-factory move <task> --status <status> [--json]
bb thin-factory edit <task> --prompt <text> [--json]
bb thin-factory set-type <task> --type <task-type> [--json]
bb thin-factory run <task> [--prompt <text>] [--name <name>] [--environment <project-checkout|worktree>] [--json]
bb thin-factory retry <run-id> [--json]
bb thin-factory unarchive <task> [--json]
```

- `create` quick-adds a task with defaults `backlog` and `task`. Without
  `--trigger` or `--no-triggers`, it starts every matching trigger whose
  effective defaults are ready, matching quick-add on the board. Explicit
  `--trigger` values accept a trigger id or case-insensitive name. A missing
  Tasks tracker for the BB project is created and linked automatically.
- `move` changes the task status through Thin Factory and **fires configured
  triggers**, which can start worker threads immediately.
- `edit` updates the title (first prompt line) and description. It only affects
  **future runs** and trigger matches; existing runs are unchanged. Existing
  skill and thread mention metadata is preserved when its token remains in the
  new prompt.
- `set-type` sets a concrete task type (`documentation`, `task`, `bug`,
  `pr_review`, `research`, `investigation`) for future trigger matching.
- `run` starts a manual one-off run. The prompt defaults to the task prompt and
  the environment defaults to `worktree`. It starts Plan mode with the
  configured default model/provider.
- `retry` retries a failed or pending run through Thin Factory's durable launch
  path. It needs the run's saved launch details.
- `unarchive` restores an auto-archived task to the active board.

## Resolution and selection

- `<task>` accepts an exact task id or task key (case-insensitive). Ambiguous
  matches fail with the candidate keys and ids listed.
- `<project>` accepts a BB project id, name, or linked Tasks tracker prefix.
  Ambiguous matches fail with the candidate ids listed.
- `list` and `create` default to the invoking thread's project (`ctx.projectId`)
  when `--project` is omitted. Outside a thread, pass `--project`; run
  `bb thin-factory projects` to find it.
- A BB project must have exactly one linked Tasks tracker for task operations;
  unlink extra trackers in Tasks if a conflict is reported.

## Prompts and limits

- Prompts can be passed with `--prompt <text>` or `--prompt-stdin`. The bb CLI
  reads exactly one non-empty line (at most 16 KiB) from stdin for
  `--prompt-stdin`. For multiline prompts, use `--prompt "$(cat file)"`.
- Commands never read paths from the invoking machine's filesystem.
- JSON output is one document per invocation. Keep result limits in mind when
  scripting large boards.

## Out of scope for v1

- Attachments on `create`; use the Tasks UI or CLI to attach files.
- Model or provider override flags on `create` and `run`.
- Creating new structured skill/thread mention metadata from CLI prompt text.
- Changing configuration or triggers from the CLI; use Settings.
