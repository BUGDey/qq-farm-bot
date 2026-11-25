'use strict';

/**
 * NapCat 忙闲上报（给宿主机 cron 用）。
 *
 * 历史背景：2.18.6~2.18.12 尝试过「核心进程定时 30 小时让容器自己重启」的方案，
 * 靠 restart-request 文件 + 入口脚本看门狗实现。实际部署里容器 uptime 一直停在
 * 首次启动时间，面板还会一直显示「维护中」，说明容器内部自重启这条路不可靠。
 *
 * 现在的做法（用户 2026-11-23 决定）：
 * - 定时重启交给**宿主机 cron**：每 30 分钟执行一次 `tools/napcat-cron-restart.sh`
 *   （脚本会判断忙闲，忙的时候最多等 10 分钟再强制重启）；
 * - Bot 进程这边只负责把「当前有没有扫码/任务」写进 busy.json，供脚本判断，
 *   定时逻辑全部去掉，不再请求容器自重启。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** 忙闲心跳写盘间隔：宿主机 cron 每 30 秒看一次就够 */
const HEARTBEAT_MS = 5 * 1000;

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, value, { mode: 0o660 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function fileTransport(directory) {
  const statusFile = path.join(directory, 'busy.json');
  return {
    /** 给宿主机 cron 脚本读的忙闲心跳 */
    writeStatus(status) {
      atomicWrite(statusFile, JSON.stringify(status));
    },
    readStatus() {
      try {
        return JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      } catch {
        return null;
      }
    },
  };
}

/**
 * 周期性把「有没有扫码 / 任务在跑」写到状态文件。
 * @param {{
 *   login: { hasActiveTasks?: Function },
 *   transport: { writeStatus?: Function },
 *   now?: () => number,
 *   setInterval?: Function,
 *   clearInterval?: Function,
 *   heartbeatMs?: number,
 *   onError?: (error: Error) => void
 * }} options
 */
function createBusyReporter({ login, transport, now = Date.now, setInterval: schedule = setInterval,
  clearInterval: unschedule = clearInterval, heartbeatMs = HEARTBEAT_MS,
  onError = () => {} }) {
  let timer = null;
  let stopped = false;
  let lastAt = 0;

  function tick() {
    if (stopped) return;
    if (typeof transport.writeStatus !== 'function') return;
    const at = now();
    if (at - lastAt < heartbeatMs) return;
    lastAt = at;
    let busy = false;
    try {
      busy = typeof login.hasActiveTasks === 'function' ? login.hasActiveTasks() === true : false;
    } catch (_) {
      busy = false;
    }
    try {
      transport.writeStatus({ at, busy });
    } catch (error) {
      onError(error);
    }
  }

  return {
    tick,
    start() {
      if (timer || stopped) return;
      tick();
      timer = schedule(tick, Math.max(1000, Math.floor(heartbeatMs / 2)));
      if (timer && typeof timer.unref === 'function') timer.unref();
    },
    stop() {
      stopped = true;
      if (timer) {
        unschedule(timer);
        timer = null;
      }
    },
  };
}

let reporter = null;

/** 启动忙闲上报（配置了状态目录就启动，与谁拉起 NapCat 无关）。 */
function startNapcatBusyReporter(login) {
  if (reporter) return reporter;
  const directory = process.env.NAPCAT_MAINTENANCE_DIR;
  if (!login || typeof login.hasActiveTasks !== 'function' || !directory) return null;
  reporter = createBusyReporter({ login, transport: fileTransport(directory) });
  reporter.start();
  return reporter;
}

function stopNapcatBusyReporter() {
  if (!reporter) return;
  reporter.stop();
  reporter = null;
}

module.exports = {
  fileTransport,
  createBusyReporter,
  startNapcatBusyReporter,
  stopNapcatBusyReporter,
  HEARTBEAT_MS,
};