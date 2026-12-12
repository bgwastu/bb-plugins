# Secret Guard

Keeps secrets out of bb chat history and out of the AI's context.

- Type `##secret##` in the composer, or paste something gitleaks recognizes: it becomes a `••••` marker. Click it to see the value; click again to hide it. The value is fetched on demand and never stored in the message.
- The value is stored encrypted (AES-256-GCM, key in the plugin's secret settings) and belongs to that thread only. Deleting the thread deletes its secrets.
- The agent sees only an excerpt and an env var name (`SECRET_xxxxxx`). It uses the secret through the `secret_exec` tool, which runs on the thread's machine and removes the value from the output.
- A message that still contains a raw `##...##` or a detected secret is rejected before it is sent.

Needs `gitleaks` on the bb server machine for automatic detection (found on PATH or in mise).
