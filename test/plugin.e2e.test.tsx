// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  createFakePluginHost,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import {
  loadPluginApp,
  renderSlot,
  type RenderedSlot,
} from "@get-bb/plugin-sdk/testing/app";
import plugin from "../server";

let host: FakePluginHost | undefined;
let slot: RenderedSlot | undefined;

afterEach(async () => {
  slot?.lifecycle.unmount();
  slot = undefined;
  await host?.harness.lifecycle.dispose();
  host = undefined;
});

describe("thin-factory plugin", () => {
  it("loads the backend and renders its nav panel", async () => {
    host = createFakePluginHost({ pluginId: "thin-factory" });
    await plugin(host.bb);
    expect(host.harness.inspection.logEntries).toContainEqual({
      level: "info",
      message: "loaded",
    });

    const app = await loadPluginApp(() => import("../app"));
    expect(app.navPanels).toHaveLength(1);
    const panel = app.navPanels[0]!;
    expect(panel).toMatchObject({
      id: "thin-factory",
      title: "Thin Factory",
      icon: "thin-factory/robot-factory",
      path: "thin-factory",
    });

    slot = renderSlot(panel, { subPath: "" });
    expect(await slot.findByText("hello")).toBeTruthy();
  });
});
