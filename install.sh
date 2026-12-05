#!/usr/bin/env bash
# DevAtlas · macOS / Linux 一键安装
# 用法：./install.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

echo
echo "  DevAtlas · 安装全局命令 devatlas"
echo "  项目目录：$ROOT"
echo

need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "[devatlas] 没有找到 $1，请先安装 $2" >&2
    exit 1
  fi
}

need node "Node.js 18+（推荐 https://nodejs.org 或 brew install node）"
need npm "npm（通常随 Node.js 一起安装）"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[devatlas] 当前 Node.js 版本 $(node -v)，需要 18 或更高。请先升级：" >&2
  echo "  brew install node   # 或使用官方安装器" >&2
  exit 1
fi

# node-pty 是平台原生插件：从 Windows 拷过来的 node_modules 在 macOS 上不可用，
# 这里用一次真实 require 探测，失败就重新安装依赖。
NEED_INSTALL=0
if [ ! -d node_modules ]; then
  echo "[devatlas] 未找到 node_modules，开始安装依赖…"
  NEED_INSTALL=1
elif ! node -e "require('node-pty')" >/dev/null 2>&1; then
  echo "[devatlas] 检测到 node-pty 无法加载（可能是从 Windows 拷贝过来的 node_modules）。"
  echo "[devatlas] 重新安装平台原生依赖…"
  NEED_INSTALL=1
fi

if [ "$NEED_INSTALL" -eq 1 ]; then
  echo "[devatlas] 执行 npm install…"
  npm install
fi

# 让入口脚本可直接执行。
chmod +x bin/devatlas.js bin/workdoc.js devatlas.sh

# macOS 上 node-pty 的 spawn-helper 常因解压/拷贝丢失可执行位，
# 导致启动终端时报 "spawn-helper: Permission denied"。
if [ "$(uname -s)" = "Darwin" ] && [ -d node_modules/node-pty ]; then
  found_helper=0
  while IFS= read -r helper; do
    found_helper=1
    chmod +x "$helper" 2>/dev/null || true
  done < <(find node_modules/node-pty -name spawn-helper -type f 2>/dev/null)
  if [ "$found_helper" -eq 1 ]; then
    echo "[devatlas] 已修复 node-pty spawn-helper 执行权限。"
  fi
fi

if ! npm link; then
  echo
  echo "[devatlas] npm link 失败。可以改用：" >&2
  echo "  npm install -g \"$ROOT\"" >&2
  exit 1
fi

echo
echo "[devatlas] 安装完成。现在可以在任意目录执行："
echo
echo "  devatlas init              # 在当前目录初始化 .devatlas/"
echo "  devatlas start             # 启动画板"
echo "  devatlas start ~/Projects/my-app"
echo
echo "如果提示找不到 devatlas，请确认 npm 的全局 bin 目录在 PATH 中"
echo "（npm config get prefix，通常是 /opt/homebrew/bin 或 /usr/local/bin），然后重开终端。"
echo "也可以直接运行：$ROOT/devatlas.sh"
echo
