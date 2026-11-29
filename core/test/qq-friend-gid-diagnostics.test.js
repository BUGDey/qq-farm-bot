'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

function fixture(gids, respond = rows => ({ game_friends: rows.map(gid => ({ gid })) })) {
  let now = 1000;
  let ownGid = 999999;
  const events = new EventEmitter();
  const calls = [], logs = [];
  const env = { FARM_ACCOUNT_ID: 'offline-A' };
  const request = { create: n => n, encode: n => ({ finish: () => n }) };
  const store = { getKnownFriendGids: () => gids, getFriendBlacklist: () => [88],
    applyConfigSnapshot: () => {}, removeFriendFromCache: () => {}, updateFriendDogInfoCache: () => {} };
  const dependencies = {
    'protobufjs/minimal': {}, 'node:worker_threads': {}, '../config/config': { CONFIG: { platform: 'qq' } },
    '../models/store': store,
    '../utils/network': { networkEvents: events, getUserState: () => ({ gid: ownGid }),
      sendMsgAsync: async (_, method, payload) => {
        calls.push({ method, payload });
        return { body: await respond(payload.gids, calls.length, payload) };
      } },
    '../utils/proto': { types: { GetGameFriendsRequest: request, GetAllFriendsReply: { decode: n => n },
      SyncAllRequest: request, SyncAllReply: { decode: n => n } } },
    '../utils/utils': { toNum: n => Number(n) || 0, toLong: n => n,
      log: (...args) => logs.push(args), logWarn: (...args) => logs.push(args), randomDelay: async () => {} },
    './interact': {}, './career': {}, './friend-visit-session': {}, './friend-openids': { harvestFromFriends() {} },
  };
  const context = { require: name => {
    if (!(name in dependencies)) throw Error(`Unexpected module ${name}`);
    return dependencies[name];
  }, module: { exports: {} }, process: { env }, Buffer, Date: class extends Date { static now() { return now; } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/friend-api.js'), 'utf8'), context);
  return { api: context.module.exports, calls, logs, events, env,
    advance: ms => { now += ms; }, own: gid => { ownGid = gid; },
    run: force => context.module.exports.getAllFriends(!!force, { skipVisitorSeed: true }) };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('diagnostics count unique known/returned rows, successful omissions and failed batches without identities', async () => {
  const gids = [...Array.from({ length: 71 }, (_, i) => i + 1), 1, 88, 999999];
  const f = fixture(gids, (rows, batch) => {
    if (batch === 2) throw Error('network token=secret openid=ABCDEF account=private gid=12345678 https://private');
    return { game_friends: batch === 1 ? [{ gid: rows[0] }, { gid: rows[0] }] : rows.map(gid => ({ gid })) };
  });
  const reply = await f.run();
  const d = plain(reply.qqSyncDiagnostics);
  assert.deepEqual(d, { known: 73, eligible: 71, filtered: 2, attempted: 71, returned: 2,
    missing: 34, failedBatches: 1, pendingRetryCount: 34, pausedCount: 0, partial: true,
    batches: [{ requested: 35, returned: 1, missing: 34, error: '' },
      { requested: 35, returned: 0, missing: 0, error: '网络请求失败，请稍后重试' },
      { requested: 1, returned: 1, missing: 0, error: '' }] });
  assert.deepEqual(f.calls.map(c => c.payload.gids.length), [35, 35, 1]);
  assert.ok(f.calls.every(c => c.method === 'GetGameFriends' && c.payload.sync_flag === 1));
  assert.equal(JSON.stringify(f.logs).includes('private'), false);
  assert.equal(f.logs.at(-1)[2].result, 'partial');
  const copy = f.api.getLastQqSyncDiagnostics(); copy.batches[0].returned = 123;
  assert.equal(f.api.getLastQqSyncDiagnostics().batches[0].returned, 1);
});

test('extra server rows do not inflate requested returned counts and successful retry clears waiting', async () => {
  let empty = true;
  const f = fixture([1, 2], () => ({ game_friends: empty ? [] : [{ gid: 1 }, { gid: 2 }, { gid: 3 }] }));
  await f.run();
  f.advance(30 * 60 * 1000); empty = false;
  const result = await f.run();
  assert.equal(result.game_friends.length, 3);
  assert.equal(result.qqSyncDiagnostics.returned, 2);
  assert.equal(result.qqSyncDiagnostics.batches[0].returned, 2);
  assert.equal(result.qqSyncDiagnostics.pendingRetryCount, 0);
  assert.equal(result.qqSyncDiagnostics.partial, false);
});

test('first omission retries at 30 minutes then pauses until force, preserving candidates', async () => {
  const gids = [1, 2];
  const f = fixture(gids, () => ({ game_friends: [] }));
  assert.equal((await f.run()).qqSyncDiagnostics.missing, 2);
  assert.equal((await f.run()).qqSyncDiagnostics.attempted, 0);
  f.advance(30 * 60 * 1000 - 1);
  await f.run(); assert.equal(f.calls.length, 1);
  f.advance(1);
  const retry = await f.run();
  assert.equal(f.calls.length, 2); assert.equal(retry.qqSyncDiagnostics.pausedCount, 2);
  f.advance(24 * 60 * 60 * 1000);
  await f.run(); assert.equal(f.calls.length, 2);
  const forced = await f.run(true);
  assert.equal(f.calls.length, 3); assert.equal(forced.qqSyncDiagnostics.pendingRetryCount, 2);
  assert.equal(forced.qqSyncDiagnostics.pausedCount, 0);
  assert.deepEqual(gids, [1, 2]);
});

test('network failure neither creates missing marks nor consumes an automatic retry', async () => {
  let broken = true;
  const f = fixture([1], () => { if (broken) throw Error('请求超时 secret'); return { game_friends: [] }; });
  assert.equal((await f.run()).qqSyncDiagnostics.pendingRetryCount, 0);
  await f.run(); assert.equal(f.calls.length, 2);
  broken = false; await f.run();
  f.advance(30 * 60 * 1000); broken = true; await f.run();
  broken = false;
  assert.equal((await f.run()).qqSyncDiagnostics.pausedCount, 1);
});

test('account/current user changes and disconnect clear state and discard late missing marks', async () => {
  const f = fixture([1], () => ({ game_friends: [] }));
  await f.run(); f.env.FARM_ACCOUNT_ID = 'offline-B';
  assert.equal(f.api.getLastQqSyncDiagnostics(), null);
  await f.run(); assert.equal(f.calls.length, 2);
  f.own(999998); await f.run(); assert.equal(f.calls.length, 3);
  f.events.emit('disconnect'); assert.equal(f.api.getLastQqSyncDiagnostics(), null);
  await f.run(); assert.equal(f.calls.length, 4);
  let resolve;
  const late = fixture([1], () => new Promise(yes => { resolve = yes; }));
  const pending = late.run(); late.events.emit('disconnect');
  resolve({ game_friends: [] }); await assert.rejects(pending, /连接已变化/);
  assert.equal(late.api.getLastQqSyncDiagnostics(), null);
});

test('missing state remains bounded without deleting candidates', async () => {
  const gids = Array.from({ length: 5100 }, (_, i) => i + 1000);
  const f = fixture(gids, () => ({ game_friends: [] }));
  const reply = await f.run();
  assert.equal(reply.qqSyncDiagnostics.missing, 5100);
  assert.equal(reply.qqSyncDiagnostics.pendingRetryCount, 5000);
  assert.equal(gids.length, 5100);
});

test('SyncAll counts server categories uniquely and ordinary relationships win across batches', async () => {
  const f = fixture([], (_, batch) => batch === 1
    ? { game_friends: [{ gid: 1 }], recommended_friends: [
      { gid: 1, open_id: 'AAAAAAAA' }, { gid: 2, open_id: 'BBBBBBBB' }, { gid: 2, open_id: 'BBBBBBBB' }] }
    : { game_friends: [{ gid: 2 }], recommended_friends: [{ gid: 3, open_id: 'CCCCCCCC' }] });
  const result = await f.api.syncFriendsFromOpenIds(['AAAAAAAA', 'BBBBBBBB'], { batchSize: 1, remember: false });
  assert.equal(result.returned, 3); assert.equal(result.actualFriendCount, 2);
  assert.equal(result.recommendedCount, 1); assert.equal(result.recommended, 1);
  assert.equal(result.matched.find(friend => friend.gid === 2).recommended, undefined);
});
