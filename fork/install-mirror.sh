#!/bin/bash
# Install the static file server for this machine. Only the feed directory is public on loopback.
set -euo pipefail

root="$HOME/Dev/forks/t3code-fork"
listen=127.0.0.1:43771
case "$(uname -s)" in
  Linux)
    mkdir -p "$root-linux-releases/feed" "$HOME/.config/systemd/user"
    unit=t3code-fork-mirror.service
    cat >"$HOME/.config/systemd/user/$unit" <<EOF
[Unit]
Description=Local Cadence server updates
[Service]
ExecStart=/usr/bin/busybox httpd -f -p $listen -h %h/Dev/forks/t3code-fork-linux-releases/feed
Restart=on-failure
NoNewPrivileges=yes
[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload
    systemctl --user enable --now "$unit"
    ;;
  Darwin)
    mkdir -p "$root/release/feed" "$HOME/Library/LaunchAgents"
    agent() {
      local label="com.baptistearno.cadence-$1"
      local file="$HOME/Library/LaunchAgents/$label.plist"
      cat >"$file" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array>$2</array>
$3
<key>StandardOutPath</key><string>$HOME/Library/Logs/$label.log</string>
<key>StandardErrorPath</key><string>$HOME/Library/Logs/$label.log</string>
</dict></plist>
EOF
      plutil -lint "$file"
      launchctl bootout "gui/$UID/$label" 2>/dev/null || true
      launchctl bootstrap "gui/$UID" "$file"
    }
    agent mirror "<string>/opt/homebrew/bin/caddy</string><string>file-server</string>
      <string>--root</string><string>$root/release/feed</string>
      <string>--listen</string><string>$listen</string><string>--no-compress</string>" \
      "<key>KeepAlive</key><true/>
      <key>EnvironmentVariables</key><dict>
      <key>XDG_DATA_HOME</key><string>$root/release/caddy-data</string>
      <key>XDG_CONFIG_HOME</key><string>$root/release/caddy-config</string></dict>"
    # Use the GUI keychain even if T3's scheduled provider never started.
    agent retry "<string>/bin/zsh</string><string>-lc</string>
      <string>[[ -x $root/fork/install-mirror.sh ]] &amp;&amp; exec $root/fork/nightly.sh --retry</string>" \
      '<key>StartCalendarInterval</key><dict>
      <key>Hour</key><integer>6</integer><key>Minute</key><integer>20</integer></dict>'
    ;;
  *) exit 64 ;;
esac
