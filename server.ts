import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { registerThinFactoryCli } from "./server/cli";
import { rpcContract } from "./server/contract";
import { createCore } from "./server/core";

export default async function plugin(bb: BbPluginApi) {
  const core = createCore(bb);
  registerThinFactoryCli(bb, core);

  bb.rpc.register(rpcContract, {
    config_get: async () => ({ config: await core.getConfig() }),
    config_set: async (input) => ({ config: await core.saveConfig(input.config) }),
    skills_list: () => core.listSkills(),
    board_get: (input) => core.getBoard(input),
    quick_add: (input) => core.quickAdd(input),
    run_task: (input) => core.runTask(input),
    retry_run: async (input) => ({ run: await core.retryRun(input) }),
    move_task: (input) => core.moveTask(input),
    edit_task: async (input) => ({ task: await core.editTask(input) }),
    set_task_type: async (input) => ({ task: await core.setTaskType(input) }),
    unarchive_task: async (input) => ({ task: await core.unarchiveTask(input) }),
  });

  bb.background.service("task-watch", {
    start: (signal) => core.startWatcher(signal),
  });

  bb.log.info("loaded");

  bb.onDispose(() => {
    bb.log.info("disposed");
  });
}
