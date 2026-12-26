#!/usr/bin/env bash
# No AI Smell — Claude Code 도우미 제거
set -euo pipefail
NAME="com.noaismell.host"
for f in \
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/$NAME.json" \
  "$HOME/Library/Application Support/Google/Chrome Beta/NativeMessagingHosts/$NAME.json" \
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts/$NAME.json" \
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/$NAME.json" \
  "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts/$NAME.json" \
  "$HOME/.config/google-chrome/NativeMessagingHosts/$NAME.json" \
  "$HOME/.config/chromium/NativeMessagingHosts/$NAME.json" \
  "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/$NAME.json"; do
  [[ -f "$f" ]] && rm "$f" && echo "삭제: $f"
done
rm -rf "$HOME/.noaismell"
echo "제거했어요."
