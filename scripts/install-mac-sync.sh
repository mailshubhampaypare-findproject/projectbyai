#!/usr/bin/env bash
set -euo pipefail

PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/com.projectbyai.agent-inbox-sync.plist"
LOG_DIR="$HOME/.gemini/antigravity/scratch/projectbyai/agents/logs"
REPO_DIR="/Users/shubhampaypare/.gemini/antigravity/scratch/projectbyai"
NODE_BIN="$(which node)"

mkdir -p "$PLIST_DIR" "$LOG_DIR"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.projectbyai.agent-inbox-sync</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$REPO_DIR/scripts/sync-agent-inbox.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$REPO_DIR</string>
  <key>WatchPaths</key>
  <array>
    <string>/Users/shubhampaypare/Agent on work /projects</string>
  </array>
  <key>StartInterval</key>
  <integer>900</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/mac-inbox-sync.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/mac-inbox-sync.err.log</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST_PATH" 2>/dev/null || true
launchctl load "$PLIST_PATH"
echo "Installed and started LaunchAgent: $PLIST_PATH"
