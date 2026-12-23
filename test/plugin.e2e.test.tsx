// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
import { defaultConfig } from "../shared/model";

let host: FakePluginHost | undefined;
let slot: RenderedSlot | undefined;
let app: CapturedPluginApp;

beforeAll(async () => {
  app = await loadPluginApp(() => import("../app"));
});

beforeEach(async () => {
  host = createFakePluginHost({ pluginId: "thin-factory" });
  await plugin(host.bb);
});

afterEach(async () => {
  slot?.lifecycle.unmount();
  slot = undefined;
  await host?.harness.lifecycle.dispose();
  host = undefined;
});

describe("thin-factory plugin", () => {
  describe("backend registration", () => {
    let config: unknown;

    beforeEach(async () => {
      config = await host!.harness.behavior.callRpc("config_get", null);
    });

    it("logs loaded on startup", () => {
      expect(host!.harness.inspection.logEntries).toContainEqual({
        level: "info",
        message: "loaded",
      });
    });

    it("registers the task-watch service", () => {
      expect(host!.harness.inspection.registrations.services.map((service) => service.name)).toContain(
        "task-watch",
      );
    });

    it("registers the RPC methods", () => {
      expect(host!.harness.inspection.registrations.rpcMethods).toEqual(
        expect.arrayContaining([
          "config_get",
          "config_set",
          "skills_list",
          "board_get",
          "quick_add",
          "run_task",
          "retry_run",
          "move_task",
          "edit_task",
          "set_task_type",
          "unarchive_task",
        ]),
      );
    });

    it("serves the default config", () => {
      expect(config).toEqual({ config: defaultConfig() });
    });
  });

  describe("app registration", () => {
    it("registers the nav panel", () => {
      expect(app.navPanels).toHaveLength(1);
      expect(app.navPanels[0]).toMatchObject({
        id: "thin-factory",
        title: "Thin Factory",
        icon: "thin-factory/robot-factory",
        path: "thin-factory",
      });
    });

    it("registers the settings section", () => {
      expect(app.settingsSections).toHaveLength(1);
      expect(app.settingsSections[0]).toMatchObject({
        id: "thin-factory",
        title: "Thin Factory",
      });
    });
  });

  describe("rendered nav panel", () => {
    let renderedSlot: RenderedSlot;

    beforeEach(() => {
      renderedSlot = renderSlot(
        app.navPanels[0]!,
        { subPath: "" },
        {
          context: { projectId: null },
          rpc: {
            config_get: () => ({ config: defaultConfig() }),
            skills_list: () => ({ skills: [] }),
            board_get: () => ({ projects: [], selectedProjectId: null, tasks: [] }),
          },
          sdk: { threads: { list: async () => [] } },
        },
      );
      slot = renderedSlot;
    });

    it("renders the create task button", async () => {
      expect(await renderedSlot.findByRole("button", { name: "Create task" })).toBeTruthy();
    });

    it("shows the empty BB projects message", async () => {
      expect(await renderedSlot.findByText(/No active BB projects yet/)).toBeTruthy();
    });
  });
});
