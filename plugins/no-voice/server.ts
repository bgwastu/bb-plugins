// bb shows the composer's microphone button only while a voice AI service is
// selected for the `voice` task. Selecting "off" removes the button and stops
// transcription, so this plugin keeps that one setting on "off".
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default function definePlugin(bb: BbPluginApi): void {
  async function turnVoiceOff(): Promise<void> {
    const { selections } = await bb.sdk.system.aiServices();
    if (selections.voice.mode === "off") return;
    await bb.sdk.system.setAiServiceSelection({ task: "voice", selection: { mode: "off" } });
  }

  // Runs on load, so a failure is only visible in `bb plugin list` (last_error).
  bb.background.service("voice-off", {
    async start(signal) {
      await turnVoiceOff();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
  });

  // Puts the setting back if someone turns voice on again.
  bb.background.schedule("voice-off", "*/5 * * * *", turnVoiceOff);
}
