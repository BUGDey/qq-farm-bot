'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const protobuf = require('protobufjs');
const { createFarmInteractionItems, requiresTargetedFarmItemUse } = require('../src/services/farm-interaction-items');
const { register } = require('../src/controllers/admin-farm-interaction-item-routes');

const root = new protobuf.Root().loadSync([
  path.join(__dirname, '../src/proto/plantpb.proto'), path.join(__dirname, '../src/proto/itempb.proto'),
], { keepCase: true });
const types = Object.fromEntries([
  ['AllLandsRequest', 'gamepb.plantpb'], ['AllLandsReply', 'gamepb.plantpb'],
  ['FarmingRequest', 'gamepb.plantpb'], ['FarmingReply', 'gamepb.plantpb'],
  ['UseRequest', 'gamepb.itempb'], ['UseReply', 'gamepb.itempb'],
].map(([name, namespace]) => [name, root.lookupType(`${namespace}.${name}`)]));
const encoded = (type, value) => ({ body: type.encode(type.fromObject(value)).finish() });

function metadata(id, targetKind, description) {
  return { id, type: 23, can_use: 1, name: `道具${id}`, interaction_type: targetKind === 'land' ? 'additemuseItem' : '', desc: description, effectDesc: '' };
}

function fixture() {
  const info = new Map([
    [5003, metadata(5003, 'land', '让自己的未成熟作物发生闪电变异')],
    [5004, metadata(5004, 'land', '使好友未成熟的作物变成雷击木')],
    [5005, metadata(5005, 'farm', '在好友农场放出一只青蛙')],
    [5006, metadata(5006, 'land', '在好友作物放出一朵乌云')],
    [6001, metadata(6001, 'farm', '在自己农场或好友农场放置烟花，只有农场主可点燃')],
    [6011, metadata(6011, 'farm', '在好友农场放出一只小兔子')],
    [6012, metadata(6012, 'farm', '在自己农场或好友农场放置一根大葱')],
    [301103, metadata(301103, 'land', '活动的灵露，可用于作物')],
    [80003, { id: 80003, type: 5, can_use: 1, interaction_type: 'fertilizer', name: '化肥' }],
    [7777, { id: 7777, type: 23, can_use: 1, desc: '放置家具', interaction_type: '' }],
  ]);
  const crop = (id, plantId = 101, extra = {}) => ({ id, unlocked: true, plant: { id: plantId, phases: [{ phase: 2 }], ...extra } });
  const state = {
    farm: { lands: [crop(1), { id: 2, unlocked: true }, { ...crop(3), unlocked: false },
      { ...crop(4), master_land_id: 1 }, { ...crop(5, 102), slave_land_ids: [7] }, crop(6, 103),
      { id: 7, unlocked: true }, crop(8, 101, { phases: [{ phase: 6 }] }), crop(9, 101, { phases: [{ phase: 7 }] })],
    farm_social_events: [{ item_id: 6011, owner_id: 456, put_time: 10, expire_at: 300 },
      { item_id: 6012, owner_id: 123, put_time: 20, expire_at: 300 }, { item_id: 6001, phase: 0 }] },
    bag: { items: [...info.keys()].map(id => ({ id, uid: String(1000000 + id), count: 2, expire_time: 200 })) },
    user: { gid: '123', name: '我' }, failUse: null, useReply: null, afterReadError: false,
  };
  const calls = [];
  let farmingCount = 0;
  const deps = {
    types, getUserState: () => state.user, getItemById: id => info.get(Number(id)), getItemImageById: id => `/item/${id}.png`,
    getServerTimeSec: () => 100, getBag: async () => { calls.push({ method: 'Bag' }); return state.bag; }, getBagItems: reply => reply.items || [],
    getPlantById: id => id === 101 ? { size: 1, rarity: 1, name: '小作物' } : id === 102 ? { size: 2, rarity: 1 } : id === 103 ? { size: 1, rarity: 4 } : null,
    getCurrentPhase: phases => phases[0],
    enterFriendFarm: async gid => { calls.push({ method: 'Enter', gid }); return { basic: { gid }, lands: state.farm.lands }; },
    leaveFriendFarm: async gid => { calls.push({ method: 'Leave', gid }); },
    sendMsgAsync: async (service, method, payload) => {
      const requestType = types[`${method}Request`];
      const request = requestType.toObject(requestType.decode(payload), { longs: String });
      calls.push({ service, method, request, payload: Buffer.from(payload) });
      if (method === 'AllLands') {
        if (farmingCount && state.afterReadError) throw new Error('read timeout');
        return encoded(types.AllLandsReply, state.farm);
      }
      if (method === 'Use') {
        if (state.failUse) throw state.failUse;
        return encoded(types.UseReply, state.useReply || { used_items: [request.item], items: [] });
      }
      if (method === 'Farming') {
        farmingCount++;
        const selected = state.partial ? request.clear_farm_social_item_ids.slice(0, 1) : request.clear_farm_social_item_ids;
        state.farm.farm_social_events = state.farm.farm_social_events.filter(event => !selected.includes(String(event.item_id)));
        return encoded(types.FarmingReply, { social_event_rewards: [{ land_id: '6011', items: [{ id: '1101', count: '30' }] }] });
      }
      assert.fail(`unexpected RPC ${method}`);
    },
  };
  return { service: createFarmInteractionItems(deps), deps, state, calls, info };
}

const writes = calls => calls.filter(call => ['Use', 'Farming'].includes(call.method));

test('overview discovers both target kinds, keeps friend-only rabbits out of self use and preserves 6001 entry', async () => {
  const { service, calls } = fixture();
  const self = await service.getFarmInteractionItems();
  assert.equal(self.hostGid, '123');
  assert.equal(self.isSelf, true);
  const byId = id => self.items.find(item => item.itemId === String(id));
  assert.equal(byId(6011).selfUsable, false);
  assert.equal(byId(6011).usable, false);
  assert.equal(byId(6012).usable, true);
  assert.equal(byId(5003).targetKind, 'land');
  assert.equal(byId(5004).usable, false);
  assert.equal(byId(6001).usable, false);
  assert.match(byId(6001).unsupportedReason, /原有烟花/);
  assert(!byId(80003));
  assert(!byId(7777));
  assert(self.lands.find(land => land.landId === '1').eligibleItemIds.includes('5003'));
  for (const id of ['2', '3', '4', '7']) assert(!self.lands.some(land => land.landId === id));
  for (const id of ['5', '6', '8', '9']) assert(!self.lands.find(land => land.landId === id).eligibleItemIds.includes('5003'));
  assert.deepEqual(self.clearableItemIds, ['6011', '6012', '6001']);
  assert.equal(writes(calls).length, 0);
  const friend = await service.getFarmInteractionItems({ gid: '456' });
  assert.equal(friend.isSelf, false);
  assert.equal(friend.items.find(item => item.itemId === '6011').usable, true);
  assert.equal(friend.items.find(item => item.itemId === '5003').usable, false);
  assert.equal(friend.active.every(event => !event.cleanable), true);
  assert.deepEqual(friend.clearableItemIds, []);
  assert.equal(calls.at(-1).request.host_gid, '456');
});

test('invalid selections, bulk counts, implicit clearing and stale stacks cannot send a write', async () => {
  const cases = [
    ['place', { itemId: 6011 }, /不支持/], ['place', { itemId: 6001 }, /原有燃放/],
    ['place', { itemId: 5003 }, /作物地/], ['place', { itemId: 6012, count: 2 }, /一个/],
    ['place', { itemId: 6012, landIds: [1, 2] }, /一块地/], ['place', { itemId: 6012, clearBefore: true }, /分开/],
    ['place', { itemId: 6012, clearItemIds: [6011] }, /分开/], ['place', { itemId: 5003, landId: [1] }, /正十进制/],
    ['place', { itemId: 5003, landId: 4 }, /不符合/], ['place', { itemId: 5003, landId: 5 }, /不符合/],
    ['place', { itemId: 5003, landId: 6 }, /不符合/], ['place', { itemId: 5003, landId: 8 }, /不符合/],
    ['place', { itemId: 6012, uid: 'not-a-uid' }, /正十进制/], ['clear', {}, /明确选择/],
    ['clear', { itemIds: [6011], gid: '456' }, /好友/], ['clear', { itemIds: [88888] }, /可清理列表/],
    ['place', { itemId: 6012, gid: 9007199254740992 }, /安全整数/],
    ['place', { itemId: 6012, gid: '9223372036854775808' }, /int64/],
    ['clear', { itemIds: [] }, /明确选择/], ['clear', { itemIds: [6011], clearItemIds: '6011' }, /数组/],
    ['all', {}, /仅支持/],
  ];
  for (const [action, input, pattern] of cases) {
    const { service, calls } = fixture();
    await assert.rejects(service.operateFarmInteractionItem(action, input), pattern);
    assert.equal(writes(calls).length, 0, JSON.stringify(input));
  }
  for (const update of [stack => { stack.expire_time = 100; }, stack => { stack.uid = '0'; }, stack => { stack.count = 0; }, stack => { stack.locked = true; }]) {
    const { service, state, calls } = fixture();
    update(state.bag.items.find(item => item.id === 6012));
    await assert.rejects(service.operateFarmInteractionItem('place', { itemId: 6012 }), /库存实例/);
    assert.equal(writes(calls).length, 0);
  }
});

test('single placement sends exact stack UID and unrounded int64 host/land target, never Farming', async () => {
  const { service, state, calls } = fixture();
  state.user.gid = '9007199254740993';
  state.farm.lands[0].id = '9007199254740995';
  state.bag.items.find(item => item.id === 5003).uid = '9223372036854775806';
  const result = await service.operateFarmInteractionItem('place', { itemId: '5003', landId: '9007199254740995' });
  assert.equal(result.confirmed, true);
  assert.equal(result.usedCount, 1);
  const [write] = writes(calls);
  assert.equal(writes(calls).length, 1);
  assert.deepEqual(write.request, { item: { id: '5003', count: '1', uid: '9223372036854775806' },
    target: { host_gid: '9007199254740993', land_ids: ['9007199254740995'], use_config_id: '0' } });
});

test('friend placement verifies farm identity and always leaves, even after a use timeout', async () => {
  const { service, state, calls } = fixture();
  state.failUse = Object.assign(new Error('请求超时: Use'), { code: 'REQUEST_TIMEOUT' });
  const result = await service.operateFarmInteractionItem('place', { itemId: 6011, gid: '456' });
  assert.equal(result.outcomeUnknown, true);
  assert.equal(result.confirmed, false);
  assert.equal(result.usedCount, 0);
  assert.equal(writes(calls).length, 1);
  assert.deepEqual(calls.map(call => call.method), ['Bag', 'Enter', 'Use', 'Leave']);
  const other = fixture();
  other.deps.enterFriendFarm = async () => ({ basic: { gid: '789' }, lands: [] });
  await assert.rejects(createFarmInteractionItems(other.deps).operateFarmInteractionItem('place', { itemId: 6011, gid: '456' }), /GID 不一致/);
  assert.equal(writes(other.calls).length, 0);
  assert.equal(other.calls.at(-1).method, 'Leave');
});

test('server limit errors are known rejections with no automatic clear/retry; empty replies stay unknown', async () => {
  const { service, state, calls } = fixture();
  state.failUse = new Error('gamepb.itempb.ItemService.Use 错误: code=1033011 互动道具同时存在数量已达上限');
  const limited = await service.operateFarmInteractionItem('place', { itemId: 6012 });
  assert.equal(limited.limitReached, true);
  assert.equal(limited.outcomeUnknown, false);
  assert.equal(limited.status, 'rejected');
  assert.equal(limited.code, '1033011');
  assert.equal(writes(calls).length, 1);
  state.failUse = null;
  state.useReply = {};
  const unknown = await service.operateFarmInteractionItem('place', { itemId: 6012 });
  assert.equal(unknown.confirmed, false);
  assert.equal(unknown.outcomeUnknown, true);
  assert.equal(unknown.status, 'unknown');
  assert.equal(writes(calls).length, 2);
});

test('clear uses only explicitly selected item IDs, one valid crop carrier, field 4 rewards and fresh confirmation', async () => {
  const { service, calls, state } = fixture();
  const result = await service.operateFarmInteractionItem('clear', { itemIds: ['6011', '6011'] });
  assert.equal(result.confirmed, true);
  assert.deepEqual(result.cleanedItemIds, ['6011']);
  assert.deepEqual(result.rewards, [{ id: '1101', count: '30', name: '道具1101' }]);
  assert.equal(writes(calls).length, 1);
  assert.deepEqual(writes(calls)[0].request, { land_ids: ['1'], host_gid: '123', host_type: 0, reason: 0, clear_farm_social_item_ids: ['6011'] });
  assert.equal(state.farm.farm_social_events.some(event => event.item_id === 6012), true);
  assert.equal(state.farm.farm_social_events.some(event => event.item_id === 6001), true);
  assert.deepEqual(calls.map(call => call.method), ['AllLands', 'Farming', 'AllLands']);
});

test('clear reports partial and failed refresh honestly and never retries', async () => {
  const first = fixture();
  first.state.partial = true;
  const result = await first.service.operateFarmInteractionItem('clear', { itemIds: [6011, 6012] });
  assert.equal(result.status, 'partial');
  assert.equal(result.confirmed, false);
  assert.equal(result.outcomeUnknown, true);
  assert.deepEqual(result.cleanedItemIds, ['6011']);
  assert.equal(writes(first.calls).length, 1);
  const second = fixture();
  second.state.afterReadError = true;
  const unknown = await second.service.operateFarmInteractionItem('clear', { itemIds: [6011] });
  assert.equal(unknown.outcomeUnknown, true);
  assert.equal(unknown.confirmed, false);
  assert.deepEqual(unknown.cleanedItemIds, []);
  assert.equal(unknown.rewards[0].count, '30');
  assert.equal(writes(second.calls).length, 1);
});

test('clear rejects burning fireworks and missing carrier crops without touching existing firework use', async () => {
  const first = fixture();
  Object.assign(first.state.farm.farm_social_events.find(event => event.item_id === 6001), { phase: 1, state_until: 101 });
  await assert.rejects(first.service.operateFarmInteractionItem('clear', { itemIds: [6001] }), /可清理列表/);
  assert.equal(writes(first.calls).length, 0);
  first.state.farm.farm_social_events.push({ item_id: 6001, phase: 0 });
  delete first.state.farm.farm_social_events[2].state_until;
  await assert.rejects(first.service.operateFarmInteractionItem('clear', { itemIds: [6001] }), /可清理列表/);
  assert.equal(writes(first.calls).length, 0);
  const second = fixture();
  second.state.farm.lands = [];
  await assert.rejects(second.service.operateFarmInteractionItem('clear', { itemIds: [6011] }), /有效作物地/);
  assert.equal(writes(second.calls).length, 0);
  assert.equal(requiresTargetedFarmItemUse(first.info.get(6001)), false);
  assert.equal(requiresTargetedFarmItemUse(first.info.get(6012)), true);
  assert.equal(requiresTargetedFarmItemUse(first.info.get(5003)), true);
  assert.equal(requiresTargetedFarmItemUse(first.info.get(80003)), false);
});

test('field 4 reward decoder is additive and preserves existing social_rewards and firework request bytes', () => {
  const value = { social_rewards: [{ land_id: '1', items: [{ id: '1001', count: '2' }] }],
    social_event_rewards: [{ land_id: '6011', items: [{ id: '1101', count: '30' }] }] };
  const reply = types.FarmingReply.decode(encoded(types.FarmingReply, value).body);
  assert.equal(String(reply.social_rewards[0].items[0].count), '2');
  assert.equal(String(reply.social_event_rewards[0].items[0].count), '30');
  const request = encoded(types.FarmingRequest, { host_gid: 123, host_type: 0, reason: 0, clear_farm_social_item_ids: [6001] }).body;
  assert.equal(request.toString('hex'), '107b180020002a02f12e');
});

function routeFixture() {
  const routes = new Map();
  const calls = [];
  let allowed = true;
  let actingId = 'owned-account';
  let providerError = null;
  register({ app: { get: (path, handler) => routes.set(`GET ${path}`, handler), post: (path, handler) => routes.set(`POST ${path}`, handler) },
    getProvider: () => ({ getFarmInteractionItems: async (...args) => { calls.push(['get', ...args]); return { hostGid: '123' }; },
      operateFarmInteractionItem: async (...args) => { calls.push(['operate', ...args]); if (providerError) throw providerError; return { confirmed: false, outcomeUnknown: true }; } }),
    helpers: { getAccountIdFromRequest: () => actingId, canAccessAccount: () => allowed,
      sendProviderError: (res, error) => res.status(500).json({ ok: false, error: error.message }) } });
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.payload = value; return this; } };
  return { routes, calls, res, deny: () => { allowed = false; }, noAccount: () => { actingId = ''; }, fail: error => { providerError = error; } };
}

test('all routes isolate acting account and ignore body account IDs; unknown results are returned without retry', async () => {
  for (const method of ['GET /api/farm-items', 'POST /api/farm-items/:action']) {
    const f = routeFixture(); f.deny();
    await f.routes.get(method)({ params: { action: 'place' }, body: { accountId: 'victim', itemId: 6012 } }, f.res);
    assert.equal(f.res.statusCode, 403);
    assert.equal(f.calls.length, 0);
    const missing = routeFixture(); missing.noAccount();
    await missing.routes.get(method)({}, missing.res);
    assert.equal(missing.res.statusCode, 400);
    assert.equal(missing.calls.length, 0);
  }
  const f = routeFixture();
  await f.routes.get('GET /api/farm-items')({ query: { gid: '456', accountId: 'victim' } }, f.res);
  assert.deepEqual(f.calls[0], ['get', 'owned-account', { gid: '456' }]);
  await f.routes.get('POST /api/farm-items/:action')({ params: { action: 'clear' }, body: { accountId: 'victim', gid: '123', itemIds: ['6011'] } }, f.res);
  assert.deepEqual(f.calls[1], ['operate', 'owned-account', 'clear', { gid: '123', itemIds: ['6011'], clearItemIds: undefined }]);
  assert.equal(f.res.payload.ok, true);
  assert.equal(f.res.payload.data.outcomeUnknown, true);
  assert.equal(f.calls.length, 2);
});

test('route input errors stay business errors after worker string-only serialization', async () => {
  const f = routeFixture();
  f.fail(new Error('农场道具：没有可用库存'));
  await f.routes.get('POST /api/farm-items/:action')({ params: { action: 'place' }, body: { itemId: '6012' } }, f.res);
  assert.equal(f.res.statusCode, 400);
  assert.equal(f.res.payload.ok, false);
  assert.equal(f.res.payload.code, 'FARM_ITEM_VALIDATION');
  const other = routeFixture();
  await other.routes.get('POST /api/farm-items/:action')({ params: { action: 'all' } }, other.res);
  assert.equal(other.res.statusCode, 400);
  assert.equal(other.calls.length, 0);
});
