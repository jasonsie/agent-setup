// Where each agent reads things, as paths from the home folder.
export const APPS = {
  'claude-code': {
    name: 'Claude Code',
    command: 'claude',
    skills: '.claude/skills',
    rules: '.claude/CLAUDE.md',
    settings: { path: '.claude/settings.json', format: 'json' },
    // Lists that mean "at least these": the device's own entries stay beside the default's.
    growingLists: ['permissions.allow'],
    // A running Claude Code rewrites ~/.claude.json itself, so its own command edits it. With CLAUDE_CONFIG_DIR set,
    // the command keeps the file in that folder instead.
    mcp: { path: '.claude.json', format: 'json', key: 'mcpServers', viaCommand: true, inFolder: '.claude.json' },
    folder: { variable: 'CLAUDE_CONFIG_DIR', path: '.claude' },
  },
  codex: {
    name: 'Codex',
    command: 'codex',
    skills: '.agents/skills',
    rules: '.codex/AGENTS.md',
    rulesOverride: { path: '.codex/AGENTS.override.md' },
    settings: { path: '.codex/config.toml', format: 'toml' },
    mcp: { path: '.codex/config.toml', format: 'toml', key: 'mcp_servers' },
    folder: { variable: 'CODEX_HOME', path: '.codex' },
  },
  pi: {
    name: 'Pi',
    command: 'pi',
    skills: '.agents/skills',
    rules: '.pi/agent/AGENTS.md',
    // Pi ignores AGENTS.md when this file exists, even empty.
    rulesOverride: { path: '.pi/agent/AGENTS.override.md', emptyHides: true },
    settings: { path: '.pi/agent/settings.json', format: 'json' },
    mcp: { path: '.pi/agent/mcp.json', format: 'json', key: 'mcpServers' },
    folder: { variable: 'PI_CODING_AGENT_DIR', path: '.pi/agent' },
  },
  antigravity: {
    name: 'Antigravity',
    command: 'agy',
    skills: '.gemini/config/skills',
    rules: '.gemini/GEMINI.md',
    settings: { path: '.gemini/antigravity-cli/settings.json', format: 'json' },
    growingLists: ['permissions.allow'],
    mcp: { path: '.gemini/config/mcp_config.json', format: 'json', key: 'mcpServers' },
  },
}
