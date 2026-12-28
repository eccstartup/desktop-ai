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

SOURCE_KC="$PWD/.signing/zhiliao-sign.keychain"
STAGE_KC="$PWD/.cache/sign/zhiliao-sign.keychain"
IDENTITY="Zhiliao Local Signing"

if [ -f "$SOURCE_KC" ]; then
  # codesign 只在用户的钥匙串搜索列表里找身份。部分系统上 security list-keychains -s
  # 会静默不生效，所以这里使用缓存路径复制一份，并确保该路径在搜索列表里（本机已有
  # 缓存的搜索项时也能直接命中的）；这段缓存钥匙串在签名完成后立即清理。
  ORIG="$(security list-keychains -d user | tr -d '"')"
  cleanup_signing_keychain() {
    security list-keychains -d user -s $ORIG >/dev/null 2>&1 || true
    rm -f "$STAGE_KC"
  }
  trap cleanup_signing_keychain EXIT

  mkdir -p "$(dirname "$STAGE_KC")"
  cp "$SOURCE_KC" "$STAGE_KC"
  chmod 600 "$STAGE_KC"

  # 密码只由开发者在系统弹窗里输入，不写进脚本、日志或环境变量。
  # 先锁定钥匙串，确保每次签名都明确由人解锁。
  security lock-keychain "$STAGE_KC"
  echo "请输入项目钥匙串的密码来解锁 ${IDENTITY}（macOS 会弹出密码框）..." >&2
  security unlock-keychain -u "$STAGE_KC"
  security list-keychains -d user -s "$STAGE_KC" $ORIG || true
  if security find-identity -v -p codesigning 2>/dev/null | grep -F "$IDENTITY" >/dev/null &&
    codesign --force --deep --sign "$IDENTITY" --keychain "$STAGE_KC" "$APP" &&
    codesign -dv --verbose=4 "$APP" 2>&1 | grep -F "Authority=${IDENTITY}" >/dev/null; then
    cleanup_signing_keychain
    trap - EXIT
    echo "已用稳定身份签名：${APP}"
    exit 0
  fi
  cleanup_signing_keychain
  trap - EXIT
  echo "找到项目稳定签名身份，但签名失败；为避免更新后系统权限丢失，不退回 ad-hoc（确需临时跳过可设置 ZHILIAO_ALLOW_ADHOC=1）。" >&2
  if [ "${ZHILIAO_ALLOW_ADHOC:-0}" != "1" ]; then
    exit 1
  fi
fi

codesign --force --deep --sign - "$APP"
echo "已用 ad-hoc 签名（稳定身份不可用）：${APP}"
