#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(node -p 'require("./package.json").version')"
tag="v${version}"
notes="docs/release-notes/release-notes-${tag}.md"
dmg="dist/zhiliao-${version}-arm64.dmg"
app="dist/mac-arm64/知了.app"
repo="eccstartup/desktop-ai"
replace=0
channel=stable
plan=0
for arg in "$@"; do
  case "$arg" in
    --replace) replace=1 ;;
    --nightly) channel=nightly ;;
    --plan) plan=1 ;;
    *)
      echo "用法：scripts/release-mac.sh [--nightly] [--replace] [--plan]" >&2
      exit 2
      ;;
  esac
done

if [ "$channel" = nightly ]; then
  if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]+$ ]]; then
    echo "Nightly 需要独立的 x.y.z-nightly.N 版本号" >&2
    exit 2
  fi
  release_flags=(--prerelease --latest=false)
  title="知了 ${version} · macOS Nightly"
else
  if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "稳定版只接受 x.y.z，预览版请使用 --nightly" >&2
    exit 2
  fi
  release_flags=(--latest)
  title="知了 ${version} · macOS"
fi
if [ "$plan" = 1 ]; then
  printf '%s\n' "$channel $tag ${release_flags[*]}" "$notes" "$dmg"
  exit 0
fi

commit="$(git rev-parse HEAD)"
if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
  echo "macOS 发布需在 Apple Silicon Mac 上构建" >&2
  exit 1
fi
if [ -n "$(git status --porcelain)" ]; then
  echo "请先提交版本号和发布说明，确保安装包与提交一致" >&2
  exit 1
fi
if [ ! -s "$notes" ]; then
  echo "找不到发布说明：$notes" >&2
  exit 1
fi
remote_commit="$(git ls-remote origin refs/heads/main | cut -f1)"
if [ "$remote_commit" != "$commit" ]; then
  echo "请先将当前提交推送到 origin/main" >&2
  exit 1
fi
release_exists=0
if gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
  if [ "$replace" != 1 ]; then
    echo "$tag 已存在，请检查对应的 Release；需要同版本替换安装包时加 --replace" >&2
    exit 1
  fi
  release_exists=1
fi

npm run dist
codesign --verify --deep --strict "$app"
for key in CFBundleShortVersionString CFBundleVersion; do
  installed_version="$(/usr/libexec/PlistBuddy -c "Print :$key" "$app/Contents/Info.plist")"
  if [ "$installed_version" != "$version" ]; then
    echo "$key 版本不匹配：$installed_version（预期 $version）" >&2
    exit 1
  fi
done
hdiutil verify "$dmg"

# 监督者 / 独立更新器必须随 app Resources 一起发布，并用其中的校验清单自检。
supervisor_dir="$app/Contents/Resources/supervisor"
for f in supervisor.mjs updater.mjs manifest.json SHA256SUMS; do
  if [ ! -f "$supervisor_dir/$f" ]; then
    echo "发布失败：app Resources 缺少 supervisor/$f" >&2
    exit 1
  fi
done
(cd "$supervisor_dir" && shasum -a 256 -c SHA256SUMS)

# 同时发布一个可检查、可手工安装的监督者归档；DMG 内也包含同样内容。
supervisor_tar="dist/zhiliao-${version}-arm64-supervisor.tar.gz"
tar -czf "$supervisor_tar" -C out/supervisor .
sums="dist/zhiliao-${version}-arm64.SHA256SUMS"
(
  cd dist
  shasum -a 256 "$(basename "$dmg")" "$(basename "$supervisor_tar")"
) > "$sums"

# 可选：用已有签名身份对发布校验清单做 CMS（Detached）签名。
# 本地自签名 / ad-hoc 发布没有 Developer ID 时不会生成签名，脚本会明确提示。
sums_sig=""
if [ -n "${ZHILIAO_MANIFEST_SIGN_IDENTITY:-}" ]; then
  if security cms -S -N "$ZHILIAO_MANIFEST_SIGN_IDENTITY" -i "$sums" -o "${sums}.sig" >/dev/null 2>&1; then
    sums_sig="${sums}.sig"
    echo "发布校验清单已签名：${sums_sig}"
  else
    rm -f "${sums}.sig"
    echo "警告：无法用 ${ZHILIAO_MANIFEST_SIGN_IDENTITY} 签名校验清单（仍需保证 DMG 的 Developer ID 签名与公证）" >&2
  fi
else
  echo "提示：未设置 ZHILIAO_MANIFEST_SIGN_IDENTITY，SHA256SUMS 仅作为完整性清单，未做 CMS 签名。" >&2
fi

release_assets=("$dmg" "$supervisor_tar" "$sums")
if [ -n "$sums_sig" ]; then
  release_assets+=("$sums_sig")
fi

if [ "$release_exists" = 1 ]; then
  # 同版本补发：把标签移到新提交，并覆盖发布说明与同名安装包。
  git tag -f "$tag" "$commit"
  git push --force origin "${commit}:refs/tags/${tag}"
  gh release upload "$tag" "${release_assets[@]}" --repo "$repo" --clobber
  gh release edit "$tag" --repo "$repo" "${release_flags[@]}" \
    --title "$title" --notes-file "$notes"
else
  git push origin "${commit}:refs/tags/${tag}"
  gh release create "$tag" "${release_assets[@]}" --repo "$repo" --verify-tag "${release_flags[@]}" \
    --title "$title" --notes-file "$notes"
fi
