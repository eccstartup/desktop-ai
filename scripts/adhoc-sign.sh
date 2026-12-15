#!/usr/bin/env bash
# 用固定的自签名身份签名，保证 app 的「身份」跨版本不变，macOS 权限不会每次更新都掉。
# 没有稳定身份时退回 ad-hoc。
set -euo pipefail
cd "$(dirname "$0")/.."

APP="$(ls -d dist/mac-arm64/*.app 2>/dev/null | head -1 || true)"
if [ -z "${APP}" ]; then
  echo "没找到 dist/mac-arm64 下的 .app，先跑 npm run pack"
  exit 1
fi

KC="$PWD/.signing/zhiliao-sign.keychain"
IDENTITY="Zhiliao Local Signing"

if [ -f "$KC" ]; then
  # 钥匙串密码只用于本机签名，不进入 app、日志或模型上下文
  security unlock-keychain -p zhiliao "$KC" >/dev/null 2>&1 || true
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k zhiliao "$KC" >/dev/null 2>&1 || true
  if codesign --force --deep --sign "$IDENTITY" --keychain "$KC" "$APP"; then
    echo "已用稳定身份签名：${APP}"
    exit 0
  fi
fi

codesign --force --deep --sign - "$APP"
echo "已用 ad-hoc 签名（稳定身份不可用）：${APP}"
