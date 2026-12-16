#!/usr/bin/env bash
# 用 Developer ID Application 对已经构建好的 .app（以及可选 DMG）做
# hardened runtime 签名 → Apple 公证 → staple。
#
# 这只用于分发版本；本地开发继续用 scripts/adhoc-sign.sh（自签名、不公证）。
#
# 使用前：
#   xcrun notarytool store-credentials zhiliao-notary \
#     --apple-id "you@example.com" --team-id "TEAMID" --password "app-specific-password"
#   export ZHILIAO_SIGN_IDENTITY='Developer ID Application: Your Name (TEAMID)'
#   export ZHILIAO_NOTARY_PROFILE='zhiliao-notary'
#
# 用法：
#   npm run pack
#   ZHILIAO_BUILD_DMG=1 npm run notarize      # 可选：公证后再生成并公证 DMG
#   或：npm run notarize -- /path/to/知了.app [/path/to/zhiliao-x.y.z-arm64.dmg]
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$PWD/node_modules/.bin:$PATH"

if [ "$(uname -s)" != "Darwin" ]; then
  echo "公证只能在 macOS 上执行"
  exit 1
fi

APP="${1:-$(ls -d dist/mac-arm64/*.app 2>/dev/null | head -1 || true)}"
DMG="${2:-}"
IDENTITY="${ZHILIAO_SIGN_IDENTITY:-}"
PROFILE="${ZHILIAO_NOTARY_PROFILE:-}"
ENTITLEMENTS="${ZHILIAO_ENTITLEMENTS:-build/entitlements.mac.plist}"

if [ -z "${APP}" ] || [ ! -d "${APP}" ]; then
  echo "找不到 .app；先运行 npm run pack（或显式传入 app 路径）"
  exit 1
fi
if [ -z "${IDENTITY}" ]; then
  echo '未设置 ZHILIAO_SIGN_IDENTITY（例如 "Developer ID Application: Your Name (TEAMID)"）'
  echo "注意：ad-hoc / 本地自签名不能通过 Apple 公证，必须使用 Developer ID Application 证书。"
  exit 1
fi
if [ -z "${PROFILE}" ]; then
  echo "未设置 ZHILIAO_NOTARY_PROFILE；先用 xcrun notarytool store-credentials 保存凭据"
  exit 1
fi
if [ ! -f "${ENTITLEMENTS}" ]; then
  echo "找不到 entitlements：${ENTITLEMENTS}"
  exit 1
fi
if ! security find-identity -v -p codesigning | grep -F "${IDENTITY}" >/dev/null; then
  echo "钥匙串里找不到签名身份：${IDENTITY}"
  exit 1
fi

# 1. 嵌套的原生 helper 先单独签；它会在 app 的 --deep 签名中再次被覆盖为一致的身份
HELPER="${APP}/Contents/Resources/zhiliao-desktop-spaces"
if [ -f "${HELPER}" ]; then
  codesign --force --options runtime --timestamp --sign "${IDENTITY}" "${HELPER}"
fi

# 2. 整个 app：Hardened Runtime + Apple 时间戳
#    优先用 @electron/osx-sign（electron-builder 自带依赖）逐个签嵌套组件；
#    它不存在时才退回 codesign --deep。
if [ -x "$PWD/node_modules/.bin/electron-osx-sign" ]; then
  OSX_SIGN_ARGS=(
    "${APP}"
    --identity "${IDENTITY}"
    --platform darwin
    --hardened-runtime
    --entitlements "${ENTITLEMENTS}"
  )
  if [ -f "${HELPER}" ]; then
    OSX_SIGN_ARGS+=("${HELPER}")
  fi
  "$PWD/node_modules/.bin/electron-osx-sign" "${OSX_SIGN_ARGS[@]}"
else
  codesign --force --deep --options runtime --timestamp \
    --entitlements "${ENTITLEMENTS}" --sign "${IDENTITY}" "${APP}"
fi
codesign --verify --deep --strict --verbose=2 "${APP}"

# 3. 公证 app（notarytool 需要 zip / dmg / pkg），然后 staple 到 app 上
APP_ZIP="${APP%.app}-notarize.zip"
rm -f "${APP_ZIP}"
ditto -c -k --keepParent "${APP}" "${APP_ZIP}"
xcrun notarytool submit "${APP_ZIP}" --keychain-profile "${PROFILE}" --wait
xcrun stapler staple "${APP}"
xcrun stapler validate "${APP}"
rm -f "${APP_ZIP}"
echo "app 已公证并 staple：${APP}"

# 4. 可选：从已公证的 app 生成 DMG，再单独签名 / 公证 / staple
if [ "${ZHILIAO_BUILD_DMG:-0}" = "1" ] && [ -z "${DMG}" ]; then
  electron-builder --mac dmg --prepackaged "${APP}"
  DMG="$(ls -t dist/*.dmg 2>/dev/null | head -1 || true)"
fi
if [ -n "${DMG}" ]; then
  if [ ! -f "${DMG}" ]; then
    echo "找不到 DMG：${DMG}"
    exit 1
  fi
  codesign --force --timestamp --sign "${IDENTITY}" "${DMG}"
  xcrun notarytool submit "${DMG}" --keychain-profile "${PROFILE}" --wait
  xcrun stapler staple "${DMG}"
  xcrun stapler validate "${DMG}"
  echo "DMG 已公证并 staple：${DMG}"
fi

echo "下一步自检："
echo "  spctl -a -vv \"${APP}\""
echo "  codesign -dv --verbose=4 \"${APP}\""
