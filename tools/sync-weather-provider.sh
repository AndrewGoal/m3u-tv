#!/usr/bin/env bash
#
# 把上游的气象 Provider 同步到本仓库。
#
# 页面打包进 APK 后不再从 GitHub Pages 拉 weather-provider.js，上游改了要手动
# 跑一次，然后重新构建 / 安装 APK。
#
#   ./tools/sync-weather-provider.sh
#
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
URL="${WEATHER_PROVIDER_URL:-https://raw.githubusercontent.com/AndrewGoal/cctv_weather_forecasting_m3u/main/weather-provider.js}"
TARGET="$ROOT/player/weather-provider.js"

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

echo "==> 下载 $URL"
curl -fsSL "$URL" -o "$tmp"
mv "$tmp" "$TARGET"
echo "==> 已更新 $TARGET"
