# Global Prompt

An editor for the instruction files bb appends to the system prompt of every
agent, on every provider. Open **Instructions** in the sidebar:

- **Global** is `<bb data dir>/AGENTS.md`: every agent in every project.
- Each **project** is `<project folder>/.bb/AGENTS.md`: agents in that project,
  added after the global text.

The plugin adds no prompt of its own. The injection is bb's, so the files work
without the plugin, and edits made elsewhere show up here.

- A session reads the files when it starts. A running session keeps what it
  started with; open a new thread to pick up a change.
- Drafts survive switching between files. Saving checks that the file did not
  change since you opened it, and offers to load the newer version or overwrite
  it.
- The global file is stored once, on the machine bb's server runs on. The server
  builds every thread's prompt, so it applies on every machine. A project's file
  lives on that project's machine, and is read and written there.
- An empty file is ignored. Instructions are limited to 100,000 characters.
