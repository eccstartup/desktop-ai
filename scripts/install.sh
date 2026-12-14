#!/usr/bin/env bash
# 把打包好的 app 拷进「应用程序」
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="dist/mac-arm64/知了.app"
if [ ! -d "$SRC" ]; then
  echo "先跑 npm run pack"
  exit 1
fi
DEST="${HOME}/Applications"
mkdir -p "$DEST"
rm -rf "${DEST}/知了.app"
cp -R "$SRC" "${DEST}/知了.app"
xattr -dr com.apple.quarantine "${DEST}/知了.app" 2>/dev/null || true
echo "已安装到 ${DEST}/知了.app，去启动台或 Finder 里打开吧"
