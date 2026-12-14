# Project Picker

Add a project from a connected machine using folder browsing or a recent-repository list. The picker includes live folder search, an editable and copyable path, and drag-and-drop for BB folder rows or file URLs. It checks dropped paths against the selected machine before using them.

Open it from the **Add project** sidebar action or the **Add project** action on the New thread screen. After creating a project from New thread, BB returns to the composer with the new project selected.

The plugin API does not currently replace or hide BB's built-in project-creation entry points. This picker is an additional plugin flow; removing the built-in entries requires a BB core extension point.

Install it from the repository:

```sh
bb plugin install git:https://github.com/bgwastu/bb-plugins.git@main --plugin project-picker
```
