# Thin Factory

Turn tasks into agent runs with status-based triggers, reusable prompts, and a Kanban board that keeps every worker thread in view.

Thin Factory connects the official **Tasks** plugin to BB's agent workflows. Write a task once, choose what should happen at each status, and let Thin Factory start the right threads with the task context already attached.

![Thin Factory board with quick-add and tasks grouped by status](./screenshots/board.jpg)

## What you get

- **A Kanban board for agent work.** Move tasks between enabled statuses by drag-and-drop or from each task's status selector, edit their prompts with skill and thread mentions, reclassify them, and open the full record in Tasks.
- **Quick-add that keeps work connected.** Describe a task, choose its initial status, type, and model, attach files, and create it without leaving the board. Files are attached to the Tasks task so workers and reviewers can fetch them. Thin Factory uses the Tasks tracker linked to the selected BB project, or creates and links one for you.
- **Multiple thread templates on status changes.** Define multiple reusable thread templates—called triggers in Settings—for each status. When a task enters that status, every template matching its task type—or configured for **Any task type**—can start a separate agent thread.
- **Control over every run.** Use your default provider, model, reasoning level, service tier, and permission mode, or override the model per trigger, per quick-add, and per manual **+ Add run** run. Each trigger can start a Plan or Build thread in a managed worktree or the project checkout.
- **Reusable prompt context.** Type `/` to select and insert a skill and `@` to reference an existing thread. Thin Factory carries those mentions and the task details into the worker prompt.
- **Durable runs with recovery.** Run chips show pending, running, done, and failed work. Thin Factory retries interrupted launches with bounded backoff, and failed-run details include a manual **Retry** action and a thread link when one exists.
- **A board that stays focused.** Choose which statuses appear and automatically hide Done or Canceled tasks after a number of days. Archived tasks remain in Tasks and can be restored from **Show archived**.

## Requirements

- **BB 0.52 or later**, with Plugin SDK 0.6.255 or later.
- The official **Tasks** plugin. Thin Factory requires it for projects, task records, comments, and thread attachment:
  ```sh
  bb plugin install tasks
  ```
- A configured agent provider and model to start worker threads.
- A BB project with a source on the machine where its workers will run.

Thin Factory does not require a separate service or account. Worker threads use your configured provider and consume that provider's normal subscription or API usage.

## Install

From the BB marketplace:

```sh
bb plugin install thin-factory
```

Or install the first release directly from GitHub:

```sh
bb plugin install git:https://github.com/martinlevesque/bb-plugin-thin-factory.git@v0.1.0
```

For a local checkout:

```sh
npm ci
bb plugin install . --yes
```

## Quick start

1. Install and enable **Tasks** and **Thin Factory**.
2. Open **Settings → Extensions → Thin Factory**.
3. Choose the default provider and model, reasoning level, and permission mode for worker threads.
4. Add one or more thread templates (**triggers**) to a status. Give each one a task type—or **Any task type**—environment, thread mode, prompt, and optional model override. Define multiple templates when the same status change should start multiple worker threads.
5. Open **Thin Factory** from the navigation rail.
6. Select a BB project, describe the work, and choose its initial status, task type, and model (defaulting to your thread defaults). Use **+ → Attach files** under the task prompt to add files up to 25 MB each. Matching triggers are selected automatically when a model is ready; uncheck any you do not want to start immediately.
7. Select **Create task**, then change its status from the card or drag it as the work progresses. Use **+ Add run** on any active card to start a one-off run, optionally overriding the model.

A BB project must have exactly one linked Tasks tracker for automatic runs. Quick-add creates that link when none exists; if multiple trackers are linked, unlink all but one in Tasks.

## How triggers work

Thin Factory watches Tasks for status transitions. When a task enters an enabled status, every trigger matching its task type—or configured for Any task type—starts a thread with the trigger prompt, task key, title, description, and instructions for reporting progress through `bb tasks`. Each trigger uses the thread defaults unless it has its own model override. Change a task's type from its card to control which exact-type triggers match future transitions.

![Thin Factory settings with thread defaults and an In progress trigger](./screenshots/settings.jpg)

Enable **Only create a thread on first entry into this status** to prevent a trigger from running again when a task leaves and later returns to that status. On Thin Factory's first run, existing tasks are seeded without starting their historical triggers. Subsequent status transitions are eligible, including transitions first observed after a restart.

Before starting external work, Thin Factory saves each trigger's pending run, launch details, and an idempotency key derived from the task, trigger, and status entry. It saves a returned thread ID before attaching the thread to the Tasks record. After a restart or transient failure, the watcher recovers due runs with bounded exponential backoff and operation timeouts. When a spawn outcome is uncertain, Thin Factory looks for the original thread through its plugin metadata before starting another. Multiple triggers for one transition keep independent recovery state.

Open a failed run's details and select **Retry** to retry its original launch. This works for first-entry-only triggers without another status transition. If the original run already has a thread, Retry resumes attachment and finalization instead of spawning a duplicate. Automatic retries stop after a bounded number of attempts; manual Retry starts a fresh attempt budget. Runs recorded by versions before durable launches may not contain enough detail to retry.

Disabling a status hides its column and stops its triggers without deleting their configuration. Auto-archive only hides old Done or Canceled tasks from Thin Factory's active board—it does not delete or close the underlying Tasks records.

## Develop

```sh
npm ci
npm run verify
bb plugin publish --check
bb plugin reload thin-factory
```

`npm run verify` runs typecheck, all tests, a production build, and generated-package validation.

## License

MIT © 2026 Martin Levesque. See [LICENSE](./LICENSE).
