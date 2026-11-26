const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const OFFSET_MS = 8 * HOUR_MS;
function getAutoReadWindow(nowMs = Date.now()) {
  const dayStart = Math.floor((nowMs + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS;
  const start = dayStart + 2 * HOUR_MS;
  const end = dayStart + 6 * HOUR_MS;
  const windowActive = nowMs >= start && nowMs < end;
  return { windowActive, windowEndAt: windowActive ? end : 0,
    nextWindowAt: nowMs < start ? start : nowMs >= end ? start + DAY_MS : start,
    timeZone: 'Asia/Shanghai' };
}
function isAutoReadWindow(nowMs = Date.now()) { return getAutoReadWindow(nowMs).windowActive; }
module.exports = { getAutoReadWindow, isAutoReadWindow };
