#!/usr/bin/env bash
# No AI Smell — Claude Code 도우미(네이티브 메시징 호스트) 설치
# 사용법: ./native-host/install.sh <확장-ID>
#   확장 ID는 chrome://extensions 의 No AI Smell 카드나 설정 페이지에 나와요.
set -euo pipefail

EXT_ID="${1:-}"
if [[ ! "$EXT_ID" =~ ^[a-p]{32}$ ]]; then
  echo "사용법: $0 <확장-ID (영문 소문자 32자)>" >&2
  exit 1
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_BIN="$(command -v node || true)"
CLAUDE_BIN="$(command -v claude || true)"
[[ -z "$NODE_BIN" ]] && { echo "node를 찾을 수 없어요. Node.js 18 이상을 설치해주세요." >&2; exit 1; }
[[ -z "$CLAUDE_BIN" ]] && { echo "claude를 찾을 수 없어요. Claude Code를 설치하고 로그인해주세요." >&2; exit 1; }

NAME="com.noaismell.host"
APP_DIR="$HOME/.noaismell"
WRAPPER="$APP_DIR/host.sh"

case "$(uname -s)" in
  Darwin)
    TARGETS=(
      "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
      "$HOME/Library/Application Support/Google/Chrome Beta/NativeMessagingHosts"
      "$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
      "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
      "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
    ) ;;
  Linux)
    TARGETS=(
      "$HOME/.config/google-chrome/NativeMessagingHosts"
      "$HOME/.config/chromium/NativeMessagingHosts"
      "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
    ) ;;
  *) echo "macOS와 Linux만 지원해요." >&2; exit 1 ;;
esac

# 크롬은 PATH가 거의 없는 환경에서 도우미를 실행하므로 절대 경로로 고정
mkdir -p "$APP_DIR"
cat > "$WRAPPER" <<EOF
#!/usr/bin/env bash
export NAS_CLAUDE_BIN="$CLAUDE_BIN"
export USER="\${USER:-\$(id -un)}"
export PATH="$(dirname "$CLAUDE_BIN"):$(dirname "$NODE_BIN"):/usr/bin:/bin:\$PATH"
exec "$NODE_BIN" "$HERE/host.mjs"
EOF
chmod +x "$WRAPPER"

MANIFEST=$(cat <<EOF
{
  "name": "$NAME",
  "description": "No AI Smell - Claude Code helper",
  "path": "$WRAPPER",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF
)

installed=0
for dir in "${TARGETS[@]}"; do
  parent="$(dirname "$dir")"
  [[ -d "$parent" ]] || continue
  mkdir -p "$dir"
  printf '%s\n' "$MANIFEST" > "$dir/$NAME.json"
  echo "설치: $dir/$NAME.json"
  installed=1
done
[[ $installed -eq 1 ]] || { echo "Chrome 설정 폴더를 찾지 못했어요." >&2; exit 1; }

echo
echo "완료! 확장 설정 페이지에서 [연결 테스트]를 눌러보세요."
echo "  claude: $CLAUDE_BIN"
echo "  node:   $NODE_BIN"
