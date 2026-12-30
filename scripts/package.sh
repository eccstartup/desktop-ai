#!/usr/bin/env bash
# 打包入口：electron-builder 只负责组装；app 由 scripts/adhoc-sign.sh 用稳定身份签名，
# 然后再从已签名的 app 生成 DMG，避免 electron-builder 给自签名身份逐个文件加 --timestamp 卡住。
set -euo pipefail
cd "$(dirname "$0")/.."

MODE="${1:-dir}"
export PATH="$PWD/node_modules/.bin:$PATH"
export ELECTRON_BUILDER_CACHE="${ELECTRON_BUILDER_CACHE:-$PWD/.cache/electron-builder}"
bash scripts/build-desktop-helper.sh
node scripts/build-kernel.mjs
electron-vite build
node scripts/build-supervisor.mjs

# 离线 / 弱网环境：若本地已有 Electron 发行 zip，解到 .cache/electron-dist 供 electron-builder
# 使用，避免打包阶段再次联网下载（缓存缺失时仍走 electron-builder 默认下载）。
ELECTRON_VERSION="$(node -p "require('./node_modules/electron/package.json').version")"
ELECTRON_DIST="$PWD/.cache/electron-dist"
if [ ! -d "$ELECTRON_DIST/Electron.app" ]; then
  ELECTRON_ZIP="$(find .cache/electron -name "electron-v${ELECTRON_VERSION}-darwin-arm64.zip" -print -quit 2>/dev/null || true)"
  if [ -n "$ELECTRON_ZIP" ]; then
    mkdir -p "$ELECTRON_DIST"
    unzip -q -o "$ELECTRON_ZIP" -d "$ELECTRON_DIST"
  fi
fi
BUILDER_EXTRA=()
if [ -d "$ELECTRON_DIST/Electron.app" ]; then
  BUILDER_EXTRA+=("-c.electronDist=$ELECTRON_DIST")
fi
electron-builder --mac --dir "${BUILDER_EXTRA[@]}"
bash scripts/adhoc-sign.sh

# 第三方插件必须由用户在设置里单独安装，不能随知了安装包分发。
if ./node_modules/.bin/asar list "dist/mac-arm64/知了.app/Contents/Resources/app.asar" | grep -q '^/plugins/'; then
  echo "打包失败：app.asar 中出现了 plugins/ 目录。请检查 electron-builder.yml 的 files。" >&2
  exit 1
fi

# 自更新内核 bundle / 源码 / 测试 / 离线工具链必须随应用可信资源发布，且位于 asar 之外。
KERNEL_DIR="dist/mac-arm64/知了.app/Contents/Resources/kernel"
for required in "default/dist/index.js" "source/index.ts" "tests/core.test.mjs" "builder.mjs" "toolchain/node/node" "toolchain/typescript/lib/typescript.js"; do
  if [ ! -f "$KERNEL_DIR/$required" ]; then
    echo "打包失败：app Resources 中缺少内核资源 $required。请检查 scripts/build-kernel.mjs 与 extraResources。" >&2
    exit 1
  fi
done

# 监督者 / 独立更新器随应用 Resources 发布；校验清单在打包与签名后保持不变。
SUPERVISOR_DIR="dist/mac-arm64/知了.app/Contents/Resources/supervisor"
if [ ! -f "$SUPERVISOR_DIR/supervisor.mjs" ] || [ ! -f "$SUPERVISOR_DIR/updater.mjs" ] || [ ! -f "$SUPERVISOR_DIR/SHA256SUMS" ]; then
  echo "打包失败：app Resources 中缺少 supervisor / updater 产物或 SHA256SUMS。请检查 electron-builder.yml 的 extraResources。" >&2
  exit 1
fi
(cd "$SUPERVISOR_DIR" && shasum -a 256 -c SHA256SUMS)

if [ "$MODE" = "dmg" ]; then
  electron-builder --mac dmg --prepackaged "dist/mac-arm64/知了.app" "${BUILDER_EXTRA[@]}"
fi
