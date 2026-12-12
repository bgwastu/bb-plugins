# Secret Guard

Keeps secrets out of bb chat history and out of the AI's context.

- Type `##secret##` in the composer, or paste something gitleaks recognizes: it becomes a `••••` marker. Click it to see the value; click again to hide it. The value is fetched on demand and never stored in the message.
- The value is stored encrypted (AES-256-GCM, key in the plugin's secret settings) and belongs to that thread only. Deleting the thread deletes its secrets.
- The agent is told that the value is unavailable and cannot run commands with it. To configure an application with credentials, use BB's secure `bb secret request NAME --write-env /path/to/.env` flow.
- A message that still contains a raw `##...##` or a detected secret is rejected before it is sent.

Needs `gitleaks` on the bb server machine for automatic detection (found on PATH or in mise).
