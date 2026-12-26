#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

version="$(node -p 'require("./package.json").version')"
tag="v${version}"
notes="docs/release-notes/release-notes-${tag}.md"
dmg="dist/zhiliao-${version}-arm64.dmg"
app="dist/mac-arm64/知了.app"
commit="$(git rev-parse HEAD)"
repo="eccstartup/desktop-ai"

if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
  echo "macOS 发布需在 Apple Silicon Mac 上构建" >&2
  exit 1
fi
if [ -n "$(git status --porcelain)" ]; then
  echo "请先提交版本号和发布说明，确保安装包与提交一致" >&2
  exit 1
fi
if [ ! -f "$notes" ]; then
  echo "找不到发布说明：$notes" >&2
  exit 1
fi
remote_commit="$(git ls-remote origin refs/heads/main | cut -f1)"
if [ "$remote_commit" != "$commit" ]; then
  echo "请先将当前提交推送到 origin/main" >&2
  exit 1
fi
if gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
  echo "$tag 已存在，请检查对应的 Release" >&2
  exit 1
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

git push origin "${commit}:refs/tags/${tag}"
gh release create "$tag" "$dmg" --repo "$repo" --verify-tag --latest \
  --title "知了 ${version} · macOS" --notes-file "$notes"
