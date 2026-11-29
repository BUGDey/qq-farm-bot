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
backend_running() { [ -n "$("${COMPOSE[@]}" ps -q qq-farm-bot)" ]; }
# 会话宿主与后端容器都在线即视为自动网关模式在运行；标记文件只作记录，
# 这样手动 docker compose 起来的环境也能被正确识别。后端起不来时仍按未运行处理，
# 走首次启动流程重建，宿主用 --no-recreate 保留会话。
gateway_live() { host_running && backend_running; }
ensure_host() {
  if [ -z "$(host_id)" ]; then
    docker tag qq-farm-bot:latest qq-farm-session-host:gateway
  fi
  "${COMPOSE[@]}" up -d --no-recreate --wait session-host
}
ensure_napcat() {
  # start.sh 2/3 share the same opt-in configuration; direct gateway commands
  # also honor it without ever recreating the game session host.
  local enabled="${NAPCAT_LOGIN_ENABLED:-}"
  if [ -z "$enabled" ] && [ -f .env ]; then
    enabled="$(grep -E '^NAPCAT_LOGIN_ENABLED=' .env | tail -1 | cut -d= -f2- || true)"
    enabled="${enabled%$'\r'}"
  fi
  [ "$enabled" = "true" ] || return 0
  "${COMPOSE[@]}" --profile napcat build napcat
  "${COMPOSE[@]}" --profile napcat up -d --no-deps napcat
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
  live)
    # 供 start.sh 判断：会话宿主与后端容器都在线（自动网关模式已在运行）时返回 0。
    gateway_live
    ;;
  start)
    "${COMPOSE[@]}" build qq-farm-bot
    ensure_napcat
    ensure_host
    mkdir -p data
    touch data/.docker-gateway-mode
    start_backend
    ;;
  update)
    if ! gateway_live; then
      echo '自动网关模式尚未运行（需要 session-host 与 qq-farm-bot 容器都在线），请先执行 ./start.sh 3。' >&2; exit 1
    fi
    mkdir -p data
    touch data/.docker-gateway-mode
    current_id="$("${COMPOSE[@]}" ps -q qq-farm-bot)"
    if [ -n "$current_id" ]; then
      current_image="$(docker inspect --format '{{.Image}}' "$current_id")"
      docker tag "$current_image" qq-farm-bot:gateway-previous
    fi
    "${COMPOSE[@]}" build qq-farm-bot
    check_candidate
    ensure_napcat
    if ! "${COMPOSE[@]}" up -d --no-deps --wait qq-farm-bot; then
      diagnose_backend
      echo '新后端未通过健康检查，恢复之前镜像；会话宿主保持运行。' >&2
      rollback_backend
      exit 1
    fi
    ;;
  upgrade-host)
    if [ "${2:-}" != '--confirm-reconnect' ]; then
      echo '升级会话宿主会断开现有游戏连接并让账号重新连接。确认后执行 ./start.sh gateway-upgrade-host --confirm-reconnect。' >&2
      exit 2
    fi
    if ! host_running; then
      echo '自动网关模式尚未运行（session-host 容器未在线），请先执行 ./start.sh 3。' >&2; exit 1
    fi
    if ! backend_running; then
      echo '后端容器未运行，无法保存完整回滚镜像；请先执行 ./start.sh 3 恢复后端。' >&2; exit 1
    fi
    # Build before touching the live containers; retain both images for recovery.
    "${COMPOSE[@]}" build qq-farm-bot
    old_host_image="$(docker inspect --format '{{.Image}}' "$(host_id)")"
    docker tag "$old_host_image" qq-farm-session-host:gateway-previous
    current_id="$("${COMPOSE[@]}" ps -q qq-farm-bot)"
    if [ -z "$current_id" ]; then
      echo '后端未运行，无法保存完整回滚镜像，请先恢复后端。' >&2; exit 1
    fi
    docker tag "$(docker inspect --format '{{.Image}}' "$current_id")" qq-farm-bot:gateway-previous
    echo '开始升级会话宿主，账号将重新连接。'
    "${COMPOSE[@]}" stop qq-farm-bot
    docker tag qq-farm-bot:latest qq-farm-session-host:gateway
    if "${COMPOSE[@]}" up -d --no-deps --force-recreate --wait session-host && check_candidate \
      && "${COMPOSE[@]}" up -d --no-deps --force-recreate --wait qq-farm-bot; then
      echo '会话宿主与后端升级完成，请在面板确认账号连接状态。'
    else
      echo '升级失败，恢复原宿主与后端镜像；恢复过程同样需要重新连接。' >&2
      "${COMPOSE[@]}" logs --no-color --tail=80 session-host qq-farm-bot >&2 || true
      "${COMPOSE[@]}" stop qq-farm-bot || true
      docker tag qq-farm-session-host:gateway-previous qq-farm-session-host:gateway
      docker tag qq-farm-bot:gateway-previous qq-farm-bot:latest
      if ! "${COMPOSE[@]}" up -d --no-deps --force-recreate --wait session-host \
        || ! "${COMPOSE[@]}" up -d --no-deps --force-recreate --wait qq-farm-bot; then
        echo '自动恢复失败，请保留日志并检查容器状态。' >&2
      fi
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
  *) echo '用法: docker-gateway.sh [start|live|update|upgrade-host --confirm-reconnect|restart|status|logs|stop|reset-admin]' >&2; exit 2 ;;
esac
