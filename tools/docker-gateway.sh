#!/usr/bin/env bash
# Docker 独立会话模式；更新只替换面板，不重建持有游戏连接的宿主。
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  echo '需要安装 Docker Compose。' >&2; exit 1
fi
docker info >/dev/null
COMPOSE+=(-f docker-compose.yml -f docker-compose.gateway.yml)
host_id() { "${COMPOSE[@]}" ps -aq session-host; }
host_running() { [ -n "$("${COMPOSE[@]}" ps -q session-host)" ]; }
ensure_host() {
  if [ -z "$(host_id)" ]; then
    docker tag qq-farm-bot:latest qq-farm-session-host:gateway
  fi
  "${COMPOSE[@]}" up -d --no-recreate --wait session-host
}
check_candidate() {
  "${COMPOSE[@]}" run --rm --no-deps --entrypoint node qq-farm-bot src/session/check-host.js
}
start_backend() {
  check_candidate
  if ! "${COMPOSE[@]}" up -d --no-deps --wait qq-farm-bot; then
    diagnose_backend
    return 1
  fi
}
diagnose_backend() {
  echo '后端启动失败，以下为容器状态与最近日志（会话宿主保持运行）：' >&2
  "${COMPOSE[@]}" ps -a qq-farm-bot >&2 || true
  "${COMPOSE[@]}" logs --no-color --tail=80 qq-farm-bot >&2 || true
  local failed_id
  failed_id="$("${COMPOSE[@]}" ps -aq qq-farm-bot)"
  if [ -n "$failed_id" ]; then
    docker inspect --format '{{json .State.Health}}' "$failed_id" >&2 || true
  fi
}
rollback_backend() {
  if docker image inspect qq-farm-bot:gateway-previous >/dev/null 2>&1; then
    docker tag qq-farm-bot:gateway-previous qq-farm-bot:latest
    "${COMPOSE[@]}" up -d --no-deps --wait qq-farm-bot || true
  fi
}
case "${1:-start}" in
  start)
    "${COMPOSE[@]}" build qq-farm-bot
    ensure_host
    mkdir -p data
    touch data/.docker-gateway-mode
    start_backend
    ;;
  update)
    if [ ! -f data/.docker-gateway-mode ] || ! host_running; then
      echo '自动网关模式尚未运行，请先执行 ./start.sh 3。' >&2; exit 1
    fi
    current_id="$("${COMPOSE[@]}" ps -q qq-farm-bot)"
    if [ -n "$current_id" ]; then
      current_image="$(docker inspect --format '{{.Image}}' "$current_id")"
      docker tag "$current_image" qq-farm-bot:gateway-previous
    fi
    "${COMPOSE[@]}" build qq-farm-bot
    check_candidate
    if ! "${COMPOSE[@]}" up -d --no-deps --wait qq-farm-bot; then
      diagnose_backend
      echo '新后端未通过健康检查，恢复之前镜像；会话宿主保持运行。' >&2
      rollback_backend
      exit 1
    fi
    ;;
  restart)
    if ! host_running; then echo '会话宿主未运行，请执行 ./start.sh 3。' >&2; exit 1; fi
    "${COMPOSE[@]}" exec -T qq-farm-bot node src/session/check-host.js
    "${COMPOSE[@]}" restart qq-farm-bot
    ;;
  status) "${COMPOSE[@]}" ps ;;
  logs) "${COMPOSE[@]}" logs -f --tail=200 ;;
  stop) "${COMPOSE[@]}" stop qq-farm-bot session-host ;;
  reset-admin)
    shift
    "${COMPOSE[@]}" stop qq-farm-bot
    "${COMPOSE[@]}" run --rm --no-deps --entrypoint node qq-farm-bot scripts/reset-admin-password.js "$@"
    ;;
  *) echo '用法: docker-gateway.sh [start|update|restart|status|logs|stop|reset-admin]' >&2; exit 2 ;;
esac
