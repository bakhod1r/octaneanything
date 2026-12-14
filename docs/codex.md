# octane-anything for Codex

The repository root is a Codex plugin: a manifest (`.codex-plugin/plugin.json`) whose `"skills": "./skills/"` points at the root `skills/` folder. The skill `skills/octane-anything/SKILL.md` teaches Codex the port loop (bridge, record, write the `.tsrx` port, diff, gate). There is one copy of the skill, shared with the Claude plugin layout.

## Install

1. Install the CLI in the project you are porting:

   ```sh
   npm i -D octane-anything octane
   ```

2. Add the repository (or the installed package folder) as a plugin in Codex, or copy `skills/octane-anything` into
   `~/.codex/skills/` to use only the skill.

3. Optional, for the MCP tools (`bridge`, `record`, `diff`, `gate`, `fuzz`, `confidence` and the
   rest): add the server to `~/.codex/config.toml`:

   ```toml
   [mcp_servers.octane-anything]
   command = "npx"
   args = ["octane-anything", "mcp"]
   ```

   Unit tools take an absolute unit path. A failed check is returned as a normal result with
   `ok: false`; only a broken call is an error.

Without the MCP server, Codex runs the same commands through the shell (`npx octane-anything gate
<unit>`); the skill covers both.
