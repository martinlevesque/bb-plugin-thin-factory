import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  PERMISSION_MODES,
  TASK_STATUSES,
  isDefaultsReady,
} from "./shared";

const taskStatusSchema = z.enum(TASK_STATUSES);
const permissionModeSchema = z.enum(PERMISSION_MODES);
const promptSkillOriginSchema = z.enum(["builtin", "project", "user"]);
const skillOriginSchema = z.enum(["project", "user"]);

const promptMentionSchema = z
  .object({
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
    resource: z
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
      const token = `${mention.resource.trigger}${mention.resource.name}`;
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

const starterSchema = z
  .object({
    id: z.string().min(1).max(200),
    name: z.string().max(120),
    prompt: promptDraftSchema,
    firstEntryOnly: z.boolean().default(true),
  })
  .strict();

const startersSchema = z
  .object({
    backlog: z.array(starterSchema),
    todo: z.array(starterSchema),
    in_progress: z.array(starterSchema),
    in_review: z.array(starterSchema),
    done: z.array(starterSchema),
    canceled: z.array(starterSchema),
  })
  .strict();

const threadDefaultsSchema = z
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
    starters: startersSchema,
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
    let hasEnabledStarters = false;
    for (const status of TASK_STATUSES) {
      const enabled = config.enabledStatuses.includes(status);
      const ids = new Set<string>();
      config.starters[status].forEach((starter, index) => {
        if (ids.has(starter.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["starters", status, index, "id"],
            message: "Starter ids must be unique within a status.",
          });
        }
        ids.add(starter.id);
        if (enabled && starter.prompt.text.trim() === "") {
          ctx.addIssue({
            code: "custom",
            path: ["starters", status, index, "prompt", "text"],
            message: "Starter prompt cannot be empty.",
          });
        }
      });
      if (enabled && config.starters[status].length > 0) hasEnabledStarters = true;
    }
    if (hasEnabledStarters && !isDefaultsReady(config.defaults)) {
      ctx.addIssue({
        code: "custom",
        path: ["defaults"],
        message: "Choose a default provider and model before saving initial threads.",
      });
    }
  });

const taskSummarySchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  status: taskStatusSchema,
});

const boardRunSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  taskKey: z.string(),
  taskTitle: z.string(),
  taskStatus: taskStatusSchema,
  starterId: z.string(),
  starterName: z.string(),
  threadId: z.string().nullable(),
  state: z.enum(["started", "failed"]),
  error: z.string().nullable(),
  createdAt: z.number(),
});

const boardTaskSchema = taskSummarySchema.extend({
  projectId: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  runs: z.array(boardRunSchema),
});

const boardProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  linkedBbProjectId: z.string().nullable(),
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
      })
      .strict(),
    output: boardDataSchema,
  },
  quick_add: {
    input: z
      .object({
        projectId: z.string(),
        prompt: z
          .string()
          .min(1, "Write a task prompt first.")
          .refine((value) => value.trim().length > 0, "Write a task prompt first."),
        status: taskStatusSchema,
        starterIds: z.array(z.string()).default([]),
      })
      .strict(),
    output: z.object({
      task: taskSummarySchema,
      runs: z.array(boardRunSchema),
    }),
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
});
