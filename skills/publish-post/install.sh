#!/usr/bin/env bash
# 把 publish-post skill 安装（复制或链接）到指定 agent 的 skills 目录。
# 用法：bash install.sh [claude|codex|cursor|<目标目录>] [--link]
# 默认复制；--link 建符号链接（仓库更新后不用重装，但要求仓库一直在本机）。
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "$0")" && pwd)"
SKILL_NAME="$(basename "$SKILL_DIR")"

target=""
link=0
for arg in "$@"; do
  case "$arg" in
    --link) link=1 ;;
    *) target="$arg" ;;
  esac
done

home_bins() { echo "没认出的目标：$1"; echo "用法：bash install.sh [claude|codex|cursor|<目标目录>] [--link]"; exit 2; }

case "${target:-}" in
  claude) dest="$HOME/.claude/skills" ;;
  codex)  dest="$HOME/.codex/skills" ;;
  cursor) dest="$PWD/.cursor/skills" ;;
  "")     home_bins "(未指定)" ;;
  *)      dest="$target" ;;
esac

mkdir -p "$dest"
if [ "$link" -eq 1 ]; then
  rm -rf "$dest/$SKILL_NAME"
  ln -s "$SKILL_DIR" "$dest/$SKILL_NAME"
  echo "已链接：$dest/$SKILL_NAME -> $SKILL_DIR"
else
  rm -rf "$dest/$SKILL_NAME"
  cp -R "$SKILL_DIR" "$dest/$SKILL_NAME"
  echo "已复制：$dest/$SKILL_NAME"
fi
echo "注意：各 agent 读 skills 的目录以它们当前文档为准，路径变了就改这里的映射。"
