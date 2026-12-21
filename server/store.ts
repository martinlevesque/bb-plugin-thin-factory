import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  isTaskType,
  type BoardRun,
  type PromptMention,
  type TaskStatus,
  type TaskType,
} from "../shared/model";
import { promptMentionSchema } from "./contract";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

export interface TaskStateRow {
  taskId: string;
  projectId: string;
  status: TaskStatus;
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
];

interface RunRow {
  id: string;
  task_id: string;
  task_key: string;
  task_title: string;
  task_status: TaskStatus;
  trigger_id: string;
  trigger_name: string;
  thread_id: string | null;
  state: "started" | "failed";
  error: string | null;
  created_at: number;
}

export interface TaskStore {
  loadTaskStates(): Map<string, TaskStateRow>;
  replaceTaskStates(
    tasks: ReadonlyArray<{ id: string; projectId: string; status: TaskStatus }>,
    now: number,
  ): void;
  upsertTaskState(
    task: { id: string; projectId: string; status: TaskStatus },
    now: number,
  ): void;
  isSeeded(): boolean;
  markSeeded(): void;
  getSignature(): string | null;
  setSignature(signature: string): void;
  insertRun(run: BoardRun): void;
  listRuns(): BoardRun[];
  recordStatusEntry(taskId: string, status: TaskStatus, now: number): boolean;
  getTaskType(taskId: string): TaskType | null;
  setTaskType(taskId: string, taskType: TaskType): void;
  loadTaskTypes(): Map<string, TaskType>;
  getTaskPromptMentions(taskId: string): PromptMention[];
  setTaskPromptMentions(taskId: string, mentions: readonly PromptMention[]): void;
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

  return {
    loadTaskStates() {
      const rows = db
        .prepare("SELECT task_id, project_id, status, updated_at FROM task_state")
        .all() as Array<{
        task_id: string;
        project_id: string;
        status: TaskStatus;
        updated_at: number;
      }>;
      const states = new Map<string, TaskStateRow>();
      for (const row of rows) {
        states.set(row.task_id, {
          taskId: row.task_id,
          projectId: row.project_id,
          status: row.status,
          updatedAt: row.updated_at,
        });
      }
      return states;
    },
    replaceTaskStates(tasks, now) {
      const replace = db.transaction(() => {
        db.prepare("DELETE FROM task_state").run();
        const insert = db.prepare(
          "INSERT INTO task_state (task_id, project_id, status, updated_at) VALUES (?, ?, ?, ?)",
        );
        for (const task of tasks) {
          insert.run(task.id, task.projectId, task.status, now);
        }
      });
      replace();
    },
    upsertTaskState(task, now) {
      db.prepare(
        `INSERT INTO task_state (task_id, project_id, status, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(task_id) DO UPDATE SET
          project_id = excluded.project_id,
          status = excluded.status,
          updated_at = excluded.updated_at`,
      ).run(task.id, task.projectId, task.status, now);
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
    insertRun(run) {
      db.prepare(
        `INSERT INTO runs (
          id, task_id, task_key, task_title, task_status, trigger_id, trigger_name,
          thread_id, state, error, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        run.id,
        run.taskId,
        run.taskKey,
        run.taskTitle,
        run.taskStatus,
        run.triggerId,
        run.triggerName,
        run.threadId,
        run.state,
        run.error,
        run.createdAt,
      );
    },
    listRuns() {
      const rows = db
        .prepare(
          `SELECT id, task_id, task_key, task_title, task_status, trigger_id, trigger_name,
            thread_id, state, error, created_at
          FROM runs ORDER BY created_at ASC, rowid ASC`,
        )
        .all() as RunRow[];
      return rows.map((row) => ({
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
      }));
    },
    recordStatusEntry(taskId, status, now) {
      const result = db
        .prepare(
          "INSERT OR IGNORE INTO task_status_entries (task_id, status, entered_at) VALUES (?, ?, ?)",
        )
        .run(taskId, status, now);
      return result.changes > 0;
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
      const rows = db
        .prepare("SELECT task_id, task_type FROM task_types")
        .all() as Array<{ task_id: string; task_type: string }>;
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
