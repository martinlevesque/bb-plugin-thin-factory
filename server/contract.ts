// RPC contracts define the typed method schemas shared between the server and app.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  DEFAULT_TASK_TYPE,
  DEFAULT_THREAD_MODE,
  DEFAULT_TRIGGER_ENVIRONMENT,
  PERMISSION_MODES,
  RUN_STATES,
  TASK_STATUSES,
  TASK_TYPES,
  THREAD_MODES,
  TRIGGER_ENVIRONMENTS,
  TRIGGER_TASK_TYPES,
  isDefaultsReady,
} from "../shared/model";
import { promptMentionToken } from "../shared/prompt";

const taskStatusSchema = z.enum(TASK_STATUSES);
const taskTypeSchema = z.enum(TASK_TYPES);
const triggerTaskTypeSchema = z.enum(TRIGGER_TASK_TYPES);
const permissionModeSchema = z.enum(PERMISSION_MODES);
const threadModeSchema = z.enum(THREAD_MODES);
const triggerEnvironmentSchema = z.enum(TRIGGER_ENVIRONMENTS);
const promptSkillOriginSchema = z.enum(["builtin", "project", "user"]);
const skillOriginSchema = z.enum(["project", "user"]);

export const promptMentionSchema = z
  .object({
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    resource: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("command"),
          source: z.literal("skill"),
          trigger: z.enum(["/", "$"]),
          name: z.string().min(1),
          origin: promptSkillOriginSchema,
          label: z.string(),
          argumentHint: z.string().nullable(),
        })
        .strict(),
      z
        .object({
          kind: z.literal("thread"),
          threadId: z.string().min(1),
          projectId: z.string().optional(),
          label: z.string(),
        })
        .strict(),
    ]),
  })
  .strict();

const quickAddAttachmentSchema = z
  .object({
    path: z.string().min(1).max(2048),
    name: z.string().min(1).max(255),
    mimeType: z.string().max(255).optional(),
    sizeBytes: z.number().int().nonnegative().optional(),
  })
  .strict();

const attachmentFailureSchema = z
  .object({
    name: z.string(),
    error: z.string(),
  })
  .strict();

const promptDraftSchema = z
  .object({
    text: z.string(),
    mentions: z.array(promptMentionSchema),
  })
  .strict()
  .superRefine((draft, ctx) => {
    draft.mentions.forEach((mention, index) => {
      if (mention.start >= mention.end) {
        ctx.addIssue({
          code: "custom",
          path: ["mentions", index, "start"],
          message: "A skill mention must have a non-empty range.",
        });
        return;
      }
      if (mention.end > draft.text.length) {
        ctx.addIssue({
          code: "custom",
          path: ["mentions", index, "end"],
          message: "A skill mention must stay inside the prompt text.",
        });
        return;
      }
      const token = promptMentionToken(mention.resource);
      if (draft.text.slice(mention.start, mention.end) !== token) {
        ctx.addIssue({
          code: "custom",
          path: ["mentions", index],
          message: `The skill mention must match "${token}" in the prompt text.`,
        });
      }
    });
    for (let a = 0; a < draft.mentions.length; a += 1) {
      for (let b = a + 1; b < draft.mentions.length; b += 1) {
        const left = draft.mentions[a]!;
        const right = draft.mentions[b]!;
        if (left.start < right.end && right.start < left.end) {
          ctx.addIssue({
            code: "custom",
            path: ["mentions", b, "start"],
            message: "Skill mentions cannot overlap.",
          });
        }
      }
    }
  });

export const modelSelectionSchema = z
  .object({
    providerId: z.string().trim().min(1, "Choose a model provider."),
    model: z.string().trim().min(1, "Choose a model."),
    reasoningLevel: z.string().trim().min(1, "Choose a reasoning level."),
    serviceTier: z.string().optional(),
  })
  .strict();

export const triggerSchema = z
  .object({
    id: z.string().min(1).max(200),
    name: z.string().max(120),
    taskType: triggerTaskTypeSchema.default(DEFAULT_TASK_TYPE),
    environment: triggerEnvironmentSchema.default(DEFAULT_TRIGGER_ENVIRONMENT),
    mode: threadModeSchema.default(DEFAULT_THREAD_MODE),
    prompt: promptDraftSchema,
    firstEntryOnly: z.boolean().default(true),
    model: modelSelectionSchema.optional(),
  })
  .strict();

const triggersSchema = z
  .object({
    backlog: z.array(triggerSchema),
    todo: z.array(triggerSchema),
    in_progress: z.array(triggerSchema),
    in_review: z.array(triggerSchema),
    done: z.array(triggerSchema),
    canceled: z.array(triggerSchema),
  })
  .strict();

export const threadDefaultsSchema = z
  .object({
    providerId: z.string(),
    model: z.string(),
    reasoningLevel: z.string().min(1),
    serviceTier: z.string().optional(),
    permissionMode: permissionModeSchema,
  })
  .strict();

export const configSchema = z
  .object({
    defaults: threadDefaultsSchema,
    enabledStatuses: z.array(taskStatusSchema).min(1, "Enable at least one status."),
    autoArchiveDays: z.number().int().nonnegative().default(0),
    triggers: triggersSchema,
  })
  .strict()
  .superRefine((config, ctx) => {
    if (new Set(config.enabledStatuses).size !== config.enabledStatuses.length) {
      ctx.addIssue({
        code: "custom",
        path: ["enabledStatuses"],
        message: "Each status can only be enabled once.",
      });
    }
    let needsDefaultModel = false;
    for (const status of TASK_STATUSES) {
      const enabled = config.enabledStatuses.includes(status);
      const ids = new Set<string>();
      config.triggers[status].forEach((trigger, index) => {
        if (ids.has(trigger.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["triggers", status, index, "id"],
            message: "Trigger ids must be unique within a status.",
          });
        }
        ids.add(trigger.id);
        if (enabled && trigger.prompt.text.trim() === "") {
          ctx.addIssue({
            code: "custom",
            path: ["triggers", status, index, "prompt", "text"],
            message: "Trigger prompt cannot be empty.",
          });
        }
        if (enabled && trigger.model === undefined) needsDefaultModel = true;
      });
    }
    if (needsDefaultModel && !isDefaultsReady(config.defaults)) {
      ctx.addIssue({
        code: "custom",
        path: ["defaults"],
        message: "Choose a default provider and model before saving triggers.",
      });
    }
  });

const taskSummarySchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  status: taskStatusSchema,
  taskType: taskTypeSchema,
});

const boardRunSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  taskKey: z.string(),
  taskTitle: z.string(),
  taskStatus: taskStatusSchema,
  triggerId: z.string(),
  triggerName: z.string(),
  threadId: z.string().nullable(),
  state: z.enum(RUN_STATES),
  error: z.string().nullable(),
  createdAt: z.number(),
});

const boardTaskSchema = taskSummarySchema.extend({
  projectId: z.string(),
  prompt: promptDraftSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  runs: z.array(boardRunSchema),
});

const boardProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string().nullable(),
  tasksProjectId: z.string().nullable(),
  conflictingTasksProjects: z.array(z.string()),
});

export const boardDataSchema = z.object({
  projects: z.array(boardProjectSchema),
  selectedProjectId: z.string().nullable(),
  tasks: z.array(boardTaskSchema),
});

const skillOptionSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  origin: skillOriginSchema,
});

export const rpcContract = defineRpcContract({
  config_get: {
    input: z.null(),
    output: z.object({ config: configSchema }),
  },
  config_set: {
    input: z.object({ config: configSchema }).strict(),
    output: z.object({ config: configSchema }),
  },
  skills_list: {
    input: z.null(),
    output: z.object({ skills: z.array(skillOptionSchema) }),
  },
  board_get: {
    input: z
      .object({
        projectId: z.string().nullable(),
        preferredBbProjectId: z.string().nullable().optional(),
        showArchived: z.boolean().default(false),
      })
      .strict(),
    output: boardDataSchema,
  },
  quick_add: {
    input: z
      .object({
        projectId: z.string(),
        prompt: z.union([
          promptDraftSchema.refine(
            (draft) => draft.text.trim().length > 0,
            "Write a task prompt first.",
          ),
          z
            .string()
            .min(1, "Write a task prompt first.")
            .refine((value) => value.trim().length > 0, "Write a task prompt first."),
        ]),
        status: taskStatusSchema,
        taskType: taskTypeSchema.default(DEFAULT_TASK_TYPE),
        triggerIds: z.array(z.string()).default([]),
        attachments: z.array(quickAddAttachmentSchema).default([]),
        model: modelSelectionSchema.optional(),
      })
      .strict(),
    output: z.object({
      task: taskSummarySchema,
      runs: z.array(boardRunSchema),
      attachmentErrors: z.array(attachmentFailureSchema).optional(),
    }),
  },
  run_task: {
    input: z
      .object({
        taskId: z.string(),
        name: z.string().max(120).default(""),
        environment: triggerEnvironmentSchema.default(DEFAULT_TRIGGER_ENVIRONMENT),
        prompt: promptDraftSchema.refine(
          (draft) => draft.text.trim().length > 0,
          "Write a run prompt first.",
        ),
        model: modelSelectionSchema.optional(),
      })
      .strict(),
    output: z.object({
      task: taskSummarySchema,
      runs: z.array(boardRunSchema),
    }),
  },
  retry_run: {
    input: z.object({ runId: z.string() }).strict(),
    output: z.object({ run: boardRunSchema }),
  },
  move_task: {
    input: z
      .object({
        taskId: z.string(),
        status: taskStatusSchema,
      })
      .strict(),
    output: z.object({
      task: taskSummarySchema,
      runs: z.array(boardRunSchema),
    }),
  },
  edit_task: {
    input: z
      .object({
        taskId: z.string(),
        prompt: promptDraftSchema.refine(
          (draft) => draft.text.trim().length > 0,
          "Write a task prompt first.",
        ),
      })
      .strict(),
    output: z.object({ task: taskSummarySchema }),
  },
  set_task_type: {
    input: z
      .object({
        taskId: z.string(),
        taskType: taskTypeSchema,
      })
      .strict(),
    output: z.object({ task: taskSummarySchema }),
  },
  unarchive_task: {
    input: z.object({ taskId: z.string() }).strict(),
    output: z.object({ task: taskSummarySchema }),
  },
});
