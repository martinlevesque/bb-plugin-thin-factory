import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { ThinFactoryPage } from "./app/board-page";
import { ThinFactorySettings } from "./app/settings-page";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "thin-factory",
    title: "Thin Factory",
    icon: "thin-factory/robot-factory",
    path: "thin-factory",
    component: ThinFactoryPage,
  });
  app.slots.settingsSection({
    id: "thin-factory",
    title: "Thin Factory",
    description:
      "Default model, statuses, auto-archive, and the triggers that start threads when a task enters a status.",
    component: ThinFactorySettings,
  });
});
