#!/usr/bin/env bash
# 用固定的自签名身份签名，保证 app 的「身份」跨版本不变，macOS 权限不会每次更新都掉。
# 没有 .signing 时退回 ad-hoc。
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
  ORIG="$(security list-keychains -d user | tr -d '"')"
  security unlock-keychain -p zhiliao "$KC" >/dev/null 2>&1 || true
  security list-keychains -d user -s "$KC" $ORIG
  if security find-identity -v -p codesigning 2>/dev/null | grep -q "$IDENTITY"; then
    codesign --force --deep --sign "$IDENTITY" "$APP"
    security list-keychains -d user -s $ORIG
    echo "已用稳定身份签名：${APP}"
    exit 0
  fi
  security list-keychains -d user -s $ORIG
fi

codesign --force --deep --sign - "$APP"
echo "已用 ad-hoc 签名（没找到稳定身份）：${APP}"
