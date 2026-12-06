'use strict';

// Manual-only adapter. The worker owns the account mutex and farm scene lease.
// There is deliberately no retry, implicit clear, or bulk item-use path here.
const Long = require('long');
const MAX_INT64 = 9223372036854775807n;
const FIREWORK_ITEM_ID = 6001;
const SELF_LAND_ITEM_IDS = new Set([5003, 301103]);
const KNOWN_FRIEND_LAND_ITEM_IDS = new Set([301101, 301102, 301103]);

function validation(message) {
  return Object.assign(new Error(`农场道具：${message}`), { code: 'FARM_ITEM_VALIDATION' });
}

function decimal(value, field, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return '';
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw validation(`${field} 必须是安全整数或十进制字符串`);
  if (!['string', 'number', 'bigint'].includes(typeof value) && !Long.isLong(value)) throw validation(`${field} 必须是正十进制整数`);
  const text = String(value).trim();
  if (!/^[1-9]\d*$/.test(text) || text.length > 19 || BigInt(text) > MAX_INT64) throw validation(`${field} 必须是 int64 范围内的正十进制整数`);
  return text;
}

function numericId(value, field) {
  const id = Number(decimal(value, field));
  if (!Number.isSafeInteger(id)) throw validation(`${field} 超出可处理范围`);
  return id;
}

function storedDecimal(value) {
  try { return decimal(value, '服务端标识'); } catch { return ''; }
}

function countOf(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function itemText(info) {
  return `${String(info?.desc || '')} ${String(info?.effectDesc || '')}`;
}

function isLandInteractionItemMetadata(info) {
  return !!info && Number(info.type) === 23 && Number(info.can_use) > 0
    && String(info.interaction_type || '').trim().toLowerCase() === 'additemuseitem';
}

function isFarmPlacementItemMetadata(info) {
  return !!info && Number(info.type) === 23 && Number(info.can_use) > 0
    && !String(info.interaction_type || '').trim() && /放置|放出/.test(itemText(info)) && /农场/.test(itemText(info));
}

// The generic bag endpoint must not bypass target / count / freshness checks.
// 6001 keeps the existing warehouse placement-and-ignition implementation.
function requiresTargetedFarmItemUse(info) {
  return Number(info?.id) !== FIREWORK_ITEM_ID
    && (isLandInteractionItemMetadata(info) || isFarmPlacementItemMetadata(info));
}

function describeMetadata(info) {
  const land = isLandInteractionItemMetadata(info);
  const farm = isFarmPlacementItemMetadata(info);
  if (!land && !farm) return null;
  const itemId = Number(info.id);
  const text = itemText(info);
  return {
    targetKind: land ? 'land' : 'farm',
    selfUsable: land ? SELF_LAND_ITEM_IDS.has(itemId) : /(?:自己|我)(?:的)?农场/.test(text),
    friendUsable: land ? KNOWN_FRIEND_LAND_ITEM_IDS.has(itemId) || /好友|他人/.test(text) : /好友|他人/.test(text),
  };
}

function normalizeClearItemIds(input) {
  const source = input.itemIds ?? input.clearItemIds;
  if (!Array.isArray(source) || source.length === 0 || source.length > 48) throw validation('请明确选择 1 至 48 种已放置道具，不能省略清理范围');
  const ids = [...new Set(source.map(id => String(numericId(id, 'itemIds'))))];
  if (input.itemIds !== undefined && input.clearItemIds !== undefined) {
    if (!Array.isArray(input.clearItemIds)) throw validation('clearItemIds 必须是明确选择的道具数组');
    const alias = [...new Set(input.clearItemIds.map(id => String(numericId(id, 'clearItemIds'))))];
    if (alias.length !== ids.length || alias.some(id => !ids.includes(id))) throw validation('清理道具范围不一致');
  }
  return ids;
}

function createFarmInteractionItems(deps) {
  const { sendMsgAsync, types, getUserState, getBag, getBagItems, getItemById, getItemImageById,
    getPlantById, getCurrentPhase, getServerTimeSec, enterFriendFarm, leaveFriendFarm } = deps;

  function host(input) {
    const state = getUserState();
    const ownGid = decimal(state?.gid, '当前账号 GID');
    const hostGid = decimal(input.gid, 'gid', true) || ownGid;
    return { hostGid, isSelf: hostGid === ownGid, ownerName: hostGid === ownGid ? String(state.name || state.nickname || '') : '' };
  }

  function prepare(requestType, value) {
    if (!requestType) throw validation('当前协议尚未加载，请稍后刷新');
    // fromObject converts decimal int64 strings without passing through Number.
    return requestType.encode(requestType.fromObject(value)).finish();
  }

  async function request(service, method, requestType, replyType, value) {
    const payload = prepare(requestType, value);
    const { body } = await sendMsgAsync(service, method, payload);
    return replyType.decode(body);
  }

  function allLands(target) {
    return request('gamepb.plantpb.PlantService', 'AllLands', types.AllLandsRequest, types.AllLandsReply,
      target.isSelf ? {} : { host_gid: target.hostGid });
  }

  function eligibleStacks(bag, itemId, uid = '') {
    const now = getServerTimeSec();
    return getBagItems(bag).filter(stack => String(stack?.id) === String(itemId)
      && countOf(stack.count) > 0 && storedDecimal(stack.uid) && !stack.locked
      && (!uid || storedDecimal(stack.uid) === uid)
      && (!(Number(stack.expire_time) > 0) || Number(stack.expire_time) > now))
      .sort((left, right) => (Number(left.expire_time) || Number.MAX_SAFE_INTEGER) - (Number(right.expire_time) || Number.MAX_SAFE_INTEGER));
  }

  function landRows(lands) {
    const source = Array.isArray(lands) ? lands : [];
    // A slave may not repeat master_land_id; use both directions of ownership.
    const slaves = new Set(source.flatMap(land => Array.isArray(land.slave_land_ids) ? land.slave_land_ids.map(String) : []));
    return source.filter(land => land?.unlocked && storedDecimal(land.id) && !slaves.has(String(land.id))
      && (!storedDecimal(land.master_land_id) || String(land.master_land_id) === String(land.id))
      && Array.isArray(land.plant?.phases) && land.plant.phases.length > 0)
      .map(land => {
        const plantId = numericId(land.plant.id, '作物 ID');
        const phase = Number(getCurrentPhase(land.plant.phases, false, '', plantId)?.phase) || 0;
        return { landId: String(land.id), plantId: String(land.plant.id), name: String(land.plant.name || getPlantById(plantId)?.name || ''),
          phase, eligibleItemIds: [], raw: land, config: getPlantById(plantId) };
      });
  }

  function canUseLand(itemId, row) {
    if (row.phase < 1 || row.phase > 6) return false;
    const plant = row.raw.plant;
    const effects = Array.isArray(plant.social_items) ? plant.social_items : [];
    if (effects.some(effect => String(effect.item_id) === String(itemId))) return false;
    const mutants = [...(plant.mutant_config_ids || []), ...plant.phases.flatMap(phase => (phase.mutants || []).map(entry => entry.mutant_config_id))].map(String);
    if (itemId === 5003) {
      // Unknown crop metadata cannot prove a 1x1, non-Tiangong target.
      return !!row.config && Number(row.config.size) === 1 && row.phase >= 2 && row.phase <= 5
        && ![4, 5].includes(Number(row.config.rarity)) && !mutants.includes('12')
        && !(row.raw.slave_land_ids || []).length && Math.max(1, Number(row.raw.land_size) || 1) === 1;
    }
    if (itemId === 5004) return !!row.config && row.phase >= 2 && row.phase <= 5 && ![4, 5].includes(Number(row.config.rarity));
    if ([5006, 301101, 301102, 301103].includes(itemId)) {
      if (itemId === 301103 && (Number(plant.field_40?.value_2) > 0 || mutants.includes('13'))) return false;
      return row.phase <= 5;
    }
    return true; // Additional per-item conditions remain server-validated.
  }

  function activeEvents(reply, target) {
    const now = getServerTimeSec();
    return (Array.isArray(reply.farm_social_events) ? reply.farm_social_events : []).map(event => {
      const itemId = storedDecimal(event.item_id);
      if (!itemId) return null;
      const info = getItemById(Number(itemId));
      const expired = Number(event.expire_at) > 0 && Number(event.expire_at) <= now;
      const burning = Number(itemId) === FIREWORK_ITEM_ID && Number(event.phase) === 1
        && (!(Number(event.state_until) > 0) || Number(event.state_until) > now);
      const supported = isFarmPlacementItemMetadata(info);
      const cleanable = target.isSelf && supported && !expired && !burning;
      return { itemId, itemName: String(info?.name || `道具${itemId}`), image: getItemImageById(Number(itemId)) || '',
        visitorGid: storedDecimal(event.owner_id) || '0', occurredAt: String(event.put_time || 0), expiresAt: String(event.expire_at || 0),
        phase: Number(event.phase) || 0, stateAt: String(event.state_at || 0), stateUntil: String(event.state_until || 0), cleanable,
        reason: !target.isSelf ? '好友农场只能由农场主本人清理' : !supported ? '当前物品配置尚无可清理依据' : expired ? '事件已过期，请刷新核实' : burning ? '烟花燃放中，请等待结束' : '' };
    }).filter(Boolean);
  }

  function overview(target, bag, farm) {
    const rows = landRows(farm.lands);
    const items = [];
    const ids = new Set(getBagItems(bag).filter(item => countOf(item?.count) > 0).map(item => String(item.id)));
    for (const value of ids) {
      const itemId = Number(value);
      if (!Number.isSafeInteger(itemId) || itemId <= 0) continue;
      const info = getItemById(itemId);
      const metadata = describeMetadata(info);
      if (!metadata) continue;
      const stacks = eligibleStacks(bag, itemId);
      const count = stacks.reduce((sum, item) => sum + countOf(item.count), 0);
      const targetAllowed = target.isSelf ? metadata.selfUsable : metadata.friendUsable;
      const eligible = metadata.targetKind === 'land' ? rows.filter(row => canUseLand(itemId, row)) : [];
      let unsupportedReason = '';
      if (itemId === FIREWORK_ITEM_ID) unsupportedReason = '请使用原有烟花燃放入口（保留放置后点燃与续接行为）';
      else if (!targetAllowed) unsupportedReason = target.isSelf ? '该道具没有自用依据，请选择适用的好友农场' : '该道具没有好友农场使用依据';
      else if (!count) unsupportedReason = '没有未过期且可用的库存实例';
      else if (metadata.targetKind === 'land' && eligible.length === 0) unsupportedReason = '当前没有符合条件的作物地';
      const usable = !unsupportedReason;
      if (usable) for (const row of eligible) row.eligibleItemIds.push(String(itemId));
      items.push({ itemId: String(itemId), name: String(info.name || `道具${itemId}`), image: getItemImageById(itemId) || '',
        description: String(info.desc || info.effectDesc || ''), ...metadata, count, usable, unsupportedReason,
        nearestExpireTime: stacks.map(stack => Number(stack.expire_time) || 0).filter(time => time > 0).sort((a, b) => a - b)[0] || 0 });
    }
    const active = activeEvents(farm, target);
    return { ...target, items, active, lands: rows.map(({ raw, config, ...row }) => row),
      clearableItemIds: [...new Set(active.filter(event => event.cleanable).map(event => event.itemId))],
      limits: { maxCountPerAction: 1, maxLandIds: 1, friendClearAllowed: false, automaticClear: false }, serverValidationRequired: true };
  }

  async function getFarmInteractionItems(input = {}) {
    const target = host(input);
    const bag = await getBag();
    const farm = await allLands(target);
    return overview(target, bag, farm);
  }

  function baseResult(action, target) {
    return { action, hostGid: target.hostGid, usedCount: 0, cleanedItemIds: [], rewards: [], confirmed: false,
      outcomeUnknown: false, limitReached: false, status: 'unknown', refreshRequired: true };
  }

  function rewards(items) {
    return (Array.isArray(items) ? items : []).filter(item => storedDecimal(item?.id) && countOf(item.count)).map(item => ({
      id: String(item.id), count: String(item.count), name: String(getItemById(Number(item.id))?.name || `道具${item.id}`) }));
  }

  function failedWrite(result, error) {
    const code = String(error?.message || '').match(/\bcode=(\d+)\b/)?.[1]
      || (/^[1-9]\d*$/.test(String(error?.code || '')) ? String(error.code) : '');
    const limitReached = ['1033011', '1003008'].includes(code);
    return { ...result, code: code || 'FARM_ITEM_OUTCOME_UNKNOWN', limitReached,
      outcomeUnknown: !code, status: code ? 'rejected' : 'unknown',
      message: limitReached ? '同类互动道具已达在场上限，请先由农场主明确选择要清理的道具；本次没有自动清理或重试'
        : code ? `服务器拒绝本次操作：${String(error.message || code)}` : '本次请求的结果未确认，可能已经生效；请刷新核实，不要直接重复操作' };
  }

  async function place(input, target) {
    const itemId = numericId(input.itemId, 'itemId');
    if (itemId === FIREWORK_ITEM_ID) throw validation('烟花 6001 请使用原有燃放入口');
    if (input.count !== undefined && String(input.count) !== '1') throw validation('每次只能使用一个道具');
    if (input.landIds !== undefined) throw validation('每次只能明确选择一块地，请使用 landId');
    if (input.clearBefore || input.clearItemIds !== undefined || input.itemIds !== undefined) throw validation('放置和清理必须分开操作');
    const info = getItemById(itemId);
    const metadata = describeMetadata(info);
    if (!metadata || !(target.isSelf ? metadata.selfUsable : metadata.friendUsable)) throw validation('该道具不支持所选农场');
    const landId = decimal(input.landId, 'landId', true);
    if (metadata.targetKind === 'land' && !landId) throw validation('请选择一块有效作物地');
    if (metadata.targetKind === 'farm' && landId) throw validation('农场级道具不需要指定地块');
    const uid = decimal(input.uid, 'uid', true);
    // Check the exact stack again immediately before use; an earlier UI snapshot is not authority.
    const stack = eligibleStacks(await getBag(), itemId, uid)[0];
    if (!stack) throw validation('没有匹配的未过期库存实例，请刷新背包');
    let entered = false;
    let result = { ...baseResult('place', target), itemId: String(itemId), ...(landId ? { landId } : {}) };
    try {
      let farm;
      if (!target.isSelf) {
        if (!enterFriendFarm || !leaveFriendFarm) throw validation('当前好友访问协议不可用');
        farm = await enterFriendFarm(target.hostGid);
        entered = true;
        if (storedDecimal(farm.basic?.gid) !== target.hostGid) throw validation('进入的好友农场与所选 GID 不一致');
      } else {
        farm = await allLands(target);
      }
      if (metadata.targetKind === 'land') {
        const row = landRows(farm.lands).find(row => row.landId === landId);
        if (!row || !canUseLand(itemId, row)) throw validation('该地块当前不符合道具条件，请刷新后重新选择');
      }
      const payload = prepare(types.UseRequest, { item: { id: String(itemId), count: '1', uid: String(stack.uid) },
        target: { host_gid: target.hostGid, ...(landId ? { land_ids: [landId] } : {}), use_config_id: '0' } });
      try {
        const { body } = await sendMsgAsync('gamepb.itempb.ItemService', 'Use', payload);
        const reply = types.UseReply.decode(body);
        const used = (reply.used_items || []).filter(item => String(item.id) === String(itemId)
          && (!storedDecimal(item.uid) || String(item.uid) === String(stack.uid))).reduce((sum, item) => sum + countOf(item.count), 0);
        result = { ...result, usedCount: used, rewards: rewards(reply.items), confirmed: used === 1,
          outcomeUnknown: used !== 1, status: used === 1 ? 'success' : used > 0 ? 'partial' : 'unknown',
          message: used === 1 ? '已确认使用一个道具，请刷新查看农场' : '回包未确认本次准确消耗，可能已经生效；请刷新核实，不要直接重复操作' };
      } catch (error) { result = failedWrite(result, error); }
    } finally {
      if (entered) {
        try { await leaveFriendFarm(target.hostGid); }
        catch { result.visitCleanupFailed = true; } // Do not turn a confirmed Use into a retry prompt.
      }
    }
    return result;
  }

  async function clear(input, target) {
    if (!target.isSelf) throw validation('不能替好友清理农场道具，只能由农场主本人操作');
    const itemIds = normalizeClearItemIds(input);
    const before = await allLands(target);
    const active = activeEvents(before, target);
    if (itemIds.some(id => {
      const selected = active.filter(event => event.itemId === id);
      return selected.length === 0 || selected.some(event => !event.cleanable);
    })) throw validation('所选道具不在可清理列表中，请刷新后重新选择');
    // Farming also waters/weeds the carrier crop. Limit that side effect to one valid master plot.
    const carrier = landRows(before.lands).find(row => row.phase >= 1 && row.phase <= 6);
    if (!carrier) throw validation('没有可携带清理请求的有效作物地，暂不能清理');
    const payload = prepare(types.FarmingRequest, { host_gid: target.hostGid, host_type: 0, reason: 0,
      land_ids: [carrier.landId], clear_farm_social_item_ids: itemIds });
    let result = { ...baseResult('clear', target), requestedItemIds: itemIds, landId: carrier.landId };
    try {
      const { body } = await sendMsgAsync('gamepb.plantpb.PlantService', 'Farming', payload);
      const reply = types.FarmingReply.decode(body);
      result.rewards = rewards((reply.social_event_rewards || []).flatMap(event => event.items || []));
    } catch (error) { return failedWrite(result, error); }
    try {
      const after = activeEvents(await allLands(target), target);
      // Do not claim all requested types were cleared from a successful RPC alone.
      result.cleanedItemIds = itemIds.filter(id => !after.some(event => event.itemId === id)
        || (id === String(FIREWORK_ITEM_ID) && after.some(event => event.itemId === id && event.phase === 1)
          && !active.some(event => event.itemId === id && event.phase === 1)));
      result.confirmed = result.cleanedItemIds.length === itemIds.length;
      result.outcomeUnknown = !result.confirmed;
      result.status = result.confirmed ? 'success' : result.cleanedItemIds.length ? 'partial' : 'unknown';
      result.message = result.confirmed ? '已确认处理所选道具' : result.cleanedItemIds.length
        ? '仅部分所选道具已确认处理；其余结果未确认，请刷新核实后再操作' : '请求已返回，但所选道具状态仍未确认；请刷新核实，不要直接重复操作';
    } catch {
      result.outcomeUnknown = true;
      result.message = '清理请求已返回，但重新查询失败；结果未确认，请刷新核实，不要直接重复操作';
    }
    return result;
  }

  async function operateFarmInteractionItem(action, input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw validation('操作参数必须是对象');
    if (!['place', 'clear'].includes(action)) throw validation('仅支持 place 或 clear 手动操作');
    const target = host(input);
    return action === 'place' ? place(input, target) : clear(input, target);
  }

  return { getFarmInteractionItems, operateFarmInteractionItem };
}

let service;
function defaultService() {
  if (!service) {
    const config = require('../config/gameConfig');
    const network = require('../utils/network');
    const warehouse = require('./warehouse');
    const friend = require('./friend-api');
    service = createFarmInteractionItems({ ...config, ...network, ...warehouse,
      ...require('./farm-land-analyzer'), ...require('../utils/utils'), types: require('../utils/proto').types,
      enterFriendFarm: friend.enterFriendFarm, leaveFriendFarm: friend.leaveFriendFarm });
  }
  return service;
}

module.exports = {
  createFarmInteractionItems, isLandInteractionItemMetadata, isFarmPlacementItemMetadata, requiresTargetedFarmItemUse,
  getFarmInteractionItems: (input = {}) => defaultService().getFarmInteractionItems(input),
  operateFarmInteractionItem: (action, input = {}) => defaultService().operateFarmInteractionItem(action, input),
};
