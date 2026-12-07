# No Voice

Turns voice input off for BB. With the `voice` AI service set to **off**, BB drops
the microphone button from the composer and stops transcribing.

The plugin sets that selection when it loads and checks it every five minutes,
so turning voice back on in Settings is undone within that time. Uninstalling the
plugin does not restore it:

```sh
bb settings ai-services set voice automatic
```
