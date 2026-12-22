#!/usr/bin/env bash
# 啟動建置好的映像，確認首頁與 /version.json 都能服務。
# PR 驗證與正式發佈共用同一份檢查。
#
# 用法：bash .github/scripts/smoke-image.sh <image>
set -euo pipefail

image="${1:?用法：smoke-image.sh <image>}"
container="nhi-smoke"
index="$(mktemp)"

cleanup() {
  docker logs "$container" 2>/dev/null || true
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -f "$index"
}
trap cleanup EXIT

docker run -d --name "$container" -p 127.0.0.1:3001:3001 -e NODE_ENV=production "$image"

ready=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 5 -o /dev/null http://127.0.0.1:3001/version.json 2>/dev/null; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" -ne 1 ]; then
  echo "::error::/version.json 未在 60 秒內回應"
  exit 1
fi

curl -fsS --max-time 10 -o "$index" http://127.0.0.1:3001/
grep -qi '<!doctype html' "$index"
echo "✔ 容器啟動、首頁與 /version.json 皆正常（$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")）"
