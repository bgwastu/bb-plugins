# Secret Guard

Keeps secrets out of bb chat history and out of the AI's context.

- Type `||secret||` in the composer, or paste something gitleaks recognizes. It becomes a spoiler, like on Reddit or Discord: a solid block as wide as the secret. In a message, click it to reveal the value in place; it stays revealed and can be selected and copied. In the composer, click it to edit: it turns back into `||secret||` with the caret inside, and hides again when the caret leaves it, the composer loses focus, or you press Enter or Escape (which close the spoiler instead of sending). The value is fetched on demand and never stored in the message. Markers inside `` `code` `` or fenced blocks are left alone, and so is `a || b || c`.
- The value is stored encrypted (AES-256-GCM, key in the plugin's secret settings) and belongs to that thread only. Deleting the thread deletes its secrets.
- The agent sees `secret:<id>` and the length, never the value. It is told not to ask for the secret again. To save it to a dotenv file it runs:

  ```sh
  bb secret-guard write-env OPENAI_API_KEY=secret:ab12cd --write-env .env.local
  ```

  The value goes from the plugin straight into the file (mode 0600; existing `NAME=` lines are updated in place, the rest of the file is kept). The command prints only `{path, names, added, updated, unchanged}`. It works only for secrets sent in the same thread.
- A message that still contains a raw `||...||` or a detected secret is rejected before it is sent.

Needs `gitleaks` on the bb server machine for automatic detection (found on PATH or in mise).
