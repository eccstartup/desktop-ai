#!/usr/bin/env bash
# 兼容旧入口：实际编排在 scripts/package.mjs（Node，Windows 上不依赖 bash）。
set -euo pipefail
cd "$(dirname "$0")/.."
exec node scripts/package.mjs "${1:-dir}"
