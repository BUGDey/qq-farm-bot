#!/usr/bin/env bash
# NapCat 容器定时重启（宿主机 cron 调用）
#
# 为什么要这个脚本：
#   NapCat 偶尔会卡住，容器 uptime 一直停在首次启动时间，面板却一直显示「维护中」。
#   与其依赖容器内部的入口脚本自重启（部分环境下没有权限/没有生效），
#   不如让宿主机按固定间隔 docker restart 一次，简单可靠。
#
# 行为（用户 2026-11-23 要求）：
#   1. 每 30 分钟触发一次（crontab 里配，不在本脚本里循环）；
#   2. 到点时如果 NapCat 正在扫码 / 有任务在跑，就先等最多 10 分钟，每隔 30 秒看一次；
#   3. 10 分钟后仍在忙，就不再等，直接重启（宁可打断，也不让容器一直卡着）。
#
# 忙闲状态来自 Bot 进程写入的 data/napcat/maintenance/busy.json（每 5 秒刷新一次）：
#   {"at": <毫秒时间戳>, "busy": true|false, "maintenance": true|false}
# 文件缺失或超过 90 秒没更新时按「空闲」处理，避免 Bot 已经挂了还一直等。
#
# 手动用法：
#   bash tools/napcat-cron-restart.sh          # 走完整的忙闲判断
#   bash tools/napcat-cron-restart.sh --force  # 不判断，立即重启
set -uo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

CONTAINER="${NAPCAT_CONTAINER:-qq-farm-napcat}"
STATE_FILE="${NAPCAT_BUSY_FILE:-${APP_DIR}/data/napcat/maintenance/busy.json}"
DOCKER_BIN="${DOCKER_BIN:-}"
# 忙的时候最多等 10 分钟，每 30 秒检查一次
MAX_WAIT_SECONDS="${NAPCAT_RESTART_MAX_WAIT:-600}"
POLL_SECONDS="${NAPCAT_RESTART_POLL:-30}"
# busy.json 超过这个时间没更新就当作 Bot 已经不在跑，不再等
STATE_STALE_MS="${NAPCAT_BUSY_STALE_MS:-90000}"

log() {
  printf '%s [napcat-restart] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

resolve_docker() {
  if [ -n "${DOCKER_BIN}" ]; then
    printf '%s\n' "${DOCKER_BIN}"
    return 0
  fi
  if command -v docker >/dev/null 2>&1; then
    command -v docker
    return 0
  fi
  for candidate in /usr/bin/docker /usr/local/bin/docker /snap/bin/docker; do
    if [ -x "${candidate}" ]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  return 1
}

resolve_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in /usr/bin/node /usr/local/bin/node /usr/local/node/bin/node /opt/node/bin/node; do
    if [ -x "${candidate}" ]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  return 1
}

# 输出 0=忙 1=闲/未知
napcat_busy() {
  [ -f "${STATE_FILE}" ] || return 1
  local parsed="" node_bin
  node_bin="$(resolve_node || true)"
  if [ -n "${node_bin}" ]; then
    parsed="$("${node_bin}" -e '
      const fs = require("fs");
      try {
        const raw = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const at = Number(raw.at) || 0;
        const age = at > 0 ? Math.max(0, Date.now() - at) : 0;
        process.stdout.write(`${age} ${raw.busy === true ? 1 : 0}`);
      } catch (_) {
        process.stdout.write("0 0");
      }
    ' "${STATE_FILE}" 2>/dev/null)" || parsed=""
  fi

  local age busy
  if [ -n "${parsed}" ]; then
    read -r age busy <<< "${parsed}"
  else
    # 没有 node（cron 环境下 PATH 可能很干净）：按文件修改时间粗判，再用 grep 看忙闲
    local mtime now_ms
    mtime="$(stat -c %Y "${STATE_FILE}" 2>/dev/null || echo 0)"
    [ "${mtime:-0}" -gt 0 ] || return 1
    now_ms="$(( $(date +%s) * 1000 ))"
    age="$(( now_ms - mtime * 1000 ))"
    if grep -Eq '"busy":[[:space:]]*true' "${STATE_FILE}" 2>/dev/null; then
      busy=1
    else
      busy=0
    fi
  fi

  [ -n "${age:-}" ] || return 1
  # 状态太旧说明 Bot 没在刷新，不再等它
  if [ "${age}" -gt "${STATE_STALE_MS}" ]; then
    log "忙闲状态已过期（${age}ms 未更新），按空闲处理"
    return 1
  fi
  [ "${busy}" = "1" ] && return 0
  return 1
}

restart_container() {
  local docker
  if ! docker="$(resolve_docker)"; then
    log "找不到 docker 命令，无法重启 ${CONTAINER}"
    return 1
  fi
  if ! "${docker}" inspect -f '{{.Name}}' "${CONTAINER}" >/dev/null 2>&1; then
    log "容器 ${CONTAINER} 不存在或无权访问，跳过本次重启"
    return 1
  fi
  local started_at
  started_at="$("${docker}" inspect -f '{{.State.StartedAt}}' "${CONTAINER}" 2>/dev/null || echo '未知')"
  log "重启容器 ${CONTAINER}（重启前 StartedAt=${started_at}）"
  if "${docker}" restart "${CONTAINER}" >/dev/null 2>&1; then
    log "重启完成，新的 StartedAt=$("${docker}" inspect -f '{{.State.StartedAt}}' "${CONTAINER}" 2>/dev/null || echo '未知')"
    return 0
  fi
  log "重启失败（docker restart ${CONTAINER} 返回非 0）"
  return 1
}

main() {
  if [ "${1:-}" = "--force" ]; then
    log "收到 --force，跳过忙闲判断"
    restart_container
    exit $?
  fi

  if ! napcat_busy; then
    restart_container
    exit $?
  fi

  log "NapCat 正在扫码或执行任务，先等待（最多 $((MAX_WAIT_SECONDS / 60)) 分钟）"
  local waited=0
  while [ "${waited}" -lt "${MAX_WAIT_SECONDS}" ]; do
    sleep "${POLL_SECONDS}"
    waited=$((waited + POLL_SECONDS))
    if ! napcat_busy; then
      log "任务已结束（等待 ${waited}s），开始重启"
      restart_container
      exit $?
    fi
    log "仍在忙，已等待 ${waited}s / ${MAX_WAIT_SECONDS}s"
  done
  log "等待超时（${MAX_WAIT_SECONDS}s），强制重启"
  restart_container
  exit $?
}

main "$@"