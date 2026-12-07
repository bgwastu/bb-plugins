import React, { useEffect, useState } from "react";
import { definePluginApp, experimental_Icon as Icon, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { SOUND_NAMES } from "./sound-names";
import {
  getAudioDiagnosticStatus,
  playBellSound,
  setupAudioUnlockListeners,
} from "./audio-player";

type SoundKey = "sound" | "workflowSound" | "failSound";
// `gate` is the toggle the server checks before it rings that sound (server.ts).
const SOUND_ROWS: Array<{ key: SoundKey; label: string; gate: string; gateLabel: string }> = [
  { key: "sound", label: "Main turn", gate: "onIdle", gateLabel: "Chime on turn finish" },
  { key: "workflowSound", label: "Workflow", gate: "chimeOnWorkflow", gateLabel: "Chime on workflow / subagent" },
  { key: "failSound", label: "Failure", gate: "onFailed", gateLabel: "Chime on turn failed" },
];
const GROUPS: Record<string, string> = {
  alert: "Alerts", "bip-bop": "Bip-bops", nope: "Failures",
  staplebops: "Staplebops", yup: "Success", pinda: "Other",
};
const groupOf = (sound: string) => sound.startsWith("bip-bop") ? "bip-bop" : sound.split("-")[0] || "other";
const labelOf = (sound: string) => sound.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");

function SoundOptions() {
  return <>{Object.entries(GROUPS).map(([group, label]) => {
    const sounds = SOUND_NAMES.filter((sound) => groupOf(sound) === group);
    return <optgroup key={group} label={label}>{sounds.map((sound) => <option key={sound} value={sound}>{labelOf(sound)}</option>)}</optgroup>;
  })}</>;
}

function BellSettingsSection() {
  const { values } = useSettings();
  const rpc = useRpc<typeof rpcContract>();
  const [sounds, setSounds] = useState<Record<SoundKey, string>>({
    sound: String(values?.sound ?? "bip-bop-01"),
    workflowSound: String(values?.workflowSound ?? "yup-01"),
    failSound: String(values?.failSound ?? "nope-03"),
  });

  useEffect(() => {
    setSounds({
      sound: String(values?.sound ?? "bip-bop-01"),
      workflowSound: String(values?.workflowSound ?? "yup-01"),
      failSound: String(values?.failSound ?? "nope-03"),
    });
  }, [values?.sound, values?.workflowSound, values?.failSound]);

  const [problem, setProblem] = useState("");

  const updateSound = async (key: SoundKey, value: string) => {
    const previous = sounds[key];
    setSounds((current) => ({ ...current, [key]: value }));
    setProblem("");
    try {
      await rpc.call("bell_update_settings", { [key]: value });
    } catch {
      setSounds((current) => ({ ...current, [key]: previous }));
      setProblem("Could not save that sound. Try again.");
    }
  };

  const preview = async (value: string) => {
    const volume = Number.parseFloat(String(values?.volume ?? "0.8"));
    setProblem("");
    try {
      await playBellSound(value, Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0.8);
    } catch {
      setProblem("The browser blocked the sound. Click anywhere on the page, then try again.");
    }
  };

  return (
    <div className="@container space-y-2 pt-1">
      <div className="divide-y overflow-hidden rounded-md border">
        {SOUND_ROWS.map(({ key, label, gate, gateLabel }) => {
          const off = values?.[gate] === false;
          return (
            <div key={key} className="grid items-center gap-2 px-3 py-2 @min-[440px]:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
              <div className="min-w-0">
                <label htmlFor={`bell-${key}`} className="text-sm font-medium">{label}</label>
                {off && <p className="text-xs text-muted-foreground">Turn on “{gateLabel}” to use this sound.</p>}
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <select
                  id={`bell-${key}`}
                  value={sounds[key]}
                  onChange={(event) => void updateSound(key, event.target.value)}
                  disabled={off}
                  className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm disabled:opacity-50"
                >
                  <SoundOptions />
                </select>
                <button type="button" onClick={() => void preview(sounds[key])} disabled={off}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
                  aria-label={`Preview ${label.toLowerCase()} sound`} title="Preview sound">
                  <Icon name="Play" className="size-3.5" aria-hidden />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
    </div>
  );
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "bell-bridge",
    mount({ signal }) {
      let active = true;
      const cleanupUnlock = setupAudioUnlockListeners();
      const wait = (ms: number) => new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, ms);
        signal.addEventListener("abort", () => { window.clearTimeout(timer); resolve(); }, { once: true });
      });
      async function openEventStream() {
        let retry = 1000;
        while (active && !signal.aborted) {
          try {
            const response = await fetch("/api/v1/plugins/bell/http/events", { signal, headers: { accept: "text/event-stream" }, credentials: "same-origin" });
            if (!response.ok || !response.body) throw new Error("SSE HTTP " + response.status);
            retry = 1000;
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            while (active && !signal.aborted) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
              let end: number;
              while ((end = buffer.indexOf("\n\n")) !== -1) {
                const frame = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                const data = frame.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
                if (!data) continue;
                try {
                  const event = JSON.parse(data);
                  if (event?.ring && event?.sound && (event.trigger !== "hidden-only" || document.hidden)) {
                    const amount = Number.parseFloat(String(event.volume ?? "0.8"));
                    await playBellSound(event.sound, Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0.8);
                  }
                } catch {}
              }
            }
            try { await reader.cancel(); } catch {}
          } catch {
            if (signal.aborted) break;
            await wait(retry);
            retry = Math.min(retry * 2, 15000);
          }
        }
      }
      void openEventStream();
      const ping = async () => {
        if (signal.aborted) return;
        try {
          await fetch("/api/v1/plugins/bell/http/status-ping", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(getAudioDiagnosticStatus()), signal, credentials: "same-origin" });
        } catch {}
      };
      void ping();
      const interval = window.setInterval(ping, 30000);
      return () => { active = false; window.clearInterval(interval); cleanupUnlock(); };
    },
  });
  app.slots.settingsSection({
    id: "bell-preview",
    component: BellSettingsSection,
  });
});
