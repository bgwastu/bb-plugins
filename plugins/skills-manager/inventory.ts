import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";

export type Skill = Awaited<ReturnType<PluginBrowserBbSdk["skills"]["list"]>>["skills"][number];
export type Plugin = Awaited<ReturnType<PluginBrowserBbSdk["plugins"]["list"]>>["plugins"][number];

export const scopeLabels: Record<Skill["scope"], string> = {
  "bb-builtin": "Built into BB",
  "bb-project": "BB project skills",
  "bb-user": "BB user skills",
  "provider-project": "Provider project skills",
  "provider-user": "Provider user skills",
  "shared-project": "Shared project skills",
  "shared-user": "Shared user skills",
  plugin: "Plugin skills",
};

export function providerLabel(id: string): string {
  if (id === "codex") return "Codex";
  if (id === "claude-code") return "Claude Code";
  if (id === "pi") return "Pi";
  return id;
}

function isProviderSystemSkill(skill: Skill): boolean {
  return skill.scope === "provider-user" && !skill.manageable && /(?:^|[/\\])\.system[/\\]/.test(skill.filePath);
}

export function isBuiltInSkill(skill: Skill): boolean {
  return skill.scope === "bb-builtin" || skill.scope === "plugin" || isProviderSystemSkill(skill);
}

export function originOf(skill: Skill, plugins: ReadonlyMap<string, Plugin>): string {
  if (isProviderSystemSkill(skill)) {
    return skill.providers.length ? `Built into ${skill.providers.map(providerLabel).join(", ")}` : "Built into provider";
  }
  if (skill.scope !== "plugin") return scopeLabels[skill.scope];

  const owner = skill.pluginId ?? "Unknown owner";
  if (skill.providers.length) return `${skill.providers.map(providerLabel).join(", ")} plugin · ${owner}`;
  const installed = plugins.get(owner);
  if (installed) return `BB plugin · ${installed.name ?? installed.id}`;
  return `Plugin · ${owner}`;
}
