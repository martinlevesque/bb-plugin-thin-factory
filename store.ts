import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BoardRun, TaskStatus } from "./shared";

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
    starter_id TEXT NOT NULL,
    starter_name TEXT NOT NULL,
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
];

interface RunRow {
  id: string;
  task_id: string;
  task_key: string;
  task_title: string;
  task_status: TaskStatus;
  starter_id: string;
  starter_name: string;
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
          id, task_id, task_key, task_title, task_status, starter_id, starter_name,
          thread_id, state, error, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        run.id,
        run.taskId,
        run.taskKey,
        run.taskTitle,
        run.taskStatus,
        run.starterId,
        run.starterName,
        run.threadId,
        run.state,
        run.error,
        run.createdAt,
      );
    },
    listRuns() {
      const rows = db
        .prepare(
          `SELECT id, task_id, task_key, task_title, task_status, starter_id, starter_name,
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
        starterId: row.starter_id,
        starterName: row.starter_name,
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
  };
}

export function openStore(bb: BbPluginApi): TaskStore {
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  return createStore(db);
}
