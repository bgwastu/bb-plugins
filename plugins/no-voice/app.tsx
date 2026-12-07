import { definePluginApp } from "@get-bb/plugin-sdk/app";

// bb 0.51 shows the microphone whenever the browser can record; the voice AI-service
// setting does not hide it. These are the labels of its start button (shared by every composer).
const HIDE_MICROPHONE = `[aria-label="Start voice input"], [aria-label^="Microphone warning"] { display: none !important; }`;

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "hide-microphone",
    mount({ signal }) {
      const style = document.createElement("style");
      style.textContent = HIDE_MICROPHONE;
      document.head.append(style);
      const dispose = () => style.remove();
      signal.addEventListener("abort", dispose, { once: true });
      return dispose;
    },
  });
});
