// The panel for editing the instruction files bb appends to every agent.
// React and @get-bb/plugin-sdk/app are provided by the host, never bundled.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { InstructionsPanel } from "./src/ui/panel.js";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "global-prompt",
    title: "Instructions",
    icon: "global-prompt/prompt",
    path: "global-prompt",
    component: InstructionsPanel,
  });
});
