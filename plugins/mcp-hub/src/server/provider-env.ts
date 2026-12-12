// What this plugin can turn OFF in a provider, so that what it turns on means
// something.
//
// A provider loads MCP servers of its own accord - Claude Code pulls the
// connectors attached to the signed-in claude.ai account - and those arrive
// alongside this plugin's tools, outside any selection this plugin keeps. The
// cost is not theoretical: twelve claude.ai connectors have been measured at
// roughly 188k prompt tokens a session.
//
// The default is to use MCP Hub's tool set in Claude Code without also loading
// the account's claude.ai connectors. Other provider-native MCP configuration
// is outside this environment-only integration's control.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export const DISABLE_CONNECTORS_SETTING = "disableClaudeConnectors";

export function registerProviderEnv(bb: BbPluginApi): void {
  const settings = bb.settings.define({
    [DISABLE_CONNECTORS_SETTING]: {
      type: "boolean",
      label: "Disable claude.ai connectors",
      description:
        "On by default for Claude Code threads started by BB. This stops connectors attached to your claude.ai account "
        + "while MCP Hub tools remain available. It does not disable MCP servers configured in ~/.claude.json or "
        + "project .mcp.json files. Codex, Pi, and Antigravity MCP settings are managed separately.",
      default: true,
    },
  });

  async function suppressing(): Promise<boolean> {
    try {
      return (await settings.get())[DISABLE_CONNECTORS_SETTING] === true;
    } catch {
      // A settings read that fails after dispose is not a reason to change a
      // provider's environment.
      return false;
    }
  }

  bb.providers.experimental_contributeEnv("claude-code", async () => {
    if (!(await suppressing())) return [];
    return [
      {
        name: "ENABLE_CLAUDEAI_MCP_SERVERS",
        value: "false",
        reason: "MCP Hub supplies tools in BB, so claude.ai connectors are off",
      },
    ];
  });

  // Without this the thread's environment view shows an override with no
  // account of itself. The label is what a user scanning that list reads.
  bb.providers.experimental_contributeEnvHealth("claude-code", async () =>
    (await suppressing())
      ? {
          label: "MCP Hub active",
          statusMessage: "claude.ai connectors are disabled; MCP Hub tools remain available in BB.",
        }
      : null,
  );
}
