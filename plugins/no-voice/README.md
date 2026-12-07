# No Voice

Removes voice input from BB.

- **Microphone button:** a small script hides it in every composer. BB shows it whenever
  the browser can record, whatever the voice setting says.
- **Transcription:** the plugin sets the `voice` AI service to **off** when it loads and
  checks every five minutes, so turning it back on in Settings is undone within that time.

Uninstalling the plugin brings the button back, but leaves the service off. To restore it:

```sh
bb settings ai-services set voice automatic
```
