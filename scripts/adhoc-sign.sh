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
  # codesign 在部分系统上只按搜索列表找身份，--keychain 单参数并不足够。
  # 沿用旧办法：临时把项目钥匙串放进用户搜索列表，签名后立刻恢复。
  ORIG="$(security list-keychains -d user | tr -d '"')"
  restore_keychains() {
    security list-keychains -d user -s $ORIG >/dev/null 2>&1 || true
  }
  trap restore_keychains EXIT

  # 钥匙串密码只用于本机签名，不进入 app、日志或模型上下文
  security unlock-keychain -p zhiliao "$KC" >/dev/null 2>&1 || true
  security list-keychains -d user -s "$KC" $ORIG
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k zhiliao "$KC" >/dev/null 2>&1 || true
  if security find-identity -v -p codesigning 2>/dev/null | grep -F "$IDENTITY" >/dev/null &&
    codesign --force --deep --sign "$IDENTITY" "$APP" &&
    codesign -dv --verbose=4 "$APP" 2>&1 | grep -F "Authority=${IDENTITY}" >/dev/null; then
    restore_keychains
    trap - EXIT
    echo "已用稳定身份签名：${APP}"
    exit 0
  fi
  restore_keychains
  trap - EXIT
  echo "找到项目稳定签名身份，但签名失败；为避免更新后系统权限丢失，不退回 ad-hoc（确需临时跳过可设置 ZHILIAO_ALLOW_ADHOC=1）。" >&2
  if [ "${ZHILIAO_ALLOW_ADHOC:-0}" != "1" ]; then
    exit 1
  fi
fi

codesign --force --deep --sign - "$APP"
echo "已用 ad-hoc 签名（稳定身份不可用）：${APP}"
