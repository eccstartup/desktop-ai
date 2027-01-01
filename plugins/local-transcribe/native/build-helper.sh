#!/bin/sh
# 重新构建随插件分发的 tinyasr-helper（macOS arm64）。
#
# 用法：在仓库根目录执行
#   sh plugins/local-transcribe/native/build-helper.sh
#
# 脚本会浅克隆固定提交的 tinyasr 到临时目录，用它的公开 Rust API 构建助手，
# 再把二进制复制到 plugins/local-transcribe/bin/tinyasr-helper。
set -eu

TINYASR_REPO="${TINYASR_REPO:-https://github.com/dkaraush/tinyasr.git}"
TINYASR_COMMIT="${TINYASR_COMMIT:-c2e03f26442ab2e4b9e14c3919a85eede2f86d84}"
PLUGIN_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
WORK_DIR="${TINYASR_HELPER_BUILD_DIR:-${TMPDIR:-/tmp}/zhiliao-tinyasr-helper-build}"
SRC_DIR="$WORK_DIR/tinyasr"

mkdir -p "$WORK_DIR" "$PLUGIN_DIR/bin"
if [ ! -d "$SRC_DIR/.git" ]; then
  git init -q "$SRC_DIR"
  git -C "$SRC_DIR" remote add origin "$TINYASR_REPO"
fi
git -C "$SRC_DIR" fetch -q --depth 1 origin "$TINYASR_COMMIT"
git -C "$SRC_DIR" checkout -q FETCH_HEAD

CRATE_DIR="$WORK_DIR/helper"
mkdir -p "$CRATE_DIR/src"
cp "$PLUGIN_DIR/native/helper/src/main.rs" "$CRATE_DIR/src/main.rs"
cat > "$CRATE_DIR/Cargo.toml" <<EOF
[package]
name = "tinyasr-helper"
version = "0.1.0"
edition = "2021"
license = "Apache-2.0"

[dependencies]
tinyasr = { path = "$SRC_DIR" }

[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
strip = true
panic = "abort"
EOF

CARGO_TARGET_DIR="$WORK_DIR/target" cargo build --manifest-path "$CRATE_DIR/Cargo.toml" --release
install -m 755 "$WORK_DIR/target/release/tinyasr-helper" "$PLUGIN_DIR/bin/tinyasr-helper"
echo "built $PLUGIN_DIR/bin/tinyasr-helper"
"$PLUGIN_DIR/bin/tinyasr-helper" version
