#!/usr/bin/env bash
# 安装 / 卸载知了监督者的用户级 LaunchAgent。
#
# 默认把 out/supervisor 的运行时复制到
#   ~/Library/Application Support/知了/supervisor/runtime/
# 并把 LaunchAgent 写到
#   ~/Library/LaunchAgents/com.eccstartup.zhiliao.supervisor.plist
# 运行时使用应用内的 Electron 可执行文件（ELECTRON_RUN_AS_NODE=1），
# 因此用户机器不需要额外安装 Node.js。
#
# 用法：
#   scripts/supervisor/install-launchagent.sh [--node <path>] [--root <dir>]
#       [--app <知了.app>] [--label <id>] [--print]
#   scripts/supervisor/install-launchagent.sh --uninstall [--label <id>]
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LABEL="com.eccstartup.zhiliao.supervisor"
ROOT="${ZHILIAO_SUPERVISOR_ROOT:-$HOME/Library/Application Support/知了/supervisor}"
APP="/Applications/知了.app"
NODE_BIN="${ZHILIAO_SUPERVISOR_NODE:-}"
MODE="install"
PRINT_ONLY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --node)
      NODE_BIN="$2"
      shift 2
      ;;
    --root)
      ROOT="$2"
      shift 2
      ;;
    --app)
      APP="$2"
      shift 2
      ;;
    --label)
      LABEL="$2"
      shift 2
      ;;
    --print)
      PRINT_ONLY=1
      shift
      ;;
    --uninstall)
      MODE="uninstall"
      shift
      ;;
    --help|-h)
      sed -n '2,17p' "$0"
      exit 0
      ;;
    *)
      echo "未知参数：$1" >&2
      exit 2
      ;;
  esac
done

PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"

if [ "$MODE" = "uninstall" ]; then
  launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
  rm -f "$PLIST"
  echo "已卸载 LaunchAgent：${LABEL}（版本状态与日志保留在 ${ROOT}）"
  exit 0
fi

if [ -z "$NODE_BIN" ]; then
  if [ -x "$APP/Contents/MacOS/知了" ]; then
    NODE_BIN="$APP/Contents/MacOS/知了"
  elif command -v node >/dev/null 2>&1; then
    NODE_BIN="$(command -v node)"
  else
    echo "找不到可用的 Node / Electron 可执行文件；请用 --node 指定，或先安装 /Applications/知了.app" >&2
    exit 1
  fi
fi
if [ ! -x "$NODE_BIN" ]; then
  echo "Node / Electron 可执行文件不存在或不可执行：$NODE_BIN" >&2
  exit 1
fi
if [ ! -f "$APP/Contents/Info.plist" ]; then
  echo "提示：找不到默认应用 $APP；如已有版本状态会忽略 --app，仅在首次登记时需要它。" >&2
fi

if [ "$PRINT_ONLY" = "0" ]; then
  # 构建产物必须在场；缺了就尝试从仓库构建。
  if [ ! -f "$REPO_ROOT/out/supervisor/supervisor.mjs" ]; then
    (cd "$REPO_ROOT" && node scripts/build-supervisor.mjs)
  fi
  mkdir -p "$ROOT/runtime" "$ROOT/logs" "$HOME/Library/LaunchAgents"
  rsync -a "$REPO_ROOT/out/supervisor/" "$ROOT/runtime/"
fi

RUNTIME="${ROOT}/runtime/supervisor.mjs"

emit_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${RUNTIME}</string>
    <string>--root</string>
    <string>${ROOT}</string>
    <string>--app</string>
    <string>${APP}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ELECTRON_RUN_AS_NODE</key>
    <string>1</string>
    <key>ZHILIAO_SUPERVISOR_ROOT</key>
    <string>${ROOT}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ProcessType</key>
  <string>Background</string>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${ROOT}/logs/launchd.out.log</string>
  <key>StandardErrorPath</key>
  <string>${ROOT}/logs/launchd.err.log</string>
</dict>
</plist>
EOF
}

if [ "$PRINT_ONLY" = "1" ]; then
  emit_plist
  exit 0
fi

emit_plist > "$PLIST"
plutil -lint "$PLIST" >/dev/null

# 先卸载旧的同名任务，再注册新的 plist。
launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl enable "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true

echo "已安装 LaunchAgent：${PLIST}"
echo "监督者根目录：${ROOT}"
echo "运行时：${RUNTIME}"
echo "Node / Electron：${NODE_BIN}（ELECTRON_RUN_AS_NODE=1）"
echo "查看状态：launchctl print gui/$(id -u)/${LABEL}"
echo "日志：${ROOT}/logs/supervisor.log"
