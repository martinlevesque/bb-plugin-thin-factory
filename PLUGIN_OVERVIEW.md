Thin Factory gives BB projects a Kanban board where status changes start agent threads. Write a prompt, choose its type and status, and select triggers.

## What you get

- Quick-add creates official Tasks records, attaches files with **+ → Attach files**, links a tracker to the selected BB project when needed, and can override the model for the runs it starts.
- Drag-and-drop columns, a per-task status selector, prompt editing with skill and thread mentions, an editable task type, direct Tasks links, and live worker indicators keep work and runs together.
- Triggers match any task type or Documentation, Task, Bug, PR Review, Research, or Investigation work. Multiple triggers can start different workers for one transition.
- Each trigger uses your provider, model, reasoning, service-tier, and permission defaults—or its own model override—with Plan or Build mode and a worktree or project-checkout environment. Manual **+ Add run** runs default to the same settings and let you pick another model for that run.
- Type `/` for skills and `@` for thread references. Mentions and task context carry into the worker prompt.
- Configurable statuses and reversible auto-archive focus the active board without deleting Tasks records.

## How it works

Add triggers to any enabled status in Settings. When a task enters that status, each matching trigger starts a thread with its prompt plus the task key, title, description, and instructions for reporting progress through `bb tasks`. A first-entry option prevents repeat runs when a task returns to a status. Pending runs are persisted before external work and recovered with bounded retries after failures or restarts.

Run chips show pending and worker state, open started threads beside the board, and show failed run details with a thread link and manual Retry. Retrying a first-entry-only run reuses its original status entry; an already-started run resumes without spawning a duplicate. Auto-archive hides old Done or Canceled tasks from Thin Factory only; restore them from the archived view.

## Requirements

- BB 0.52 or later and Plugin SDK 0.6.255 or later.
- The official Tasks plugin, installed with `bb plugin install tasks`.
- A configured agent provider and model, plus a BB project source where workers can run.

Worker threads use your provider account and its normal subscription or API limits. Thin Factory requires no separate service or account.
