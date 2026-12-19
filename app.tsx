// bb-plugin-thin-factory — a BB plugin frontend entry.
import { definePluginApp } from "@get-bb/plugin-sdk/app";

function ThinFactoryPage() {
  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center overflow-y-auto">
      <p className="text-2xl font-medium">hello</p>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "thin-factory",
    title: "Thin Factory",
    icon: "thin-factory/robot-factory",
    path: "thin-factory",
    component: ThinFactoryPage,
  });
});
