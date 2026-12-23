import { createHash, randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  isTaskType,
  TASK_STATUSES,
  type BoardRun,
  type PromptMention,
  type RunState,
  type TaskStatus,
  type TaskType,
  type ThreadDefaults,
  type Trigger,
} from "../shared/model";
import { triggerDisplayName } from "../shared/prompt";
import {
  promptMentionSchema,
  threadDefaultsSchema,
  triggerSchema,
} from "./contract";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

export interface TaskStateRow {
  taskId: string;
  projectId: string;
  status: TaskStatus;
  statusSince: number;
  statusEntryId: string;
  updatedAt: number;
}

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS task_state (
    task_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    task_key TEXT NOT NULL,
    task_title TEXT NOT NULL,
    task_status TEXT NOT NULL,
    trigger_id TEXT NOT NULL,
    trigger_name TEXT NOT NULL,
    thread_id TEXT,
    state TEXT NOT NULL,
    error TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS runs_task_idx ON runs(task_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS task_status_entries (
    task_id TEXT NOT NULL,
    status TEXT NOT NULL,
    entered_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, status)
  )`,
  `INSERT OR IGNORE INTO task_status_entries (task_id, status, entered_at)
    SELECT task_id, status, updated_at FROM task_state`,
  `CREATE TABLE IF NOT EXISTS task_types (
    task_id TEXT PRIMARY KEY,
    task_type TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS task_prompt_mentions (
    task_id TEXT PRIMARY KEY,
    mentions_json TEXT NOT NULL
  )`,
  `ALTER TABLE task_state ADD COLUMN status_since INTEGER NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS archived_tasks (
    task_id TEXT PRIMARY KEY,
    archived_at INTEGER NOT NULL
  )`,
  `ALTER TABLE task_state ADD COLUMN status_entry_id TEXT`,
  `UPDATE task_state
    SET status_entry_id = 'legacy:' || task_id || ':' || updated_at
    WHERE status_entry_id IS NULL`,
  `ALTER TABLE runs ADD COLUMN idempotency_key TEXT`,
  `ALTER TABLE runs ADD COLUMN launch_json TEXT`,
  `ALTER TABLE runs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE runs ADD COLUMN next_attempt_at INTEGER`,
  `ALTER TABLE runs ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE runs ADD COLUMN spawn_attempted INTEGER NOT NULL DEFAULT 0`,
  `UPDATE runs SET state = 'done', updated_at = created_at WHERE state = 'started'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS runs_idempotency_idx
    ON runs(idempotency_key) WHERE idempotency_key IS NOT NULL`,
  `ALTER TABLE runs ADD COLUMN spawn_uncertain INTEGER NOT NULL DEFAULT 0`,
];

const runLaunchTaskSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    key: z.string(),
    title: z.string(),
    description: z.string(),
    status: z.enum(TASK_STATUSES),
  })
  .strict();

const runLaunchSchema = z
  .object({
    bbProjectId: z.string(),
    task: runLaunchTaskSchema,
    taskMentions: z.array(promptMentionSchema),
    trigger: triggerSchema,
    defaults: threadDefaultsSchema,
  })
  .strict();

export type RunLaunchTask = z.infer<typeof runLaunchTaskSchema>;
export type RunLaunch = z.infer<typeof runLaunchSchema>;

export interface StoredRun extends BoardRun {
  idempotencyKey: string;
  launch: RunLaunch | null;
  attemptCount: number;
  nextAttemptAt: number | null;
  updatedAt: number;
  spawnAttempted: boolean;
  spawnUncertain: boolean;
}

export interface RunClaim {
  attemptCount: number;
  leaseUntil: number;
}

interface RunRow {
  id: string;
  task_id: string;
  task_key: string;
  task_title: string;
  task_status: TaskStatus;
  trigger_id: string;
  trigger_name: string;
  thread_id: string | null;
  state: RunState;
  error: string | null;
  created_at: number;
  idempotency_key: string | null;
  launch_json: string | null;
  attempt_count: number;
  next_attempt_at: number | null;
  updated_at: number;
  spawn_attempted: number;
  spawn_uncertain: number;
}

export interface CreatePendingRunArgs {
  bbProjectId: string;
  task: RunLaunchTask;
  taskMentions?: readonly PromptMention[];
  trigger: Trigger;
  defaults: ThreadDefaults;
  statusEntryId?: string;
  now: number;
}

export interface TaskStore {
  loadTaskStates(): Map<string, TaskStateRow>;
  replaceTaskStates(
    tasks: ReadonlyArray<{ id: string; projectId: string; status: TaskStatus }>,
    now: number,
  ): Map<string, string>;
  upsertTaskState(
    task: { id: string; projectId: string; status: TaskStatus },
    now: number,
  ): string;
  resetStatusSince(taskId: string, now: number): void;
  isSeeded(): boolean;
  markSeeded(): void;
  getSignature(): string | null;
  setSignature(signature: string): void;
  inTransaction<T>(fn: () => T): T;
  createPendingRun(input: CreatePendingRunArgs): StoredRun;
  getRun(runId: string): StoredRun | null;
  listRuns(): BoardRun[];
  listRecoverableRuns(now: number): StoredRun[];
  beginRunAttempt(runId: string, now: number, leaseUntil: number): StoredRun | null;
  markSpawnAttempted(runId: string, claim: RunClaim): void;
  setSpawnUncertain(runId: string, claim: RunClaim, uncertain: boolean): void;
  clearSpawnUncertain(runId: string): void;
  markRunStarted(runId: string, threadId: string, claim: RunClaim, now: number): StoredRun;
  markRunDone(runId: string, claim: RunClaim, now: number): StoredRun;
  markRunFailed(
    runId: string,
    claim: RunClaim,
    error: string,
    nextAttemptAt: number | null,
    now: number,
  ): StoredRun;
  resetRunForRetry(runId: string, now: number): StoredRun;
  recordStatusEntry(taskId: string, status: TaskStatus, now: number): boolean;
  archiveTask(taskId: string, now: number): boolean;
  unarchiveTask(taskId: string): boolean;
  listArchivedTaskIds(): Set<string>;
  getTaskType(taskId: string): TaskType | null;
  setTaskType(taskId: string, taskType: TaskType): void;
  loadTaskTypes(): Map<string, TaskType>;
  getTaskPromptMentions(taskId: string): PromptMention[];
  setTaskPromptMentions(taskId: string, mentions: readonly PromptMention[]): void;
}

const RUN_SELECT = `SELECT id, task_id, task_key, task_title, task_status, trigger_id, trigger_name,
  thread_id, state, error, created_at, idempotency_key, launch_json, attempt_count,
  next_attempt_at, updated_at, spawn_attempted, spawn_uncertain FROM runs`;

export function toBoardRun(run: StoredRun): BoardRun {
  return {
    id: run.id,
    taskId: run.taskId,
    taskKey: run.taskKey,
    taskTitle: run.taskTitle,
    taskStatus: run.taskStatus,
    triggerId: run.triggerId,
    triggerName: run.triggerName,
    threadId: run.threadId,
    state: run.state,
    error: run.error,
    createdAt: run.createdAt,
  };
}

function parseLaunch(value: string | null): RunLaunch | null {
  if (value === null) return null;
  try {
    const parsed = runLaunchSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function storedRun(row: RunRow): StoredRun {
  return {
    id: row.id,
    taskId: row.task_id,
    taskKey: row.task_key,
    taskTitle: row.task_title,
    taskStatus: row.task_status,
    triggerId: row.trigger_id,
    triggerName: row.trigger_name,
    threadId: row.thread_id,
    state: row.state,
    error: row.error,
    createdAt: row.created_at,
    idempotencyKey: row.idempotency_key ?? `legacy:${row.id}`,
    launch: parseLaunch(row.launch_json),
    attemptCount: row.attempt_count,
    nextAttemptAt: row.next_attempt_at,
    updatedAt: row.updated_at,
    spawnAttempted: row.spawn_attempted > 0,
    spawnUncertain: row.spawn_uncertain > 0,
  };
}

function triggerIdempotencyKey(taskId: string, triggerId: string, statusEntryId: string): string {
  return `trigger:v1:${createHash("sha256")
    .update(JSON.stringify([taskId, triggerId, statusEntryId]))
    .digest("hex")}`;
}

function createStore(db: Db): TaskStore {
  function getMeta(key: string): string | null {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  function setMeta(key: string, value: string): void {
    db.prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(key, value);
  }

  function getRun(runId: string): StoredRun | null {
    const row = db.prepare(`${RUN_SELECT} WHERE id = ?`).get(runId) as RunRow | undefined;
    return row === undefined ? null : storedRun(row);
  }

  function requireRun(runId: string): StoredRun {
    const run = getRun(runId);
    if (run === null) throw new Error(`Run not found: ${runId}`);
    return run;
  }

  function getRunByIdempotencyKey(key: string): StoredRun {
    const row = db.prepare(`${RUN_SELECT} WHERE idempotency_key = ?`).get(key) as
      | RunRow
      | undefined;
    if (row === undefined) throw new Error("The pending run could not be read after saving it.");
    return storedRun(row);
  }

  return {
    loadTaskStates() {
      const rows = db
        .prepare(
          "SELECT task_id, project_id, status, status_since, status_entry_id, updated_at FROM task_state",
        )
        .all() as Array<{
        task_id: string;
        project_id: string;
        status: TaskStatus;
        status_since: number;
        status_entry_id: string;
        updated_at: number;
      }>;
      const states = new Map<string, TaskStateRow>();
      for (const row of rows) {
        states.set(row.task_id, {
          taskId: row.task_id,
          projectId: row.project_id,
          status: row.status,
          statusSince: row.status_since,
          statusEntryId: row.status_entry_id,
          updatedAt: row.updated_at,
        });
      }
      return states;
    },
    replaceTaskStates(tasks, now) {
      const entryIds = new Map<string, string>();
      const replace = db.transaction(() => {
        const previousRows = db
          .prepare(
            "SELECT task_id, status, status_since, status_entry_id FROM task_state",
          )
          .all() as Array<{
          task_id: string;
          status: TaskStatus;
          status_since: number;
          status_entry_id: string | null;
        }>;
        const previousStates = new Map(previousRows.map((row) => [row.task_id, row]));
        db.prepare("DELETE FROM task_state").run();
        const insert = db.prepare(
          `INSERT INTO task_state (
            task_id, project_id, status, status_since, status_entry_id, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const task of tasks) {
          const previous = previousStates.get(task.id);
          const unchanged = previous?.status === task.status;
          const statusSince =
            unchanged && previous.status_since > 0 ? previous.status_since : now;
          const statusEntryId =
            unchanged && previous.status_entry_id !== null
              ? previous.status_entry_id
              : randomUUID();
          entryIds.set(task.id, statusEntryId);
          insert.run(task.id, task.projectId, task.status, statusSince, statusEntryId, now);
        }
      });
      replace();
      return entryIds;
    },
    upsertTaskState(task, now) {
      const proposedEntryId = randomUUID();
      db.prepare(
        `INSERT INTO task_state (
          task_id, project_id, status, status_since, status_entry_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(task_id) DO UPDATE SET
          project_id = excluded.project_id,
          status = excluded.status,
          status_since = CASE
            WHEN task_state.status = excluded.status AND task_state.status_since > 0
              THEN task_state.status_since
            ELSE excluded.status_since
          END,
          status_entry_id = CASE
            WHEN task_state.status = excluded.status AND task_state.status_entry_id IS NOT NULL
              THEN task_state.status_entry_id
            ELSE excluded.status_entry_id
          END,
          updated_at = excluded.updated_at`,
      ).run(task.id, task.projectId, task.status, now, proposedEntryId, now);
      const row = db
        .prepare("SELECT status_entry_id FROM task_state WHERE task_id = ?")
        .get(task.id) as { status_entry_id: string };
      return row.status_entry_id;
    },
    resetStatusSince(taskId, now) {
      db.prepare("UPDATE task_state SET status_since = ? WHERE task_id = ?").run(now, taskId);
    },
    isSeeded() {
      return getMeta("seeded") === "1";
    },
    markSeeded() {
      setMeta("seeded", "1");
    },
    getSignature() {
      return getMeta("signature");
    },
    setSignature(signature) {
      setMeta("signature", signature);
    },
    inTransaction(fn) {
      return db.transaction(fn)();
    },
    createPendingRun(input) {
      const id = randomUUID();
      const idempotencyKey =
        input.statusEntryId === undefined
          ? `manual:v1:${randomUUID()}`
          : triggerIdempotencyKey(input.task.id, input.trigger.id, input.statusEntryId);
      const launch: RunLaunch = {
        bbProjectId: input.bbProjectId,
        task: {
          id: input.task.id,
          projectId: input.task.projectId,
          key: input.task.key,
          title: input.task.title,
          description: input.task.description,
          status: input.task.status,
        },
        taskMentions: [...(input.taskMentions ?? [])],
        trigger: input.trigger,
        defaults: input.defaults,
      };
      db.prepare(
        `INSERT OR IGNORE INTO runs (
          id, task_id, task_key, task_title, task_status, trigger_id, trigger_name,
          thread_id, state, error, created_at, idempotency_key, launch_json,
          attempt_count, next_attempt_at, updated_at, spawn_attempted
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending', NULL, ?, ?, ?, 0, ?, ?, 0)`,
      ).run(
        id,
        input.task.id,
        input.task.key,
        input.task.title,
        input.task.status,
        input.trigger.id,
        triggerDisplayName(input.trigger),
        input.now,
        idempotencyKey,
        JSON.stringify(launch),
        input.now,
        input.now,
      );
      return getRunByIdempotencyKey(idempotencyKey);
    },
    getRun,
    listRuns() {
      const rows = db.prepare(`${RUN_SELECT} ORDER BY created_at ASC, rowid ASC`).all() as RunRow[];
      return rows.map((row) => toBoardRun(storedRun(row)));
    },
    listRecoverableRuns(now) {
      const rows = db
        .prepare(
          `${RUN_SELECT}
          WHERE launch_json IS NOT NULL
            AND state IN ('pending', 'started', 'failed')
            AND next_attempt_at IS NOT NULL
            AND next_attempt_at <= ?
          ORDER BY created_at ASC, rowid ASC`,
        )
        .all(now) as RunRow[];
      return rows.map(storedRun);
    },
    beginRunAttempt(runId, now, leaseUntil) {
      const result = db
        .prepare(
          `UPDATE runs SET
            state = CASE WHEN thread_id IS NULL THEN 'pending' ELSE 'started' END,
            error = NULL,
            attempt_count = attempt_count + 1,
            next_attempt_at = ?,
            updated_at = ?
          WHERE id = ?
            AND state IN ('pending', 'started', 'failed')
            AND next_attempt_at IS NOT NULL
            AND next_attempt_at <= ?`,
        )
        .run(leaseUntil, now, runId, now);
      return result.changes > 0 ? getRun(runId) : null;
    },
    markSpawnAttempted(runId, claim) {
      const expected = claim;
      db.prepare(
        `UPDATE runs SET spawn_attempted = 1
        WHERE id = ? AND attempt_count = ? AND next_attempt_at = ?`,
      ).run(runId, expected.attemptCount, expected.leaseUntil);
    },
    setSpawnUncertain(runId, claim, uncertain) {
      db.prepare(
        `UPDATE runs SET spawn_uncertain = ?
        WHERE id = ? AND attempt_count = ? AND next_attempt_at = ?`,
      ).run(uncertain ? 1 : 0, runId, claim.attemptCount, claim.leaseUntil);
    },
    clearSpawnUncertain(runId) {
      db.prepare(
        "UPDATE runs SET spawn_uncertain = 0 WHERE id = ? AND thread_id IS NULL",
      ).run(runId);
    },
    markRunStarted(runId, threadId, claim, now) {
      const expected = claim;
      db.prepare(
        `UPDATE runs SET state = 'started', thread_id = ?, error = NULL,
          spawn_uncertain = 0, updated_at = ?
        WHERE id = ? AND attempt_count = ? AND next_attempt_at = ?`,
      ).run(threadId, now, runId, expected.attemptCount, expected.leaseUntil);
      return requireRun(runId);
    },
    markRunDone(runId, claim, now) {
      const expected = claim;
      db.prepare(
        `UPDATE runs SET
          state = 'done', error = NULL, next_attempt_at = NULL, updated_at = ?
        WHERE id = ? AND attempt_count = ? AND next_attempt_at = ?`,
      ).run(now, runId, expected.attemptCount, expected.leaseUntil);
      return requireRun(runId);
    },
    markRunFailed(runId, claim, error, nextAttemptAt, now) {
      const expected = claim;
      db.prepare(
        `UPDATE runs SET state = 'failed', error = ?, next_attempt_at = ?, updated_at = ?
        WHERE id = ? AND attempt_count = ? AND next_attempt_at = ?`,
      ).run(
        error,
        nextAttemptAt,
        now,
        runId,
        expected.attemptCount,
        expected.leaseUntil,
      );
      return requireRun(runId);
    },
    resetRunForRetry(runId, now) {
      db.prepare(
        `UPDATE runs SET
          state = CASE WHEN thread_id IS NULL THEN 'pending' ELSE 'started' END,
          error = NULL,
          attempt_count = 0,
          next_attempt_at = ?,
          updated_at = ?
        WHERE id = ? AND state = 'failed'`,
      ).run(now, now, runId);
      return requireRun(runId);
    },
    recordStatusEntry(taskId, status, now) {
      const result = db
        .prepare(
          "INSERT OR IGNORE INTO task_status_entries (task_id, status, entered_at) VALUES (?, ?, ?)",
        )
        .run(taskId, status, now);
      return result.changes > 0;
    },
    archiveTask(taskId, now) {
      const result = db
        .prepare("INSERT OR IGNORE INTO archived_tasks (task_id, archived_at) VALUES (?, ?)")
        .run(taskId, now);
      return result.changes > 0;
    },
    unarchiveTask(taskId) {
      const result = db.prepare("DELETE FROM archived_tasks WHERE task_id = ?").run(taskId);
      return result.changes > 0;
    },
    listArchivedTaskIds() {
      const rows = db.prepare("SELECT task_id FROM archived_tasks").all() as Array<{
        task_id: string;
      }>;
      return new Set(rows.map((row) => row.task_id));
    },
    getTaskType(taskId) {
      const row = db
        .prepare("SELECT task_type FROM task_types WHERE task_id = ?")
        .get(taskId) as { task_type: string } | undefined;
      if (row === undefined) return null;
      return isTaskType(row.task_type) ? row.task_type : null;
    },
    setTaskType(taskId, taskType) {
      db.prepare(
        `INSERT INTO task_types (task_id, task_type) VALUES (?, ?)
        ON CONFLICT(task_id) DO UPDATE SET task_type = excluded.task_type`,
      ).run(taskId, taskType);
    },
    loadTaskTypes() {
      const rows = db.prepare("SELECT task_id, task_type FROM task_types").all() as Array<{
        task_id: string;
        task_type: string;
      }>;
      const types = new Map<string, TaskType>();
      for (const row of rows) {
        if (isTaskType(row.task_type)) types.set(row.task_id, row.task_type);
      }
      return types;
    },
    getTaskPromptMentions(taskId) {
      const row = db
        .prepare("SELECT mentions_json FROM task_prompt_mentions WHERE task_id = ?")
        .get(taskId) as { mentions_json: string } | undefined;
      if (row === undefined) return [];
      try {
        const parsed = promptMentionSchema.array().safeParse(JSON.parse(row.mentions_json));
        return parsed.success ? parsed.data.filter((mention) => mention.start < mention.end) : [];
      } catch {
        return [];
      }
    },
    setTaskPromptMentions(taskId, mentions) {
      db.prepare(
        `INSERT INTO task_prompt_mentions (task_id, mentions_json) VALUES (?, ?)
        ON CONFLICT(task_id) DO UPDATE SET mentions_json = excluded.mentions_json`,
      ).run(taskId, JSON.stringify(mentions));
    },
  };
}

export function openStore(bb: BbPluginApi): TaskStore {
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  return createStore(db);
}
