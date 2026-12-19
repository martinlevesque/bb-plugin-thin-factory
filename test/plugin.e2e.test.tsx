// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import {
  loadPluginApp,
  renderSlot,
  type CapturedPluginApp,
  type RenderedSlot,
} from "@get-bb/plugin-sdk/testing/app";
import plugin from "../server";
import { defaultConfig } from "../shared";

let host: FakePluginHost | undefined;
let slot: RenderedSlot | undefined;

afterEach(async () => {
  slot?.lifecycle.unmount();
  slot = undefined;
  await host?.harness.lifecycle.dispose();
  host = undefined;
});

describe("thin-factory plugin", () => {
  it("loads backend registrations and renders its nav panel", async () => {
    host = createFakePluginHost({ pluginId: "thin-factory" });
    await plugin(host.bb);
    expect(host.harness.inspection.logEntries).toContainEqual({
      level: "info",
      message: "loaded",
    });
    expect(host.harness.inspection.registrations.services.map((service) => service.name)).toContain(
      "task-watch",
    );
    expect(host.harness.inspection.registrations.rpcMethods).toEqual(
      expect.arrayContaining([
        "config_get",
        "config_set",
        "skills_list",
        "board_get",
        "quick_add",
        "move_task",
      ]),
    );

    const config = await host.harness.behavior.callRpc("config_get", null);
    expect(config).toEqual({ config: defaultConfig() });

    let app: CapturedPluginApp | undefined;
    app = await loadPluginApp(() => import("../app"));
    expect(app.navPanels).toHaveLength(1);
    const panel = app.navPanels[0]!;
    expect(panel).toMatchObject({
      id: "thin-factory",
      title: "Thin Factory",
      icon: "thin-factory/robot-factory",
      path: "thin-factory",
    });
    expect(app.settingsSections).toHaveLength(1);
    expect(app.settingsSections[0]).toMatchObject({
      id: "thin-factory",
      title: "Thin Factory",
    });

    slot = renderSlot(
      panel,
      { subPath: "" },
      {
        context: { projectId: null },
        rpc: {
          config_get: () => ({ config: defaultConfig() }),
          board_get: () => ({ projects: [], selectedProjectId: null, tasks: [] }),
        },
      },
    );
    expect(await slot.findByRole("button", { name: "Create task" })).toBeTruthy();
    expect(await slot.findByText(/No Tasks projects yet/)).toBeTruthy();
  });
});
