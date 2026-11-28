'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  withAutomationLock,
  beginManualIntent,
  endManualIntent,
  hasManualIntent,
  resetAutomationLocks,
} = require('../src/services/automation-lock');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('manual intent registration is counted and idempotent per account', () => {
  resetAutomationLocks();
  assert.equal(hasManualIntent('acc-a'), false);
  beginManualIntent('acc-a');
  beginManualIntent('acc-a');
  assert.equal(hasManualIntent('acc-a'), true);
  assert.equal(hasManualIntent('acc-b'), false);
  endManualIntent('acc-a');
  assert.equal(hasManualIntent('acc-a'), true);
  endManualIntent('acc-a');
  assert.equal(hasManualIntent('acc-a'), false);
  endManualIntent('acc-a');
  assert.equal(hasManualIntent('acc-a'), false);
});

test('new auto tasks yield while a manual intent is registered', async () => {
  resetAutomationLocks();
  beginManualIntent('acc-yield');
  let ran = false;
  await assert.rejects(
    withAutomationLock('auto.daily', async () => { ran = true; }, { key: 'acc-yield' }),
    /手动操作进行中，自动任务本轮让路/,
  );
  assert.equal(ran, false);
  endManualIntent('acc-yield');
  // 意图撤掉后自动任务可以正常拿到锁
  await withAutomationLock('auto.daily', async () => { ran = true; }, { key: 'acc-yield' });
  assert.equal(ran, true);
});

test('manual priority task jumps ahead of already-queued auto tasks on release', async () => {
  resetAutomationLocks();
  const order = [];
  const gate = { release: null };
  const holding = withAutomationLock('auto.ranch', async () => {
    order.push('auto-start');
    await new Promise(resolve => { gate.release = resolve; });
    order.push('auto-end');
  }, { key: 'acc-priority' });
  await delay(10);

  const autoQueued = withAutomationLock('auto.scheduler', async () => {
    order.push('auto-queued-start');
    order.push('auto-queued-end');
  }, { key: 'acc-priority' }).catch(err => order.push(`auto-queued-err:${err.message}`));
  await delay(10);

  // 有手动意图时，manual 任务应跳过"自动让路"检查，并以 priority 插到已排队 auto 前面
  beginManualIntent('acc-priority');
  const manual = withAutomationLock('manual.quotes', async () => {
    order.push('manual-start');
    await delay(5);
    order.push('manual-end');
  }, { key: 'acc-priority', priority: 'manual', lockTimeoutMs: 2000 });
  await delay(10);
  gate.release();
  await Promise.all([holding, manual, autoQueued]);
  endManualIntent('acc-priority');

  const m = order.indexOf('manual-start');
  const a = order.indexOf('auto-queued-start');
  assert.ok(m >= 0 && a >= 0, 'manual 与已排队 auto 都应执行');
  assert.ok(m < a, `manual 应在已排队 auto 之前拿到锁，实际顺序: ${order.join(',')}`);
});

test('manual intent does not preempt the task already holding the lock', async () => {
  resetAutomationLocks();
  const order = [];
  const holding = withAutomationLock('auto.holding', async () => {
    order.push('holder-start');
    await delay(60);
    order.push('holder-end');
  }, { key: 'acc-nopreempt' });
  await delay(10);
  beginManualIntent('acc-nopreempt');
  const manual = withAutomationLock('manual.records', async () => {
    order.push('manual-start');
  }, { key: 'acc-nopreempt', priority: 'manual', lockTimeoutMs: 2000 });
  await Promise.all([holding, manual]);
  endManualIntent('acc-nopreempt');
  assert.deepEqual(order, ['holder-start', 'holder-end', 'manual-start']);
});
