#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$(uname -s)" != "Darwin" ]; then
  echo "desktop helper only builds on macOS"
  exit 0
fi
mkdir -p native/bin
swiftc -O native/desktop-spaces.swift -o native/bin/zhiliao-desktop-spaces
echo "built native/bin/zhiliao-desktop-spaces"
