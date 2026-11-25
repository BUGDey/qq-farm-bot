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

test('每批最多 5 条、微信账号轮换使用，并累计本周期进度', async (t) => {
  const ctx = loadModules();
  t.after(() => ctx.restore());
  seedItems(ctx.pool, 12);
  const base = Date.now();
  const calls = [];
  const result = await ctx.autoRead.maybeRunDailyAutoRead({
    accounts,
    now: () => base,
    sleep: async () => {},
    callWorkerApi: async (accountId, method, payload) => {
      calls.push({ accountId: String(accountId), method, size: payload.length });
      return { total: payload.length, ok: payload.length, failed: 0 };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.read, 12);
  assert.equal(calls.length, 3, '12 条 / 每批 5 条 → 3 批');
  for (const call of calls) {
    assert.equal(call.method, 'fetchSharerLevels');
    assert.ok(call.size <= 5, `每批最多 5 条，实际 ${call.size}`);
    assert.notEqual(call.accountId, '4', 'QQ 账号不参与');
  }
  assert.equal(new Set(calls.map(call => call.accountId)).size, 3, '三批分别换不同账号');
  assert.equal(result.cycleRead, 12);
  assert.equal(result.cycleTarget, 400);
  assert.equal(ctx.autoRead.CYCLE_MS, 48 * 60 * 60 * 1000);
  const state = ctx.pool.getAutoReadState();
  assert.equal(state.readInCycle, 12);
  assert.equal(Object.keys(state.accounts).length, 3);
  assert.equal(result.remaining, 12, '假 worker 不写等级，条目仍是待读');
});

test('本周期 400 条读完后跳过，48 小时后自动开新周期', async (t) => {
  const ctx = loadModules();
  t.after(() => ctx.restore());
  seedItems(ctx.pool, 2);
  const base = Date.now();
  const ok = async (accountId, method, payload) => ({ total: payload.length, ok: payload.length, failed: 0 });

  // 伪造「本周期已读满 400 条」
  ctx.pool.markAutoReadRun({ cycleStartedAt: base, readInCycle: 400, now: base - 10 * 60 * 1000 });

  const full = await ctx.autoRead.maybeRunDailyAutoRead({
    accounts,
    now: () => base,
    sleep: async () => {},
    callWorkerApi: async () => { throw new Error('不应该被调用'); },
  });
  assert.equal(full.skipped, true);
  assert.match(String(full.reason), /400 条已读完/);
  assert.equal(full.nextCycleAt, base + ctx.autoRead.CYCLE_MS);

  const nextCycle = await ctx.autoRead.maybeRunDailyAutoRead({
    accounts,
    now: () => base + ctx.autoRead.CYCLE_MS + 60 * 1000,
    sleep: async () => {},
    callWorkerApi: ok,
  });
  assert.equal(nextCycle.ok, true);
  assert.ok(nextCycle.read >= 1);
  assert.equal(nextCycle.cycleRead, nextCycle.read, '新周期从 0 开始累计');
});

test('账号不可用时换号，都不可用就跳过这一轮', async (t) => {
  const ctx = loadModules();
  t.after(() => ctx.restore());
  seedItems(ctx.pool, 2);
  const base = Date.now();

  let attempt = 0;
  const first = await ctx.autoRead.maybeRunDailyAutoRead({
    accounts,
    now: () => base,
    sleep: async () => {},
    callWorkerApi: async (accountId, method, payload) => {
      attempt += 1;
      if (attempt === 1) throw new Error('账号未运行');
      return { total: payload.length, ok: payload.length, failed: 0 };
    },
  });
  assert.equal(first.ok, true);
  assert.equal(first.batches, 1);

  seedItems(ctx.pool, 2);
  const second = await ctx.autoRead.maybeRunDailyAutoRead({
    accounts,
    now: () => base + 5 * 60 * 1000,
    sleep: async () => {},
    callWorkerApi: async () => { throw new Error('账号未运行'); },
  });
  assert.equal(second.skipped, true);
  assert.match(String(second.reason), /账号都不可用/);
});

test('getAutoReadStatus 汇报待读条数、周期进度与账号使用时间', async (t) => {
  const ctx = loadModules();
  t.after(() => ctx.restore());
  seedItems(ctx.pool, 2);
  const base = Date.now();

  const before = ctx.autoRead.getAutoReadStatus(base);
  assert.equal(before.running, false);
  assert.equal(before.missing, 2);
  assert.deepEqual(before.accounts, []);
  assert.equal(before.cycleRead, 0);
  assert.equal(before.cycleTarget, 400);
  assert.equal(before.cycleMs, 48 * 60 * 60 * 1000);

  await ctx.autoRead.maybeRunDailyAutoRead({
    accounts,
    now: () => base,
    sleep: async () => {},
    callWorkerApi: async (accountId, method, payload) => ({ total: payload.length, ok: payload.length, failed: 0 }),
  });

  const after = ctx.autoRead.getAutoReadStatus(base + 60 * 1000);
  assert.equal(after.running, false);
  assert.equal(after.missing, 2);
  assert.equal(after.cycleRead, 2);
  assert.ok(after.accounts.length >= 1);
  for (const entry of after.accounts) {
    assert.deepEqual(Object.keys(entry).sort(), ['accountId', 'lastRunAt']);
    assert.equal(entry.lastRunAt, base);
  }
  assert.ok(after.nextCycleAt > base);
  assert.ok(after.cycleRemainingMs > 0 && after.cycleRemainingMs <= after.cycleMs);
});

test('号池资料齐全时跳过', async (t) => {
  const ctx = loadModules();
  t.after(() => ctx.restore());
  const result = await ctx.autoRead.maybeRunDailyAutoRead({
    accounts,
    sleep: async () => {},
    callWorkerApi: async () => { throw new Error('不应该被调用'); },
  });
  assert.equal(result.skipped, true);
  assert.equal(result.reason, '号池资料已齐全');
});

test('距上一条不足 2 分钟时先跳过（少量多次但不刷）', async (t) => {
  const ctx = loadModules();
  t.after(() => ctx.restore());
  seedItems(ctx.pool, 1);
  const base = Date.now();
  const ok = async (accountId, method, payload) => ({ total: payload.length, ok: payload.length, failed: 0 });
  await ctx.autoRead.maybeRunDailyAutoRead({ accounts, now: () => base, sleep: async () => {}, callWorkerApi: ok });
  seedItems(ctx.pool, 1);
  const result = await ctx.autoRead.maybeRunDailyAutoRead({
    accounts,
    now: () => base + 30 * 1000,
    sleep: async () => {},
    callWorkerApi: ok,
  });
  assert.equal(result.skipped, true);
  assert.match(String(result.reason), /不足 2 分钟/);
});

test('读取失败的错误会同步进号池条目', async (t) => {
  const ctx = loadModules();
  t.after(() => ctx.restore());
  seedItems(ctx.pool, 1);
  const uid = ctx.pool.getItemsMissingProfile(10)[0].uid;

  ctx.pool.markProfileError(uid, '拜访关闭（1002007）：对方未开放拜访', 'read');
  const readItem = ctx.pool.getPoolSnapshot().entries.find(e => e.uid === uid);
  assert.match(String(readItem.lastReadError), /1002007/);
  assert.equal(readItem.readFailCount, 1);

  ctx.pool.markProfileError(uid, '分享链接失效：链接已过期', 'apply');
  const applyItem = ctx.pool.getPoolSnapshot().entries.find(e => e.uid === uid);
  assert.match(String(applyItem.lastApplyError), /链接已过期/);
  assert.equal(applyItem.applyFailCount, 1);

  // 读取成功后清掉上一次的读取错误
  ctx.pool.updateItemProfile(uid, { level: 30, levelFetchedAt: Date.now() });
  const fixed = ctx.pool.getPoolSnapshot().entries.find(e => e.uid === uid);
  assert.ok(!fixed.lastReadError, '成功读取后应清除读取错误');
});