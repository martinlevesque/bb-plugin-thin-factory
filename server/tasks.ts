import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { TaskStatus } from "../shared/model";
import { errorMessage } from "../shared/util";
import { ThinFactoryError } from "./errors";

export const TASKS_UNAVAILABLE_MESSAGE =
  "The Tasks plugin must be installed and enabled to use Thin Factory.";

export interface TasksProject {
  id: string;
  name: string;
  prefix: string;
  linkedBbProjectId: string | null;
  color: string;
  folderId: string | null;
  nextTaskNumber: number;
  createdAt: string;
}

export interface TasksTask {
  id: string;
  projectId: string;
  number: number;
  key: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: string;
  dueDate: string | null;
  parentTaskId: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  labelIds: string[];
}

const taskStatusSchema = z.enum([
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
]);

const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  linkedBbProjectId: z.string().nullable(),
  color: z.string(),
  folderId: z.string().nullable(),
  nextTaskNumber: z.number(),
  createdAt: z.string(),
});

const taskSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  number: z.number(),
  key: z.string(),
  title: z.string(),
  description: z.string(),
  status: taskStatusSchema,
  priority: z.string(),
  dueDate: z.string().nullable(),
  parentTaskId: z.string().nullable(),
  position: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  labelIds: z.array(z.string()),
});

const taskResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), task: taskSchema }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

const projectResultSchema = z.object({ project: projectSchema });
const projectsSchema = z.object({ projects: z.array(projectSchema) });
const tasksSchema = z.object({ tasks: z.array(taskSchema) });
const taskSchemaNullable = z.object({ task: taskSchema.nullable() });
const attachedSchema = z.object({ threadId: z.string() });
const attachmentUploadSchema = z.object({
  attachmentId: z.string(),
  url: z.string(),
});

function translateTasksError(cause: unknown): Error {
  const record =
    typeof cause === "object" && cause !== null
      ? (cause as { code?: unknown; serverCode?: unknown })
      : {};
  if (record.code === "plugin_not_found" || record.code === "plugin_not_running") {
    return new ThinFactoryError("tasks_unavailable", TASKS_UNAVAILABLE_MESSAGE);
  }
  const message = errorMessage(cause);
  if (
    /\btasks\b/i.test(message) &&
    /(not installed|not found|not enabled|disabled|not running|not loaded|unavailable)/i.test(
      message,
    )
  ) {
    return new ThinFactoryError("tasks_unavailable", TASKS_UNAVAILABLE_MESSAGE);
  }
  return cause instanceof Error ? cause : new Error(message);
}

export function allocateTasksProjectPrefix(
  name: string,
  projects: readonly Pick<TasksProject, "prefix">[],
): string {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);
  let base = (
    words.length >= 2 ? words.map((word) => word[0]).join("") : (words[0] ?? "").slice(0, 3)
  )
    .replace(/^[0-9]+/, "")
    .slice(0, 10);
  if (base === "") base = `P${words.join("").slice(0, 9)}`;

  const used = new Set(projects.map((project) => project.prefix.toUpperCase()));
  if (!used.has(base)) return base;
  for (let number = 2; number < 10_000; number += 1) {
    const suffix = String(number);
    const candidate = `${base.slice(0, 10 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error(`Could not derive a unique Tasks project prefix from ${name}.`);
}

export function createTasksClient(bb: BbPluginApi) {
  async function call<T>(
    method: string,
    input: unknown,
    outputSchema: z.ZodType<T>,
  ): Promise<T> {
    try {
      return await bb.sdk.plugins.callRpc({
        pluginId: "tasks",
        method,
        input: input as never,
        outputSchema,
      });
    } catch (cause) {
      throw translateTasksError(cause);
    }
  }

  function unwrapTask(result: z.infer<typeof taskResultSchema>): TasksTask {
    if (!result.ok) throw new Error(result.error.message);
    return result.task;
  }

  return {
    async createProject(input: {
      name: string;
      prefix: string;
      linkedBbProjectId: string;
    }): Promise<TasksProject> {
      const { project } = await call(
        "createProject",
        {
          name: input.name,
          prefix: input.prefix,
          color: "slateblue",
          folderId: null,
          linkedBbProjectId: input.linkedBbProjectId,
        },
        projectResultSchema,
      );
      return project;
    },
    async listProjects(): Promise<TasksProject[]> {
      const { projects } = await call("listProjects", {}, projectsSchema);
      return projects;
    },
    async listAllTasks(projectId?: string): Promise<TasksTask[]> {
      const input = projectId === undefined ? {} : { projectId };
      const { tasks } = await call("listAllTasks", input, tasksSchema);
      return tasks;
    },
    async getTask(taskId: string): Promise<TasksTask | null> {
      const { task } = await call("getTask", { taskId }, taskSchemaNullable);
      return task;
    },
    async createTask(input: {
      projectId: string;
      title: string;
      description: string;
      status: TaskStatus;
    }): Promise<TasksTask> {
      return unwrapTask(
        await call(
          "createTask",
          {
            projectId: input.projectId,
            title: input.title,
            description: input.description,
            status: input.status,
          },
          taskResultSchema,
        ),
      );
    },
    async updateTask(input: {
      taskId: string;
      title?: string;
      description?: string;
      status?: TaskStatus;
      authorName: string;
    }): Promise<TasksTask> {
      return unwrapTask(
        await call(
          "updateTask",
          {
            taskId: input.taskId,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.status === undefined ? {} : { status: input.status }),
            authorName: input.authorName,
          },
          taskResultSchema,
        ),
      );
    },
    async attachThread(taskId: string, threadId: string): Promise<void> {
      await call("taskThreadsAttach", { taskId, threadId }, attachedSchema);
    },
    async uploadAttachment(
      taskId: string,
      attachment: { name: string; mimeType: string; bytes: Uint8Array },
    ): Promise<{ attachmentId: string; url: string }> {
      try {
        const { token } = await bb.sdk.plugins.token({ pluginId: "tasks" });
        const query = new URLSearchParams({
          taskId,
          fileName: attachment.name,
          mime: attachment.mimeType,
        });
        const response = await fetch(
          `${bb.server.loopbackBaseUrl}/api/v1/plugins/tasks/http/attachments/upload?${query.toString()}`,
          {
            method: "POST",
            headers: {
              "x-bb-plugin-token": token,
              "content-type": attachment.mimeType,
            },
            body: new Uint8Array(attachment.bytes),
          },
        );
        const body: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const message =
            typeof body === "object" &&
            body !== null &&
            "error" in body &&
            typeof body.error === "string"
              ? body.error
              : `Tasks attachment upload failed (HTTP ${response.status})`;
          throw new Error(message);
        }
        const parsed = attachmentUploadSchema.safeParse(body);
        if (!parsed.success) {
          throw new Error("Tasks attachment upload returned an invalid response.");
        }
        return parsed.data;
      } catch (cause) {
        throw translateTasksError(cause);
      }
    },
  };
}

export type TasksClient = ReturnType<typeof createTasksClient>;
