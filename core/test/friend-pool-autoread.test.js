const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * 自动补读用例：临时数据目录 + 假的 worker 调用，不碰真实账号。
 */
function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'friend-pool-autoread-'));
  const previousDir = process.env.FARM_DATA_DIR;
  process.env.FARM_DATA_DIR = dir;

  const utilsPath = require.resolve('../src/utils/utils');
  const loggerPath = require.resolve('../src/services/logger');
  const previousLogger = require.cache[loggerPath];
  const poolPath = require.resolve('../src/services/friend-pool');
  const autoPath = require.resolve('../src/services/friend-pool-autoread');
  const previousUtils = require.cache[utilsPath];
  const previousPool = require.cache[poolPath];
  require.cache[utilsPath] = {
    id: utilsPath,
    filename: utilsPath,
    loaded: true,
    exports: { log: () => {}, logWarn: () => {} },
  };
  require.cache[loggerPath] = {
    id: loggerPath,
    filename: loggerPath,
    loaded: true,
    exports: { createModuleLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) },
  };
  delete require.cache[poolPath];
  delete require.cache[autoPath];

  const pool = require(poolPath);
  const autoRead = require(autoPath);

  return {
    pool,
    autoRead,
    dir,
    restart() {
      delete require.cache[poolPath];
      delete require.cache[autoPath];
      this.pool = require(poolPath);
      this.autoRead = require(autoPath);
    },
    restore() {
      delete require.cache[poolPath];
      delete require.cache[autoPath];
      if (previousPool) require.cache[poolPath] = previousPool;
      if (previousLogger) require.cache[loggerPath] = previousLogger;
      else delete require.cache[loggerPath];
      if (previousUtils) require.cache[utilsPath] = previousUtils;
      if (previousDir === undefined) delete process.env.FARM_DATA_DIR;
      else process.env.FARM_DATA_DIR = previousDir;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const accounts = [
  { id: 1, name: 'wx-a', platform: 'wx' },
  { id: 2, name: 'wx-b', platform: 'wx' },
  { id: 3, name: 'wx-c', platform: 'wx' },
  { id: 4, name: 'qq', platform: 'qq' },
];

function seedItems(pool, count) {
  const items = [];
  for (let i = 0; i < count; i += 1) {
    items.push({ uid: String(7000 + Math.random() * 1e6 | 0), openid: `open-${i}`, shareKey: `key-${i}` });
  }
  pool.upsertInviteItems(items);
}

const at = text => Date.parse(`2026-11-26T${text}+08:00`);
test('北京时间边界：02点开始，06点截止，白天不调用 worker', async t => {
  const ctx = loadModules(); t.after(() => ctx.restore()); seedItems(ctx.pool, 20);
  let clock = at('01:59:59'); let calls = 0;
  const deps = { accounts, now: () => clock, callWorkerApi: async (_, __, rows, opts) => {
    calls++; assert.equal(rows.length, 10); assert.equal(opts.windowEndAt, at('06:00:00'));
    clock = at('06:00:00'); return { total: 10, ok: 10 };
  } };
  assert.equal((await ctx.autoRead.maybeRunDailyAutoRead(deps)).skipped, true);
  clock = at('02:00:00'); assert.equal((await ctx.autoRead.maybeRunDailyAutoRead(deps)).read, 10);
  assert.equal(calls, 1);
  assert.equal((await ctx.autoRead.maybeRunDailyAutoRead(deps)).skipped, true);
});
test('每账号五批十人，批间十分钟，轮后半小时，重启保留', async t => {
  const ctx = loadModules(); t.after(() => ctx.restore()); seedItems(ctx.pool, 100);
  let clock = at('02:00:00'); let calls = 0;
  const deps = { accounts: [accounts[0]], now: () => clock, callWorkerApi: async (_, __, rows) => {
    calls++; clock += 1000; return { total: rows.length, ok: rows.length };
  } };
  for (let batch = 1; batch <= 5; batch++) {
    const result = await ctx.autoRead.maybeRunDailyAutoRead(deps); assert.equal(result.read, 10);
    const info = ctx.pool.getAutoReadState().accounts['1'];
    assert.equal(info.roundBatches, batch % 5);
    assert.equal(info.cooldownUntil, clock + (batch === 5 ? 1800000 : 600000));
    ctx.restart(); clock = info.cooldownUntil - 1;
    assert.equal((await ctx.autoRead.maybeRunDailyAutoRead(deps)).skipped, true);
    clock++;
  }
  assert.equal(calls, 5); await ctx.autoRead.maybeRunDailyAutoRead(deps); assert.equal(calls, 6);
});
test('串行使用所有在线微信账号，不受旧400配额和五账号限制', async t => {
  const ctx = loadModules(); t.after(() => ctx.restore()); seedItems(ctx.pool, 100);
  ctx.pool.markAutoReadRun({ readInCycle: 400, cycleStartedAt: at('02:00:00') });
  const used = []; let active = 0;
  const result = await ctx.autoRead.maybeRunDailyAutoRead({
    accounts: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, platform: 'wx' })).concat({ id: 9, platform: 'qq' }),
    isAccountAvailable: id => id !== '2', now: () => at('03:00:00'),
    callWorkerApi: async (id, _, rows) => { assert.equal(active++, 0); await Promise.resolve(); active--; used.push(id); return { total: rows.length, ok: rows.length }; }
  });
  assert.equal(new Set(used).size, 7); assert.equal(result.read, 70); assert.ok(!used.includes('2'));
});
test('繁忙或中断持久冷却；部分结果推进后换号；重叠tick不重复发包', async t => {
  const ctx = loadModules(); t.after(() => ctx.restore()); seedItems(ctx.pool, 50);
  let release; const gate = new Promise(resolve => { release = resolve; }); let count = 0;
  const deps = { accounts, now: () => at('03:00:00'), callWorkerApi: async (_, __, rows) => {
    count++; if (count === 1) { await gate; return { total: 3, ok: 3, interrupted: true }; }
    if (count === 2) throw Object.assign(new Error('busy'), { errorType: 'automation_busy' });
    return { total: rows.length, ok: rows.length };
  } };
  const pending = ctx.autoRead.maybeRunDailyAutoRead(deps);
  assert.equal((await ctx.autoRead.maybeRunDailyAutoRead(deps)).skipped, true); release();
  const result = await pending; assert.equal(result.read, 13); assert.equal(count, 3);
  assert.equal(Object.keys(ctx.pool.getAutoReadState().accounts).length, 3);
});
