#!/usr/bin/env bash
# Setup script of a claude.ai cloud environment: paste it there by hand.
# Runs once as root on Ubuntu; the result is cached for about a week.
# It never fails the session: each step is guarded and the script ends with exit 0.
# Output: /opt/agent-setup.log (agent-setup) and /opt/agent-setup-report.txt (the plugin folders to load).

agent_setup_log=/opt/agent-setup.log
report=/opt/agent-setup-report.txt
bundle="$HOME/.local/share/agent-setup/current"
zkfy_setup="$bundle/plugins/zkfy/cloud/setup.sh"

# Files and links only: a cloud has no agent's plugin command to run.
npx -y github:jasonsie/agent-setup --files-only >"$agent_setup_log" 2>&1 || true

pinned_commit() {
  node -e 'const c=require(process.argv[1]);process.stdout.write(c.plugins[process.argv[2]]?.commit??"")' \
    "$bundle/config/config.json" "$1"
}

# zkfy's own script clones zkfy and web-clipper for their commands and setup. It gets the commit that was scanned,
# not the tag: a tag can move after the scan.
if [ -f "$zkfy_setup" ]; then
  ZKFY_REF="$(pinned_commit zkfy)" WEB_CLIPPER_REF="$(pinned_commit web-clipper)" bash "$zkfy_setup" || true
fi

# Every plugin is loaded from the scanned bundle copy, never from a clone. A folder that is not there is harmless here.
plugin_dirs=""
for plugin in web-clipper zkfy agent-flow web-teardown daily-log; do
  plugin_dirs="${plugin_dirs:+$plugin_dirs:}$bundle/plugins/$plugin"
done
echo "CLAUDE_CODE_PLUGIN_DIRS=$plugin_dirs" >"$report" || true

exit 0
