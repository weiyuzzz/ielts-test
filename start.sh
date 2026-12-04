#!/usr/bin/env bash
#
# IELTS 口语模拟 —— macOS 一键启动脚本
#
# 用法:
#   ./start.sh            缺什么补什么，最后前台运行网站（Ctrl-C 停网站）
#   ./start.sh restart    先停网站再重新启动
#   ./start.sh stop       停止网站（数据库与语音引擎继续运行）
#   ./start.sh stop all   三个服务全部停止
#   ./start.sh status     查看三个端口与健康状态
#
# 说明:
#   - 数据库数据存放在项目内的 .pgdata/，迁移项目目录前务必先停掉数据库。
#   - Kokoro 引擎默认在 ~/tts-engine/Kokoro-FastAPI，其他地方可用
#     KOKORO_DIR=/your/path ./start.sh 覆盖。
#
set -uo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR" || exit 1

WEB_PORT=3000
DB_PORT=5432
TTS_PORT=8880
KOKORO_DIR="${KOKORO_DIR:-$HOME/tts-engine/Kokoro-FastAPI}"
RUN_DIR="$APP_DIR/.run"

# 从 WorkBuddy / 各类 IDE 的终端里启动时，环境可能注入 NODE_OPTIONS 的 fs shim，
# 它会让录音上传转发到已经关闭的 broker 并报 500。普通终端里这行是空操作。
unset NODE_OPTIONS 2>/dev/null || true

if [ -t 1 ]; then
  C_OK=$'\033[32m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'
  C_DIM=$'\033[2m'; C_OFF=$'\033[0m'
else
  C_OK=; C_WARN=; C_ERR=; C_DIM=; C_OFF=
fi
ok()   { printf '%s✔%s %s\n' "$C_OK"   "$C_OFF" "$*"; }
warn() { printf '%s!%s %s\n' "$C_WARN" "$C_OFF" "$*"; }
err()  { printf '%s✘%s %s\n' "$C_ERR"  "$C_OFF" "$*"; }
info() { printf '%s·%s %s\n' "$C_DIM"  "$C_OFF" "$*"; }

mkdir -p "$RUN_DIR"

# 终端里中文占两列，printf 的 %-Ns 按字符数补位会对不齐，这里按显示宽度补齐。
# UTF-8 下 ASCII 占 1 字节 1 列，中日韩字符占 3 字节 2 列，
# 于是「显示宽度 = 字符数 + 额外字节数 / 2」。
disp_width() {
  local s=$1 chars bytes
  chars=${#s}
  bytes=$(printf '%s' "$s" | LC_ALL=C wc -c | tr -d '[:space:]')
  echo $(( chars + (bytes - chars) / 2 ))
}

pad_to() { # <文本> <目标显示宽度>
  local w diff
  w=$(disp_width "$1")
  diff=$(( $2 - w ))
  [ "$diff" -gt 0 ] && printf '%s%*s' "$1" "$diff" "" || printf '%s' "$1"
}

# ---------------------------------------------------------------- 基础工具函数

port_pid() { lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null | head -1; }

port_ready() { [ -n "$(port_pid "$1")" ]; }

# wait_for <端口> <秒数>：等到端口开始监听
wait_for() {
  local port=$1 secs=$2 i=0 limit=$(( $2 * 4 ))
  while [ "$i" -lt "$limit" ]; do
    port_ready "${port}" && return 0
    sleep 0.25
    i=$((i + 1))
  done
  return 1
}

http_probe() { # <url> <期望片段>
  command -v curl >/dev/null 2>&1 || return 2
  curl -sS --max-time 3 --noproxy '*' "$1" 2>/dev/null | grep -q "$2"
}

lan_ip() { ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null; }

# ---------------------------------------------------------------- 启动前检查

check_tooling() {
  if ! command -v node >/dev/null 2>&1; then
    err "找不到 node，请先安装 Node.js 20 或更高版本"
    exit 1
  fi
  if [ ! -d node_modules ]; then
    warn "缺少 node_modules，正在安装依赖（首次可能几分钟）"
    npm install || { err "依赖安装失败"; exit 1; }
  fi
  ok "node $(node -v) / npm $(npm -v)"
}

check_env_file() {
  if [ ! -f .env ]; then
    warn ".env 不存在，已从 .env.example 复制，请补全配置后再启动"
    cp .env.example .env
    exit 1
  fi
  if ! grep -qE '^ALLOW_LOCAL_AI_ENDPOINTS=1' .env; then
    warn ".env 缺少 ALLOW_LOCAL_AI_ENDPOINTS=1：本地 Kokoro 会被出站护栏拦下，/api/tts 全部 500"
  fi
  ok ".env 已就位"
}

check_assets() {
  local f bad=0 total=0
  for f in public/avatar/*.glb; do
    [ -e "$f" ] || continue
    total=$((total + 1))
    if [ "$(stat -f%z "$f" 2>/dev/null || echo 0)" -lt 100000 ]; then
      bad=$((bad + 1))
    fi
  done
  if [ "$bad" -gt 0 ]; then
    warn "有 $bad/$total 个 3D 模型仍是 Git LFS 指针文件，执行 git lfs pull 补齐"
  elif [ "$total" -gt 0 ]; then
    ok "3D 模型已就位（$total 个）"
  fi
}

check_build() {
  if [ ! -f .next/BUILD_ID ]; then
    warn "没有构建产物，开始编译（首次约 1–2 分钟）"
    npm run build || { err "编译失败"; exit 1; }
    ok "编译完成（BUILD_ID $(cat .next/BUILD_ID)）"
    return 0
  fi
  local newer
  newer=$(find src next.config.ts -newer .next/BUILD_ID -type f 2>/dev/null | head -1)
  if [ -n "$newer" ]; then
    warn "源码比构建产物新（例如 ${newer}），改动要生效请先 npm run build"
  fi
  ok "构建产物存在（BUILD_ID $(cat .next/BUILD_ID)）"
}

preflight() {
  echo "== 启动前检查 =="
  check_tooling
  check_env_file
  check_assets
  check_build
  echo
}

# ---------------------------------------------------------------- 各服务启动

start_db() {
  if port_ready "${DB_PORT}"; then
    ok "PostgreSQL 已在运行（:${DB_PORT}）"
    return 0
  fi
  info "启动 PostgreSQL（:${DB_PORT}）…"
  nohup npx tsx scripts/start-postgres.mjs >"$RUN_DIR/postgres.log" 2>&1 &
  if wait_for "${DB_PORT}" 90; then
    ok "PostgreSQL 就绪（:${DB_PORT}，数据目录 .pgdata/）"
    return 0
  fi
  err "PostgreSQL 启动失败，日志尾部："
  tail -20 "$RUN_DIR/postgres.log"
  return 1
}

start_tts() {
  if port_ready "${TTS_PORT}"; then
    ok "Kokoro 语音引擎已在运行（:${TTS_PORT}）"
    return 0
  fi
  if [ ! -x "$KOKORO_DIR/.venv/bin/uvicorn" ]; then
    warn "找不到 Kokoro 引擎：$KOKORO_DIR/.venv/bin/uvicorn"
    warn "网站仍可启动，但考官不会出声；可用 KOKORO_DIR=/你的路径 ./start.sh 指定"
    return 0
  fi
  info "启动 Kokoro 语音引擎（:${TTS_PORT}），模型加载较慢…"
  ( cd "$KOKORO_DIR" && nohup .venv/bin/uvicorn api.src.main:app \
      --host 127.0.0.1 --port "${TTS_PORT}" >"$RUN_DIR/kokoro.log" 2>&1 & )
  if wait_for "${TTS_PORT}" 180; then
    ok "Kokoro 就绪（:${TTS_PORT}）"
  else
    warn "Kokoro 仍未监听，首次加载可能更久，稍后看 $RUN_DIR/kokoro.log"
  fi
  return 0
}

run_web() {
  echo "== 网站 =="
  local ip
  ip=$(lan_ip)
  ok "本机访问：http://localhost:${WEB_PORT}"
  [ -n "${ip}" ] && info "局域网访问：http://${ip}:${WEB_PORT}"
  info "首次语音合成会慢十几秒（模型预热），之后是几十毫秒"
  info "Ctrl-C 停止网站（数据库与语音引擎继续运行；全部停止：./start.sh stop all）"
  echo
  npm run start
  echo
  info "网站已退出"
}

# ---------------------------------------------------------------- 各服务停止

stop_web() {
  local pid i=0
  pid=$(port_pid "${WEB_PORT}")
  if [ -z "${pid}" ]; then
    info "网站未在运行"
    return 0
  fi
  kill "${pid}" 2>/dev/null
  while [ "$i" -lt 24 ] && [ -n "$(port_pid "${WEB_PORT}")" ]; do
    sleep 0.25
    i=$((i + 1))
  done
  if [ -n "$(port_pid "${WEB_PORT}")" ]; then
    warn "进程未响应，强制结束"
    kill -9 "$(port_pid "${WEB_PORT}")" 2>/dev/null
  fi
  ok "已停止网站（PID ${pid}）"
}

stop_db() {
  local pid
  pid=$(port_pid "${DB_PORT}")
  if [ -z "${pid}" ]; then
    info "数据库未在运行"
    return 0
  fi
  kill "${pid}" 2>/dev/null
  local i=0
  while [ "$i" -lt 40 ] && [ -n "$(port_pid "${DB_PORT}")" ]; do
    sleep 0.25
    i=$((i + 1))
  done
  ok "已停止 PostgreSQL（PID ${pid}，数据保留在 .pgdata/）"
}

stop_tts() {
  local pid
  pid=$(port_pid "${TTS_PORT}")
  if [ -z "${pid}" ]; then
    info "语音引擎未在运行"
    return 0
  fi
  kill "${pid}" 2>/dev/null
  ok "已停止 Kokoro（PID ${pid}）"
}

# ---------------------------------------------------------------- 状态

show_status() {
  local name port pid plain cell note
  printf '%s %s %s %s\n' "$(pad_to "服务" 9)" "$(pad_to "端口" 6)" "$(pad_to "状态" 8)" "备注"
  for pair in "网站:${WEB_PORT}" "数据库:${DB_PORT}" "语音引擎:${TTS_PORT}"; do
    name=${pair%%:*}
    port=${pair##*:}
    pid=$(port_pid "${port}")
    note=""
    case "${port}" in
      "${WEB_PORT}") if [ -n "${pid}" ]; then note="PID ${pid}"; else note="npm run start"; fi ;;
      "${DB_PORT}")  note="数据目录 .pgdata/" ;;
      "${TTS_PORT}") note="Kokoro 语音" ;;
    esac
    if [ -n "${pid}" ]; then
      plain="运行中"; cell="${C_OK}$(pad_to "$plain" 8)${C_OFF}"
    else
      plain="未运行"; cell="${C_WARN}$(pad_to "$plain" 8)${C_OFF}"
    fi
    printf '%s %s %s %s\n' "$(pad_to "${name}" 9)" "$(pad_to "${port}" 6)" "$cell" "$note"
  done
  echo
  if port_ready "${WEB_PORT}"; then
    http_probe "http://127.0.0.1:${WEB_PORT}/api/health" '"ok"'
    case $? in
      0) ok "网站健康检查通过" ;;
      2) info "没有 curl，跳过健康检查" ;;
      *) warn "网站在监听但健康检查未通过，看 $RUN_DIR/ 或终端输出" ;;
    esac
  fi
  if port_ready "${TTS_PORT}"; then
    http_probe "http://127.0.0.1:${TTS_PORT}/health" 'healthy' \
      && ok "语音引擎健康检查通过" \
      || warn "语音引擎在监听但健康检查未通过，看 $RUN_DIR/kokoro.log"
  fi
}

# ---------------------------------------------------------------- 入口

usage() {
  sed -n '3,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

case "${1:-start}" in
  start)
    preflight
    start_db || exit 1
    start_tts
    echo
    if [ -n "$(port_pid "${WEB_PORT}")" ]; then
      warn "网站已在运行（:${WEB_PORT}，PID $(port_pid "${WEB_PORT}")）"
      echo
      show_status
      info "要重新启动请用：./start.sh restart"
      exit 0
    fi
    run_web
    ;;
  restart)
    preflight
    stop_web
    echo
    start_db || exit 1
    start_tts
    echo
    run_web
    ;;
  stop)
    if [ "${2:-}" = "all" ]; then
      echo "== 停止全部服务 =="
      stop_web
      stop_db
      stop_tts
    else
      stop_web
    fi
    ;;
  status)
    show_status
    ;;
  -h|--help|help)
    usage
    ;;
  *)
    err "未知命令：$1"
    echo
    usage
    exit 1
    ;;
esac
