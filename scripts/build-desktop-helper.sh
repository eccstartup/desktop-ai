#!/usr/bin/env bash
# 构建 macOS 原生组件：
#   - 读取每个显示器当前 Space 的 CLI helper
#   - 把窗口绑定到具体 Space 的 N-API addon（需要 Node 头文件；缺失时跳过并回退）
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(uname -s)" != "Darwin" ]; then
  echo "desktop helper only builds on macOS"
  exit 0
fi
mkdir -p native/bin
swiftc -O native/desktop-spaces.swift -o native/bin/zhiliao-desktop-spaces
echo "built native/bin/zhiliao-desktop-spaces"
# Caps Lock 中英切换：非激活面板里系统不给切，由 helper 用 TIS API 补上。
swiftc -O native/input-source.swift -o native/bin/zhiliao-input-source
echo "built native/bin/zhiliao-input-source"

# 逐 Space 窗口绑定 addon。头文件随仓库提供（native/include/node），
# 不依赖本机是否安装了 Node 头文件。
NODE_INCLUDE="${NODE_INCLUDE:-$PWD/native/include/node}"
ADDON_OUT="native/bin/zhiliao-space-window.node"
if [ ! -f "$NODE_INCLUDE/node_api.h" ]; then
  echo "警告：找不到 Node-API 头文件（$NODE_INCLUDE），跳过逐 Space 窗口绑定 addon（回退到按活动 Space 显示 / 隐藏）"
  rm -f "$ADDON_OUT"
  exit 0
fi
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
rm -f "$ADDON_OUT"
if clang++ -std=c++17 -O2 -DNAPI_VERSION=8 -I"$NODE_INCLUDE" -fobjc-arc \
  -c native/space-window.mm -o "$TMP_DIR/space-window.o" \
  && clang++ -bundle -undefined dynamic_lookup -o "$ADDON_OUT" \
    "$TMP_DIR/space-window.o" -framework Cocoa -framework Foundation; then
  echo "built $ADDON_OUT"
else
  echo "警告：逐 Space 窗口绑定 addon 构建失败，已跳过（回退到按活动 Space 显示 / 隐藏）"
  rm -f "$ADDON_OUT"
fi
