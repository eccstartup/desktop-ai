#!/usr/bin/env bash
# 打包入口：electron-builder 只负责组装；app 由 scripts/adhoc-sign.sh 用稳定身份签名，
# 然后再从已签名的 app 生成 DMG，避免 electron-builder 给自签名身份逐个文件加 --timestamp 卡住。
set -euo pipefail
cd "$(dirname "$0")/.."

MODE="${1:-dir}"
export PATH="$PWD/node_modules/.bin:$PATH"
export ELECTRON_BUILDER_CACHE="${ELECTRON_BUILDER_CACHE:-$PWD/.cache/electron-builder}"
bash scripts/build-desktop-helper.sh
electron-vite build
electron-builder --mac --dir
bash scripts/adhoc-sign.sh

# 第三方插件必须由用户在设置里单独安装，不能随知了安装包分发。
if ./node_modules/.bin/asar list "dist/mac-arm64/知了.app/Contents/Resources/app.asar" | grep -q '^/plugins/'; then
  echo "打包失败：app.asar 中出现了 plugins/ 目录。请检查 electron-builder.yml 的 files。" >&2
  exit 1
fi

if [ "$MODE" = "dmg" ]; then
  electron-builder --mac dmg --prepackaged "dist/mac-arm64/知了.app"
fi
