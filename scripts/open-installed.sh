#!/usr/bin/env bash
# 从带 ELECTRON_RUN_AS_NODE=1 的终端（例如 DSH）启动已安装的知了。
# 该变量会让 Electron 以 Node 模式运行：应用会在不打印任何错误的情况下立即以 0 退出。
# 这里显式清除它，避免被误判为安装包 / 启动失败。
set -euo pipefail

for app in "/Applications/知了.app" "$HOME/Applications/知了.app"; do
  if [ -d "$app" ]; then
    env -u ELECTRON_RUN_AS_NODE open "$app" "$@"
    exit 0
  fi
done

echo "找不到已安装的知了.app（已查找 /Applications 与 ~/Applications）" >&2
exit 1
