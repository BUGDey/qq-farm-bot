#!/usr/bin/env bash
#
# QQ 农场智能助手 —— Linux 一键部署 / 启动脚本
#
# 用法：
#   ./start.sh              # 交互菜单（默认版 / QQ 登录版）
#   ./start.sh 1            # 默认版：仅农场服务
#   ./start.sh 2            # QQ 登录版：额外启动 NapCat，支持面板内 QQ 扫码登录
#   ./start.sh 3            # Docker 自动网关模式（更新保留游戏连接）
#   ./start.sh 4            # 找回管理员密码
#   ./start.sh dev          # 本地开发模式（pnpm dev，前台运行）
#
#   ./start.sh stop         # 停止服务
#   ./start.sh restart      # 重启服务
#   ./start.sh logs         # 查看日志
#   ./start.sh status       # 查看状态
#   ./start.sh reset-admin   # 强制重置管理员密码：随机生成新密码并打印（无 admin 则新建）
#
# 说明：默认版即原先 deploy.sh 直接执行的效果（有 Docker 走 Compose，否则 Node 直跑）。
#      QQ 登录版依赖 NapCat 容器，必须使用 Docker。
#
set -Eeuo pipefail

APP_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

# 默认权限 777：无论经 zip 解压、git clone 还是 scp 得到本文件，首次执行即自动修正，
# 之后可直接 ./start.sh 运行（chmod 失败不影响脚本继续执行）
chmod 777 "${APP_DIR}/start.sh" 2>/dev/null || true

PORT="${ADMIN_PORT:-3007}"
NAPCAT_PORT="${NAPCAT_WEBUI_PORT:-6099}"
# NapCat 设备名（QQ 登录记录里显示的名字），固定为 qq-farm-bot，可在 .env 中覆盖
DEFAULT_NAPCAT_DEVICE_NAME="${NAPCAT_DEVICE_NAME:-qq-farm-bot}"

C_CYAN='\033[36m'; C_GREEN='\033[32m'; C_YELLOW='\033[33m'; C_RED='\033[31m'; C_BOLD='\033[1m'; C_OFF='\033[0m'
log()  { printf "${C_CYAN}[INFO]${C_OFF} %s\n" "$*"; }
ok()   { printf "${C_GREEN}[ OK ]${C_OFF} %s\n" "$*"; }
warn() { printf "${C_YELLOW}[WARN]${C_OFF} %s\n" "$*"; }
err()  { printf "${C_RED}[ERR ]${C_OFF} %s\n" "$*" >&2; }

has_cmd() { command -v "$1" >/dev/null 2>&1; }

# 打印提示语。注意：必须单独调用，不能放在 $(...) 里，否则提示语会被当作返回值捕获
prompt() {
  printf '%s' "$1"
}

# 读取用户输入，回车用默认值；非交互（管道/定时任务）直接返回默认值，避免卡住
# 返回值只含输入内容本身，提示语请用 prompt 单独打印
ask() {
  local default="$1" ans=""
  if [ -t 0 ]; then
    read -r ans || ans=""
  fi
  ans="${ans//[[:space:]]/}"    # 容忍粘贴带来的空格 / CR
  printf '%s' "${ans:-$default}"
}

DOCKER_COMPOSE=()

# ==================== 环境检测 ====================

detect_docker() {
  if ! has_cmd docker; then
    return 1
  fi
  if docker compose version >/dev/null 2>&1; then
    DOCKER_COMPOSE=(docker compose)
  elif has_cmd docker-compose; then
    DOCKER_COMPOSE=(docker-compose)
  else
    err "检测到 docker 但没有 compose 插件，请先安装 docker compose plugin"
    return 1
  fi
  if ! docker info >/dev/null 2>&1; then
    err "Docker 守护进程不可用（权限不足？请把当前用户加入 docker 组，或用 sudo 执行）"
    return 1
  fi
  return 0
}

random_password() {
  local pwd=""
  if has_cmd openssl; then
    # head -c 截断会让上游命令收到 SIGPIPE，在 set -o pipefail 下整条管道非零，
    # set -e 会直接退出脚本 —— 必须 || true 兜底
    pwd="$(openssl rand -base64 18 | tr -d '/+=' | head -c 16 || true)"
  fi
  if [ -z "$pwd" ]; then
    pwd="$(head -c 128 /dev/urandom | tr -dc 'A-Za-z0-9' | head -c 16 || true)"
  fi
  printf '%s\n' "$pwd"
}

port_in_use() {
  if has_cmd lsof; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  elif has_cmd ss; then
    ss -ltn 2>/dev/null | grep -q ":$1 "
  else
    return 1
  fi
}

# ==================== .env 处理 ====================

set_env_var() {
  local key="$1" val="$2"
  touch .env
  if grep -qE "^${key}=" .env; then
    sed -i "s|^${key}=.*|${key}=${val}|" .env
  elif grep -qE "^#[[:space:]]*${key}=" .env; then
    sed -i "s|^#[[:space:]]*${key}=.*|${key}=${val}|" .env
  else
    printf '\n%s=%s\n' "$key" "$val" >> .env
  fi
}

# 老版本生成的 .env 里没有「npm 镜像源」这段可选项提示，补一段注释方便按需打开
ensure_env_hints() {
  [ -f .env ] || return 0
  grep -q '^# NPM_REGISTRY=' .env 2>/dev/null && return 0
  cat >> .env <<'EOF'

# ---- Docker 构建依赖用的 npm 镜像源（仅 Docker 方式启动时用到）----
# 构建时如果提示所有镜像源都装不上 pnpm，取消注释并改成你那边能访问的源即可
# NPM_REGISTRY=https://registry.npmmirror.com
# NPM_REGISTRY_FALLBACK=https://registry.npmjs.org
EOF
}

prepare_env() {
  FRESH_ENV=0
  if [ -f .env ]; then
    log "已存在 .env，保留现有配置"
    ensure_env_hints
    return
  fi
  FRESH_ENV=1
  ADMIN_INIT_PWD="$(random_password)"
  cat > .env <<EOF
# 由 start.sh 自动生成于 $(date '+%F %T')
# 修改后需重启服务生效：./start.sh restart

# ---- 多用户账号与卡密体系 ----
FARM_USER_SYSTEM_ENABLED=true
FARM_ADMIN_USERNAME=admin
FARM_ADMIN_PASSWORD=${ADMIN_INIT_PWD}
FARM_ALLOW_REGISTER=true
FARM_ALLOW_PUBLIC_RENEW=true
FARM_ALLOW_PUBLIC_RESET_PASSWORD=true
FARM_DEFAULT_ACCOUNT_LIMIT=1
# 内置管理员默认拥有超级管理员权限；关闭后必须另行配置超管
FARM_BOOTSTRAP_ADMIN_AS_SUPER=true
# 超级管理员（可选，取消注释并填写后启用，权限高于普通管理员）
# FARM_SUPER_ADMIN_USERNAME=superadmin
# FARM_SUPER_ADMIN_PASSWORD=ChangeMe@2026

# ---- Docker 构建依赖用的 npm 镜像源（仅 Docker 方式启动时用到）----
# 构建时如果提示所有镜像源都装不上 pnpm，取消注释并改成你那边能访问的源即可
# NPM_REGISTRY=https://registry.npmmirror.com
# NPM_REGISTRY_FALLBACK=https://registry.npmjs.org

# ---- NapCat（QQ 扫码登录）----
# 默认关闭。执行 ./start.sh 2 会自动改为 true 并启用 napcat 容器
NAPCAT_LOGIN_ENABLED=false
NAPCAT_IMAGE=docker.m.daocloud.io/mlikiowa/napcat-docker:v4.18.42
# QQ 登录记录里显示的设备名（只用字母/数字/连字符；修改后需重建 NapCat 容器才生效）
NAPCAT_DEVICE_NAME=${DEFAULT_NAPCAT_DEVICE_NAME}

# ---- Docker 构建依赖用的 npm 镜像源（仅 Docker 方式启动时用到）----
# 构建时如果提示所有镜像源都装不上 pnpm，取消注释并改成你那边能访问的源即可
# NPM_REGISTRY=https://registry.npmmirror.com
# NPM_REGISTRY_FALLBACK=https://registry.npmjs.org
EOF
  ok "已生成 .env"
}

# 部署结束后打印登录凭据提示。
# 关键：.env 里的 FARM_ADMIN_PASSWORD 只在 users.json 尚无 admin 时生效；
# 迁移/复用旧数据时旧密码仍然有效，必须提醒，否则会出现「用新密码登录不上」。
print_admin_credentials() {
  local users_file="$1"
  local admin_name
  admin_name="$(grep -E '^FARM_ADMIN_USERNAME=' .env 2>/dev/null | head -1 | cut -d= -f2-)"
  admin_name="${admin_name:-admin}"

  if [ -f "$users_file" ] && grep -qE "\"username\"[[:space:]]*:[[:space:]]*\"${admin_name}\"" "$users_file" 2>/dev/null; then
    warn "检测到已存在的 ${admin_name} 账号（${users_file}）"
    warn "本次生成的初始密码【不会】生效，请使用旧密码登录（.env 密码只在首次创建时生效）"
    warn "忘记旧密码时，重置后重启："
    if [ "${DEPLOY_MODE:-}" = "docker" ]; then
      warn "  docker compose stop qq-farm-bot"
      warn "  docker compose run --rm --entrypoint node qq-farm-bot scripts/reset-admin-password.js '新密码'"
      warn "  docker compose start"
    else
      warn "  cd core && FARM_DATA_DIR=${APP_DIR}/core/data node scripts/reset-admin-password.js '新密码'"
      warn "  然后: systemctl restart qq-farm-bot（或 ./start.sh stop && ./start.sh 1）"
    fi
    return
  fi

  if [ "$FRESH_ENV" = "1" ]; then
    printf "${C_GREEN}================ 初始管理员账号 ================${C_OFF}\n"
    printf "  用户名: ${C_GREEN}%s${C_OFF}\n" "$admin_name"
    printf "  密  码: ${C_GREEN}%s${C_OFF}\n" "$ADMIN_INIT_PWD"
    printf "${C_GREEN}================================================${C_OFF}\n"
    printf "${C_YELLOW}请登录后立即在管理后台修改密码！${C_OFF}\n"
  else
    log "登录凭据使用现有 .env 的 FARM_ADMIN_PASSWORD（若面板里改过密码则以改后为准）"
  fi
}

# ==================== NapCat（QQ 扫码登录）配置 ====================

# NapCat 官方镜像坐标（仓库名固定，tag 见下面的候选表）
NAPCAT_REPO="mlikiowa/napcat-docker"

# Docker 镜像加速前缀，按「实测能拉到」的顺序排。
# 空串 = 直连 Docker Hub。
# 2026-11-16 起 Docker Hub 上的 mlikiowa/napcat-docker 已被作者下架（仓库返回 404），
# 直连和多数加速站都会失败；DaoCloud 因为还有缓存，目前仍能拉到 v4.18.42 / v4.18.41 /
# v4.18.32 / latest，所以把它排在第一位。
NAPCAT_MIRROR_PREFIXES=(
  "docker.m.daocloud.io"
  "docker.1ms.run"
  "docker.xuanyuan.me"
  "docker.mybacc.com"
  "dytt.online"
  "lispy.org"
  "swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io"
  ""
)

# 候选 tag，新→旧。镜像源只缓存了部分版本，逐个退。
NAPCAT_TAGS_X86=("v4.18.42" "v4.18.41" "v4.18.32" "latest")
NAPCAT_TAGS_ARM=("v4.18.42" "v4.18.41" "latest")

# 实际拉取验证完整镜像；本地已有镜像时保留用户的离线导入结果。
napcat_ref_ok() {
  [ -n "$1" ] || return 1
  if docker image inspect "$1" >/dev/null 2>&1; then
    printf '  使用本地镜像: %s\n' "$1" >&2
    return 0
  fi
  printf '  拉取镜像: %s（单次最多 %s 秒，Ctrl+C 可跳过当前来源）\n' "$1" "$NAPCAT_PULL_TIMEOUT" >&2
  # --foreground 让 Ctrl+C 传递给 docker pull；中断后返回非零，由上层继续下一个来源。
  timeout --foreground --preserve-status --kill-after=10 "$NAPCAT_PULL_TIMEOUT" docker pull "$1" >&2
}

# 先探测所有镜像主机，按 ICMP 延迟排序；不响应 ping 的地址排到最后。
napcat_host_from_prefix() {
  local prefix="$1"
  [ -n "$prefix" ] || { printf 'registry-1.docker.io'; return; }
  printf '%s' "$prefix" | cut -d/ -f1
}

rank_napcat_mirrors() {
  local prefix host latency
  local -a ranked=()
  for prefix in "${NAPCAT_MIRROR_PREFIXES[@]}"; do
    host="$(napcat_host_from_prefix "$prefix")"
    latency="$(ping -c 1 -W 2 "$host" 2>/dev/null | awk -F'time=' '/time=/{print $2; exit}' | awk '{print $1}')"
    if [[ "$latency" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
      ranked+=("$latency|$prefix")
      printf '  镜像测速: %s = %sms\n' "$host" "$latency" >&2
    else
      ranked+=("999999|$prefix")
      printf '  镜像测速: %s = 不可达（排最后）\n' "$host" >&2
    fi
  done
  printf '%s\n' "${ranked[@]}" | sort -n -t'|' -k1,1 | cut -d'|' -f2-
}
# 每次最多试各镜像源的首选版本，再逐个回退旧 tag；进度不写入返回值。
resolve_napcat_image() {
  local current host tag ref prefix
  local -a tags ranked_prefixes
  local -A tried=()
  command -v timeout >/dev/null 2>&1 || { printf '缺少 timeout，请先安装 coreutils。\n' >&2; return 1; }
  local NAPCAT_PULL_TIMEOUT="${NAPCAT_PULL_TIMEOUT_SECONDS:-1800}"
  [[ "$NAPCAT_PULL_TIMEOUT" =~ ^[1-9][0-9]*$ ]] || NAPCAT_PULL_TIMEOUT=1800
  current="$(grep -E '^NAPCAT_IMAGE=' .env 2>/dev/null | head -1 | cut -d= -f2- || true)"
  current="${current%$'\r'}"
  current="${current%\"}"; current="${current#\"}"
  current="${current%\'}"; current="${current#\'}"
  if [ -n "$current" ]; then
    tried["$current"]=1
    if napcat_ref_ok "$current"; then printf '%s\n' "$current"; return 0; fi
  fi
  case "$(uname -m)" in
    aarch64|arm64) tags=("${NAPCAT_TAGS_ARM[@]}") ;;
    *) tags=("${NAPCAT_TAGS_X86[@]}") ;;
  esac
  mapfile -t ranked_prefixes < <(rank_napcat_mirrors)
  for tag in "${tags[@]}"; do
    for prefix in "${ranked_prefixes[@]}"; do
      if [ -z "$prefix" ]; then ref="${NAPCAT_REPO}:$tag"; else ref="$prefix/${NAPCAT_REPO}:$tag"; fi
      [ -z "${tried[$ref]:-}" ] || continue
      tried["$ref"]=1
      if napcat_ref_ok "$ref"; then printf '%s\n' "$ref"; return 0; fi
      printf '  拉取失败，尝试下一个来源。\n' >&2
    done
  done
  return 1
}

print_napcat_image_missing_hint() {
  warn "所有候选 NapCat 镜像均拉取失败，已停止 QQ 登录版部署。"
  warn "请检查网络、镜像源缓存和 CPU 架构；可在 .env 设置 NAPCAT_IMAGE 为已验证的镜像坐标。"
  warn "如有可信镜像备份，可 docker load 导入后设置对应 tag；BuildKit 构建仍可能访问 registry。"
  warn "也可先执行 ./start.sh 1 运行默认版。"
}

enable_napcat() {
  log "配置 NapCat（QQ 扫码登录）..."

  # 设备名固定为 "qq-farm-bot"（QQ 登录记录里显示的那个名字）。
  # 只有当用户手动在 .env 里改过（既不是项目名也不是旧版自动取的主机名）时才保留用户的值。
  local device_name="${DEFAULT_NAPCAT_DEVICE_NAME}"
  local current host_name
  current="$(grep -E '^NAPCAT_DEVICE_NAME=' .env 2>/dev/null | head -1 | cut -d= -f2-)"
  host_name="$( { hostname -s 2>/dev/null || hostname 2>/dev/null || true; } 2>/dev/null )"
  if [ -n "$current" ] && [ "$current" != "${DEFAULT_NAPCAT_DEVICE_NAME}" ] && [ -n "$host_name" ] && [ "$current" != "$host_name" ]; then
    device_name="$current"
    log "保留你在 .env 中自定义的设备名: ${device_name}"
  fi
  local napcat_image
  if napcat_image="$(resolve_napcat_image)"; then
    log "NapCat 镜像: ${napcat_image}"
  else
    print_napcat_image_missing_hint
    return 1
  fi

  set_env_var "NAPCAT_LOGIN_ENABLED" "true"
  set_env_var "NAPCAT_DEVICE_NAME" "${device_name}"
  set_env_var "NAPCAT_IMAGE" "${napcat_image}"
  set_env_var "NAPCAT_UID" "1000"
  set_env_var "NAPCAT_GID" "1000"

  # 让 compose 默认带上 napcat profile，后续 stop/logs/status 也能看到该服务
  set_env_var "COMPOSE_PROFILES" "napcat"

  ok "NapCat 已启用（设备名: ${device_name}，镜像: ${napcat_image}）"
}

# 切回默认版时把 NapCat 关掉，避免 profile 残留在 .env 里
disable_napcat() {
  [ -f .env ] || return 0
  if grep -qE '^COMPOSE_PROFILES=.*napcat' .env; then
    log "默认版不启动 NapCat，正在关闭（需要 QQ 扫码登录时执行 ./start.sh 2）"
    sed -i '/^COMPOSE_PROFILES=/d' .env
    set_env_var "NAPCAT_LOGIN_ENABLED" "false"
  fi
}

prepare_napcat_dirs() {
  mkdir -p "${APP_DIR}/data/napcat/config" "${APP_DIR}/data/napcat/QQ" "${APP_DIR}/data/napcat/auth" "${APP_DIR}/data/napcat/maintenance"
  mkdir -p "${APP_DIR}/data/logs"
  # NapCat 容器以 NAPCAT_UID/NAPCAT_GID 运行，root 建出来的目录它写不进去
  if [ "$(id -u)" -eq 0 ]; then
    chown -R "${NAPCAT_UID_SEL:-1000}:${NAPCAT_GID_SEL:-1000}" "${APP_DIR}/data/napcat" 2>/dev/null || true
  fi
  ok "NapCat 数据目录已就绪: ${APP_DIR}/data/napcat"
}

# ---- NapCat 定时重启（宿主机 cron）----
# NapCat 偶尔会卡住：容器 uptime 一直停在首次启动时间，面板却一直显示「维护中」。
# 容器内部没有 docker 权限、自重启不可靠，所以改成宿主机每 30 分钟执行一次
# tools/napcat-cron-restart.sh：没有扫码/任务就立刻 docker restart，
# 有任务就先等最多 10 分钟，还在忙则强制重启。
NAPCAT_RESTART_MARKER="# qq-farm-bot-napcat-restart: 每 30 分钟重启 qq-farm-napcat（忙时最多等 10 分钟）"

install_napcat_restart_cron() {
  local script="${APP_DIR}/tools/napcat-cron-restart.sh"
  if [ ! -f "$script" ]; then
    warn "未找到 ${script}，跳过 NapCat 定时重启配置"
    return 1
  fi
  chmod +x "$script" 2>/dev/null || true

  if ! command -v crontab >/dev/null 2>&1; then
    warn "未检测到 crontab，无法自动配置 NapCat 定时重启"
    warn "请手动执行（root）：crontab -e 后添加"
    warn "  */30 * * * * bash ${script} >> /var/log/qq-farm-napcat-restart.log 2>&1"
    return 1
  fi

  # 日志优先写 /var/log；非 root 不可写时回落到项目 data/logs
  local log_file="/var/log/qq-farm-napcat-restart.log"
  if ! { touch "$log_file" 2>/dev/null && [ -w "$log_file" ]; }; then
    log_file="${APP_DIR}/data/logs/napcat-cron-restart.log"
    mkdir -p "$(dirname "$log_file")"
  fi

  local entry="*/30 * * * * bash ${script} >> ${log_file} 2>&1"
  local current cleaned
  current="$(crontab -l 2>/dev/null || true)"
  cleaned="$(printf '%s\n' "$current" \
    | grep -v -F 'qq-farm-bot-napcat-restart' \
    | grep -v -F 'napcat-cron-restart.sh' \
    | grep -v -F 'docker restart qq-farm-napcat' \
    | grep -v -F '*/30 * * * * /usr/bin/docker restart' \
    | sed '/^[[:space:]]*$/d')" || true

  if ! { printf '%s\n' "$cleaned" "$NAPCAT_RESTART_MARKER" "$entry" | crontab -; } 2>/dev/null; then
    warn "写入 crontab 失败（可能没有权限，试试用 root 执行 ./start.sh 2）"
    return 1
  fi
  ok "已配置 NapCat 定时重启：每 30 分钟检查一次（日志: ${log_file}）"
  log "立即测试一次可执行：bash ${script} --force"
}

remove_napcat_restart_cron() {
  command -v crontab >/dev/null 2>&1 || return 0
  local current cleaned
  current="$(crontab -l 2>/dev/null || true)"
  [ -n "$current" ] || return 0
  cleaned="$(printf '%s\n' "$current" \
    | grep -v -F 'qq-farm-bot-napcat-restart' \
    | grep -v -F 'napcat-cron-restart.sh' \
    | grep -v -F 'docker restart qq-farm-napcat' \
    | grep -v -F '*/30 * * * * /usr/bin/docker restart' \
    | sed '/^[[:space:]]*$/d')" || true
  if [ "$cleaned" = "$current" ]; then
    return 0
  fi
  if [ -n "$cleaned" ]; then
    printf '%s\n' "$cleaned" | crontab - 2>/dev/null || true
  else
    crontab -r 2>/dev/null || true
  fi
  log "已移除 NapCat 定时重启任务"
}

wait_napcat_ready() {
  local token_file="${APP_DIR}/data/napcat/auth/token"
  log "等待 NapCat 启动（首次需拉取镜像，通常 1-3 分钟）..."
  local i
  for i in $(seq 1 60); do
    if [ -s "$token_file" ]; then
      ok "NapCat 已就绪"
      return 0
    fi
    if [ $((i % 6)) -eq 0 ]; then
      log "  仍在等待...（已等待 $((i * 5)) 秒）"
    fi
    sleep 5
  done
  warn "NapCat 超过 5 分钟仍未就绪，请检查容器状态与日志："
  warn "  ./start.sh status"
  warn "  ${DOCKER_COMPOSE[*]} logs napcat --tail=100"
  warn "常见原因：镜像拉取失败、镜像源缓存不完整、"
  warn "          加速源没有缓存该版本、架构不匹配（ARM 别选 amd64 专属 tag）"
  warn "  .env 里换成仍可用的坐标后重试，例如："
  warn "  NAPCAT_IMAGE=docker.m.daocloud.io/${NAPCAT_REPO}:v4.18.42"
  return 0
}

# Node 模式的历史数据在 core/data，Docker 模式挂载 ./data，切换时提醒迁移
maybe_migrate_data() {
  if [ -d "${APP_DIR}/core/data" ] && [ ! -d "${APP_DIR}/data" ]; then
    warn "检测到 Node 模式的数据目录 core/data，而 Docker 模式使用 ./data"
    prompt "是否迁移到 ./data 供 Docker 使用？(y/N) "
    local ans
    ans="$(ask "N")"
    if [[ "$ans" =~ ^[Yy]$ ]]; then
      mv "${APP_DIR}/core/data" "${APP_DIR}/data"
      ok "已迁移 core/data -> data"
    else
      warn "未迁移：Docker 将使用空的 ./data（用户/卡密数据会是空的）"
    fi
  fi
}

# ==================== Docker 模式 ====================

deploy_docker() {
  local with_napcat="${1:-false}"
  DEPLOY_MODE=docker
  detect_docker || { err "未检测到可用的 Docker，请改用: $0 1"; exit 1; }
  prepare_env
  if [ -f "${APP_DIR}/data/.docker-gateway-mode" ]; then
    run_gateway_command stop
    rm -f "${APP_DIR}/data/.docker-gateway-mode"
  fi

  if [ "$with_napcat" = "true" ]; then
    enable_napcat || return 1
    maybe_migrate_data
    prepare_napcat_dirs
    install_napcat_restart_cron || true
    if port_in_use "$NAPCAT_PORT"; then
      warn "端口 ${NAPCAT_PORT} 已被占用，NapCat WebUI 可能无法启动"
    fi
  else
    disable_napcat
    remove_napcat_restart_cron
    mkdir -p "${APP_DIR}/data/logs"
  fi

  if [ -f "${APP_DIR}/web/dist/index.html" ]; then
    log "构建并启动容器：复用包内已构建的前端产物，不会重新构建前端（首次仍需装依赖，约 1-3 分钟）..."
  else
    log "构建并启动容器：未找到前端产物，会现场构建前端（首次约需 3-10 分钟）..."
  fi
  "${DOCKER_COMPOSE[@]}" up -d --build

  if [ "$with_napcat" = "true" ]; then
    wait_napcat_ready
  fi

  print_admin_credentials "${APP_DIR}/data/users.json"
  print_summary "$with_napcat"
}

# ==================== Node 模式 ====================

check_node() {
  if ! has_cmd node; then
    err "未检测到 Node.js，请先安装 Node.js 20+ (https://nodejs.org)"
    exit 1
  fi
  local ver
  ver="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [ "$ver" -lt 20 ]; then
    err "Node.js 版本过低（当前 $(node -v)），需要 20 及以上"
    exit 1
  fi
  ok "Node.js $(node -v)"
}

install_pnpm() {
  if has_cmd pnpm; then PNPM=(pnpm); return; fi
  if has_cmd corepack; then
    log "启用 corepack pnpm..."
    corepack enable >/dev/null 2>&1 || true
    if has_cmd pnpm; then PNPM=(pnpm); return; fi
  fi
  log "安装 pnpm..."
  npm install -g pnpm@10 >/dev/null 2>&1
  PNPM=(pnpm)
}

PNPM=()

# ==================== 会话保活（session-host）运维入口 ====================
# 参考上游方案：把游戏会话放在独立的 session-host 进程里，后端 / 前端更新时只热替换
# 对应进程，挂机连接不断。service-control.mjs 负责 start/status/update/stop/rollback。
# 直接透传参数给 node tools/service-control.mjs，退出码原样返回。
run_service_control() {
  check_node
  local entry="${APP_DIR}/tools/service-control.mjs"
  if [ ! -f "$entry" ]; then
    err "缺少 ${entry}，请确认项目文件完整"
    return 1
  fi
  exec node "$entry" "$@"
}

install_systemd_service() {
  local unit=/etc/systemd/system/qq-farm-bot.service
  local maintenance_env=''
  if ! has_cmd systemctl || [ ! -d /etc/systemd/system ]; then
    return 1
  fi
  if [ "$(id -u)" -ne 0 ]; then
    warn "非 root 用户，跳过 systemd 服务安装（将使用 nohup 后台启动）"
    return 1
  fi
  log "安装 systemd 服务..."
  mkdir -p "${APP_DIR}/core/data/logs" "${APP_DIR}/data/napcat/maintenance"
  # 面板要往这里写 busy.json，供宿主机 cron 判断「现在能不能重启 NapCat」
  local maintenance_env="Environment=\"NAPCAT_MAINTENANCE_DIR=${APP_DIR}/data/napcat/maintenance\""
  cat > "$unit" <<EOF
[Unit]
Description=QQ Farm Bot (Admin Panel)
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=${APP_DIR}/core
Environment=NODE_ENV=production
Environment=ADMIN_PORT=${PORT}
Environment=FARM_DATA_DIR=${APP_DIR}/core/data
${maintenance_env}
Environment=TZ=Asia/Shanghai
EnvironmentFile=-${APP_DIR}/.env
ExecStart=$(command -v node) ${APP_DIR}/core/client.js
Restart=always
RestartSec=5
StandardOutput=append:${APP_DIR}/core/data/logs/bot.log
StandardError=append:${APP_DIR}/core/data/logs/bot.log

[Install]
WantedBy=multi-user.target
EOF
  mkdir -p "${APP_DIR}/core/data/logs"
  systemctl daemon-reload
  systemctl enable qq-farm-bot >/dev/null 2>&1
  systemctl restart qq-farm-bot
  ok "systemd 服务已安装并启动"
  log "查看日志: journalctl -u qq-farm-bot -f"
  log "重启服务: systemctl restart qq-farm-bot"
  return 0
}

start_by_nohup() {
  mkdir -p "${APP_DIR}/core/data/logs"
  if port_in_use "$PORT"; then
    ok "服务已在运行，端口 ${PORT}"
    return
  fi
  log "后台启动服务..."
  cd "${APP_DIR}/core"
  # 载入 .env（set -a 使所有赋值自动 export）
  set -a
  # shellcheck disable=SC1091
  [ -f "${APP_DIR}/.env" ] && . "${APP_DIR}/.env"
  set +a
  export ADMIN_PORT="${PORT}"
  export FARM_DATA_DIR="${APP_DIR}/core/data"
  export TZ=Asia/Shanghai NODE_ENV=production
  # 面板往这里写 busy.json，供宿主机 cron 判断「现在能不能重启 NapCat」
  export NAPCAT_MAINTENANCE_DIR="${APP_DIR}/data/napcat/maintenance"
  mkdir -p "${NAPCAT_MAINTENANCE_DIR}"
  nohup node client.js >> "${APP_DIR}/core/data/logs/bot.log" 2>&1 &
  sleep 3
  cd "$APP_DIR"
  ok "已启动，日志：${APP_DIR}/core/data/logs/bot.log"
  log "停止：./start.sh stop"
}

deploy_node() {
  DEPLOY_MODE=node
  if [ -f "${APP_DIR}/data/.docker-gateway-mode" ]; then
    run_gateway_command stop
    rm -f "${APP_DIR}/data/.docker-gateway-mode"
  fi
  check_node
  prepare_env
  install_pnpm

  if [ ! -d core/node_modules ]; then
    log "安装后端依赖..."
    "${PNPM[@]}" -C core install --prod --frozen-lockfile
  else
    log "后端依赖已存在，跳过安装"
  fi

  if [ ! -f web/dist/index.html ]; then
    log "构建前端（需要安装前端依赖，耗时较长）..."
    "${PNPM[@]}" -C web install --frozen-lockfile
    "${PNPM[@]}" -C web build
  else
    ok "前端产物已存在，跳过构建"
  fi

  if ! install_systemd_service; then
    start_by_nohup
  fi

  print_admin_credentials "${APP_DIR}/core/data/users.json"
  print_summary "false"
}

# ==================== 本地开发模式 ====================

run_dev() {
  if command -v corepack >/dev/null 2>&1; then
    PNPM=(corepack pnpm)
  elif has_cmd pnpm; then
    PNPM=(pnpm)
  else
    err "未找到 pnpm 或 corepack，请先安装 Node.js 20+。"
    exit 1
  fi
  if port_in_use "$PORT"; then
    log "QQ 农场已在运行，端口：$PORT"
    log "面板：http://localhost:$PORT"
    exit 0
  fi
  if [[ ! -d core/node_modules || ! -d web/node_modules ]]; then
    log "正在安装项目依赖..."
    "${PNPM[@]}" install -r
  fi
  if [[ ! -f web/dist/index.html ]]; then
    log "正在构建前端..."
    "${PNPM[@]}" -C web build
  fi
  log "正在启动 QQ 农场（开发模式）..."
  log "面板：http://localhost:$PORT"
  exec env ADMIN_PORT="$PORT" "${PNPM[@]}" -C core dev
}

# ==================== 输出汇总 ====================

print_summary() {
  local with_napcat="$1"
  # hostname -I 在部分精简系统上不存在，不能让它在 set -e 下把脚本带崩
  local ip=""
  ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  if [ -z "$ip" ]; then
    ip="<服务器IP>"
  fi

  printf '\n'
  ok "部署完成"
  log "面板地址: http://${ip}:${PORT}"
  if [ "$with_napcat" = "true" ]; then
    printf '\n'
    printf "${C_BOLD}QQ 扫码登录用法：${C_OFF}\n"
    log "  面板 → 账号管理 → 添加账号 → 选择「QQ 扫码登录」→ 手机 QQ 扫描二维码"
    log "  NapCat WebUI: http://127.0.0.1:${NAPCAT_PORT}（仅本机可访问，需 SSH 隧道转发才能远程打开）"
    log "  首次扫码前请耐心等待 NapCat 容器完全启动（约 1-3 分钟）"
  fi
  log "查看日志: ./start.sh logs"
  log "停止服务: ./start.sh stop"
}

# ==================== 运维命令 ====================

compose_running() {
  detect_docker 2>/dev/null || return 1
  "${DOCKER_COMPOSE[@]}" ps -q 2>/dev/null | grep -q .
}

cmd_stop() {
  if [ -f "${APP_DIR}/data/.docker-gateway-mode" ]; then
    run_gateway_command stop; return
  fi
  if compose_running; then
    "${DOCKER_COMPOSE[@]}" down
    ok "Docker 服务已停止"
  elif has_cmd systemctl && systemctl is-active qq-farm-bot >/dev/null 2>&1; then
    systemctl stop qq-farm-bot
    ok "systemd 服务已停止"
  else
    pkill -f "node .*client.js" 2>/dev/null && ok "进程已停止" || warn "未找到运行中的进程"
  fi
}

cmd_restart() {
  if [ -f "${APP_DIR}/data/.docker-gateway-mode" ]; then
    run_gateway_command restart; return
  fi
  if compose_running; then
    "${DOCKER_COMPOSE[@]}" restart
    ok "Docker 服务已重启"
  elif has_cmd systemctl && systemctl is-active qq-farm-bot >/dev/null 2>&1; then
    systemctl restart qq-farm-bot
    ok "systemd 服务已重启"
  else
    cmd_stop
    log "重新启动..."
    if detect_docker 2>/dev/null && grep -qE '^COMPOSE_PROFILES=.*napcat' .env 2>/dev/null; then
      deploy_docker "true"
    elif detect_docker 2>/dev/null; then
      deploy_docker "false"
    else
      deploy_node
    fi
  fi
}

cmd_logs() {
  if [ -f "${APP_DIR}/data/.docker-gateway-mode" ]; then
    run_gateway_command logs; return
  fi
  if compose_running; then
    "${DOCKER_COMPOSE[@]}" logs -f --tail=200
  elif has_cmd systemctl && systemctl is-active qq-farm-bot >/dev/null 2>&1; then
    journalctl -u qq-farm-bot -f --output=cat
  elif [ -f "${APP_DIR}/core/data/logs/bot.log" ]; then
    tail -f "${APP_DIR}/core/data/logs/bot.log"
  else
    warn "未找到日志文件"
  fi
}

cmd_status() {
  if [ -f "${APP_DIR}/data/.docker-gateway-mode" ]; then
    run_gateway_command status; return
  fi
  log "应用目录: ${APP_DIR}"
  if detect_docker 2>/dev/null; then
    "${DOCKER_COMPOSE[@]}" ps 2>/dev/null || true
  fi
  if has_cmd systemctl && systemctl is-active qq-farm-bot >/dev/null 2>&1; then
    systemctl status qq-farm-bot --no-pager | head -8
  fi
  if grep -qE '^NAPCAT_LOGIN_ENABLED=(1|true|yes|on)' .env 2>/dev/null; then
    if [ -s "${APP_DIR}/data/napcat/auth/token" ]; then
      ok "NapCat QQ 扫码登录：已启用且已就绪"
    else
      warn "NapCat QQ 扫码登录：已启用但尚未就绪（可能仍在启动）"
    fi
  else
    log "NapCat QQ 扫码登录：未启用（执行 ./start.sh 2 可开启）"
  fi
  if port_in_use "$PORT"; then
    ok "端口 ${PORT} 正在监听"
  else
    warn "端口 ${PORT} 未监听，服务可能未启动"
  fi
}

# ==================== 管理员密码找回 ====================

# 强制重置管理员密码：与首次部署生成初始密码同源（random_password），生成一个随机密码
# 强制写入管理员账号并打印出来；账号不存在时由重置脚本直接创建为超级管理员。
# 用法：./start.sh reset-admin（无交互，一键完成）
cmd_reset_admin() {
  # 运行中重置可能被服务的整存整取覆盖回旧密码，必须先停
  log "正在停止服务（重置期间服务必须离线）..."
  cmd_stop

  # 用户名取 .env 的 FARM_ADMIN_USERNAME（默认 admin）。
  # .env 可能不存在，grep 非零退出码会经命令替换触发 set -e，必须兜底
  local username
  username="$(grep -E '^FARM_ADMIN_USERNAME=' .env 2>/dev/null | head -1 | cut -d= -f2- || true)"
  username="${username:-admin}"

  # 随机密码与首次部署的初始密码同一来源（16 位字母数字，必过强度校验）
  local password
  password="$(random_password)"

  # 数据目录判定：Docker 模式挂载 ./data，Node 直跑在 core/data
  local rc=0
  if [ -f "${APP_DIR}/data/.docker-gateway-mode" ]; then
    run_gateway_command reset-admin "$password" "$username" || rc=$?
  elif [ -f "${APP_DIR}/data/users.json" ] && detect_docker 2>/dev/null; then
    log "Docker 模式：在临时容器内执行重置..."
    "${DOCKER_COMPOSE[@]}" run --rm --entrypoint node qq-farm-bot scripts/reset-admin-password.js "$password" "$username" || rc=$?
  else
    check_node
    log "Node 模式：执行重置..."
    ( cd "${APP_DIR}/core" && FARM_DATA_DIR="${APP_DIR}/core/data" node scripts/reset-admin-password.js "$password" "$username" ) || rc=$?
  fi
  if [ "$rc" -ne 0 ]; then
    err "重置失败，未修改任何密码"
    exit "$rc"
  fi

  printf '\n'
  printf "${C_GREEN}================ 管理员密码已重置 ================${C_OFF}\n"
  printf "  用户名: ${C_GREEN}%s${C_OFF}\n" "$username"
  printf "  密  码: ${C_GREEN}%s${C_OFF}\n" "$password"
  printf "${C_GREEN}=================================================${C_OFF}\n"
  printf "${C_YELLOW}请立即登录并尽快在面板中修改密码！${C_OFF}\n"
  log "启动服务: ./start.sh 1（QQ 登录版 ./start.sh 2；Docker 数据目录执行 docker compose up -d）"
}

# ==================== 菜单 ====================

show_menu() {
  local tries=0
  while [ $tries -lt 3 ]; do
    tries=$((tries + 1))
    printf '\n'
    printf "${C_BOLD}QQ 农场智能助手 —— 请选择启动方式${C_OFF}\n"
    printf '\n'
    printf "  ${C_GREEN}1${C_OFF} 默认版      仅农场服务（占用少，推荐低配机器）\n"
    printf "  ${C_GREEN}2${C_OFF} QQ 登录版    额外启动 NapCat，支持面板内 ${C_BOLD}QQ 扫码登录${C_OFF}\n"
    printf "  ${C_GREEN}3${C_OFF} Docker自动网关模式 （首次自动配置并启用 NapCat；已运行时=更新前后端不掉线）\n"
    printf "  ${C_GREEN}4${C_OFF} 找回密码    强制重置管理员密码（忘记密码时用）\n"
    printf "  ${C_GREEN}0${C_OFF} 退出\n"
    printf "  ${C_YELLOW}提示：直接回车 = 默认版${C_OFF}\n"
    printf '\n'
    prompt "请输入序号: "
    local choice
    choice="$(ask "1")"
    printf '\n'
    case "$choice" in
      1|default|d) run_default; return ;;
      2|qq|napcat|n) run_with_qq; return ;;
      3|gateway) run_gateway; return ;;
      4|reset-admin|resetpass) cmd_reset_admin; return ;;
      0|q|quit) log "已取消"; exit 0 ;;
      *) warn "无效选择: $choice（请输入 1、2、3、4 或 0）" ;;
    esac
  done
  err "连续 3 次输入无效，退出。你也可以直接执行 ./start.sh 1 或 ./start.sh 2"
  exit 1
}

# 默认版：有 Docker 用 Docker，否则 Node 直跑（等价原 deploy.sh 直接执行）
run_default() {
  log "启动模式：默认版（仅农场服务）"
  if detect_docker 2>/dev/null; then
    log "检测到 Docker，使用 Docker Compose 部署"
    deploy_docker "false"
  else
    warn "未检测到 Docker，使用 Node 直接运行部署"
    deploy_node
  fi
}

# QQ 登录版：必须 Docker（NapCat 只能容器化运行）
run_with_qq() {
  log "启动模式：QQ 登录版（农场服务 + NapCat 扫码登录）"
  if ! detect_docker 2>/dev/null; then
    err "QQ 登录版依赖 NapCat 容器，必须安装 Docker。"
    err "请先安装 Docker（https://docs.docker.com/engine/install/），或改用默认版：./start.sh 1"
    prompt "是否改用默认版继续？(y/N) "
    local ans
    ans="$(ask "N")"
    if [[ "$ans" =~ ^[Yy]$ ]]; then
      run_default
      return
    fi
    exit 1
  fi
  deploy_docker "true"
}

# Docker 网关模式与原部署分开，运维命令依据本地模式标记选择。
GATEWAY_MARKER="${APP_DIR}/data/.docker-gateway-mode"
run_gateway_command() {
  bash "${APP_DIR}/tools/docker-gateway.sh" "$@"
}
run_gateway() {
  detect_docker || { err "Docker自动网关模式需要 Docker 与 Compose，请先安装后重试。"; return 1; }
  DEPLOY_MODE=docker
  prepare_env
  maybe_migrate_data
  mkdir -p "${APP_DIR}/data/logs"
  # 已在运行时，3 等同在线更新：只替换前后端，会话宿主原样保留，游戏不掉线。
  if run_gateway_command live; then
    log "自动网关模式已在运行：在线更新前后端（保留游戏会话，账号不掉线）"
    if ! run_gateway_command update; then
      err "在线更新失败，已保留原版本与在线会话；可执行 ./start.sh status 查看状态"
      return 1
    fi
    print_summary "false"
    log "前后端已更新，游戏会话仍在原宿主内运行；需要升级会话宿主时用 ./start.sh gateway-upgrade-host --confirm-reconnect"
    return 0
  fi
  # 自动配置并启用 NapCat（与「2) QQ 登录版」一致），首次启动后农场服务与扫码容器一起拉起。
  enable_napcat || return 1
  maybe_migrate_data
  prepare_napcat_dirs
  install_napcat_restart_cron || true
  if port_in_use "$NAPCAT_PORT"; then
    warn "端口 ${NAPCAT_PORT} 已被占用，NapCat WebUI 可能无法启动"
  fi
  run_gateway_command start
  wait_napcat_ready
  touch "$GATEWAY_MARKER"
  print_admin_credentials "${APP_DIR}/data/users.json"
  print_summary "true"
  log "在线更新：./start.sh update 或再次选择 3（不要先 stop 或 docker compose down）"
}

# ==================== 入口 ====================

ACTION="${1:-menu}"

case "$ACTION" in
  menu|"")      show_menu ;;
  1|default)    run_default ;;
  2|qq|napcat)  run_with_qq ;;
  3|gateway)    run_gateway ;;
  4|reset-admin|resetpass) cmd_reset_admin ;;
  update|gateway-update) run_gateway_command update ;;
  gateway-upgrade-host) shift; run_gateway_command upgrade-host "$@" ;;
  dev)          run_dev ;;
  stop)         cmd_stop ;;
  restart)      cmd_restart ;;
  logs)         cmd_logs ;;
  status)       cmd_status ;;
  # 会话保活模式（session-host）：更新/重启后端与前端时游戏连接不掉线
  session-start)
    shift; run_service_control start "$@" ;;
  session-status)
    shift; run_service_control status "$@" ;;
  session-update)
    shift; run_service_control update "${@:-all}" ;;
  session-stop)
    shift; run_service_control stop "$@" ;;
  session-rollback)
    shift; run_service_control rollback "$@" ;;
  session-health)
    shift; run_service_control host-healthcheck "$@" ;;
  -h|--help|help)
    cat <<'EOF'
用法: ./start.sh [命令]

  菜单/启动
    (无参数)        交互菜单：1 默认版 / 2 QQ 登录版 / 3 Docker自动网关 / 4 找回密码
    1 | default     默认版：仅农场服务（有 Docker 用 Compose，否则 Node 直跑）
    2 | qq          QQ 登录版：额外启动 NapCat，支持面板内 QQ 扫码登录（需要 Docker）
    3 | gateway     Docker自动网关模式：首次启动自动配置并启用 NapCat；
                    （已运行时改为在线更新前后端，只替换后端镜像，会话宿主不动，游戏连接不掉线）
    4 | reset-admin 强制重置管理员密码：生成随机密码写入 admin 并打印（无 admin 则新建）
    dev             本地开发模式（pnpm dev，前台运行）

  运维
    update          网关模式在线更新（只替换后端，保留会话宿主）
    gateway-upgrade-host --confirm-reconnect
                    升级网关宿主与后端（账号会断开并重新连接）
    stop            停止服务
    restart         重启服务
    logs            查看日志
    status          查看状态

  会话保活（session-host，更新前后端时游戏连接不掉线）
    session-start        启动独立会话宿主 + 后端
    session-status       查看会话宿主 / 后端 / 会话状态（可加 --json）
    session-update       在线更新 [all|backend|web]（默认 all，挂机不掉线）
    session-stop         停止 <backend|host|all>（host/all 才会断开游戏）
    session-rollback     回滚 [all|backend|web]（可加 --release <id>）
    session-health       会话宿主健康检查（ready 返回 0）

  环境变量：ADMIN_PORT(默认3007)  NAPCAT_WEBUI_PORT(默认6099)
EOF
    ;;
  *)
    err "未知参数: $ACTION"
    echo "用法: $0 [菜单|1|2|3|4|update|gateway-upgrade-host|dev|stop|restart|logs|status|reset-admin]"
    exit 1
    ;;
esac
