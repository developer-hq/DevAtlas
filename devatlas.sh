#!/usr/bin/env bash
# DevAtlas · 从任意目录直接运行（无需 npm link）
set -euo pipefail
node "$(cd "$(dirname "$0")" && pwd)/bin/devatlas.js" "$@"
