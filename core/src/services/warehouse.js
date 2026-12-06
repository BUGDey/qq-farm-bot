/**
 * 仓库服务 - 背包管理、果实出售、化肥使用
 *
 * 功能：
 * - 获取背包/背包详情
 * - 批量/单个出售作物果实
 * - 使用物品
 * - 自动使用化肥礼包
 * - 化肥容器时间计算
 */
const {
  getFruitName,
  getPlantByFruitId,
  getPlantBySeedId,
  getItemById,
  getItemImageById,
  getSeedLevel,
  getSeedImageBySeedId,
  isSeedItem,
} = require('../config/gameConfig');
const { isAutomationOn, getSellFruitExcludes } = require('../models/store');
const { sendMsgAsync, networkEvents, getUserState } = require('../utils/network');
const { types } = require('../utils/proto');
const { toLong, toNum, log, logWarn, sleep, getServerTimeSec } = require('../utils/utils');
const { FIREWORK_ITEM_ID, createFireworkUse } = require('./firework-use');
const { evaluateSellCondition } = require('../config/sell-conditions');
const { compareBagSeedGameOrder } = require('../utils/bag-seed-order');
const { updateStatusGold } = require('./status');
const { observeBalance } = require('../utils/balance-observation');

// ItemInfo.json 里没有登记、但牧场配置里存在的物品（例如 1008 松果、101624 故友重逢礼包）。
// 这类物品原本会退化成「物品1008」这样的占位名，这里按 id 回落到 MCItemInfo 的 name/type。
const ranchItemInfoMap = new Map(
  require('../gameConfig/RanchConfig.json').MCItemInfo.map(row => [String(row.id), row]),
);

/** 物品名称：ItemInfo 优先，缺失时回落到牧场 MCItemInfo；仍未命中返回空串。 */
function resolveItemName(itemId) {
  const id = Number(itemId) || 0;
  if (id <= 0) return '';
  const name = getItemById(id)?.name;
  if (name) return String(name);
  const ranchRow = ranchItemInfoMap.get(String(id));
  return ranchRow && ranchRow.name ? String(ranchRow.name) : '';
}

/** 物品类型：ItemInfo 优先，缺失时回落到牧场 MCItemInfo。 */
function resolveItemType(itemId) {
  const id = Number(itemId) || 0;
  if (id <= 0) return 0;
  const info = getItemById(id);
  if (info) return Number(info.type) || 0;
  const ranchRow = ranchItemInfoMap.get(String(id));
  return ranchRow ? Number(ranchRow.type) || 0 : 0;
}

// ---- 常量 ----

// 批量出售大小
const SELL_BATCH_SIZE = 15;

// 化肥容器上限（小时）
const FERTILIZER_CONTAINER_LIMIT_HOURS = 990;

// 容器物品 ID
const NORMAL_CONTAINER_ID = 1011;
const ORGANIC_CONTAINER_ID = 1012;

// 化肥相关物品 ID 集合
const FERTILIZER_RELATED_IDS = new Set([
  100003, 100004, 100005, 100006, 100007, 100008, 100009, 100010, 100011, 100012,
]);

// 普通化肥每小时提供时间（按物品 ID）
// 79873→1h, 80514→4h, 80003→8h, 80132→12h
const NORMAL_FERTILIZER_ITEM_HOURS = new Map([
  [79873, 1],
  [80514, 4],
  [80003, 8],
  [80132, 12],
]);

// 有机化肥每小时提供时间（按物品 ID）
// 80011→1h, 80012→4h, 80013→8h, 80014→12h
const ORGANIC_FERTILIZER_ITEM_HOURS = new Map([
  [80011, 1],
  [80012, 4],
  [80013, 8],
  [80014, 12],
]);

// ---- 状态追踪 ----

let fertilizerGiftDoneDateKey = '';
let fertilizerGiftLastOpenAt = 0;

// ---- 日期工具 ----

function getDateKey() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// ---- RPC 调用 ----

// 仅明确选择合并的只读请求共享在途读取，不缓存已完成的结果。
let pendingBagRead = null;

async function getBag(options = {}) {
  const state = getUserState();
  const gid = state?.gid;
  const observation = state?.balanceObservedAt;
  const coalesce = options?.coalesce === true && options?.fresh !== true && !!gid;
  if (coalesce && pendingBagRead?.state === state && pendingBagRead.gid === gid
      && pendingBagRead.observation === observation) {
    return pendingBagRead.request;
  }

  const request = readBag(state, gid, observation);
  if (!coalesce) return request;

  const pending = { state, gid, observation, request };
  pendingBagRead = pending;
  try {
    return await request;
  } finally {
    if (pendingBagRead === pending) pendingBagRead = null;
  }
}

async function readBag(state, gid, observation) {
  const requestedAt = Date.now();
  const request = types.BagRequest.encode(types.BagRequest.create({})).finish();
  const { body } = await sendMsgAsync('gamepb.itempb.ItemService', 'Bag', request);
  const reply = types.BagReply.decode(body);
  if (gid && state === getUserState() && state.gid === gid && state.balanceObservedAt === observation) {
    for (const item of getBagItems(reply)) {
      const key = ({ 1: 'gold', 1001: 'gold', 1002: 'coupon', 1005: 'goldBean' })[String(item.id)];
      // 不覆盖在 Bag 请求期间已到达的更近推送，也不把未下发资产当作零。
      if (key && Object.hasOwn(item, 'count') && !(state.balanceObservedAt?.[key] > requestedAt)) {
        observeBalance(state, key, item.count);
      }
    }
  }
  return reply;
}

function toSellItem(raw) {
  const id = toNum(raw && raw.id);
  const count = toNum(raw && raw.count);
  const uid = toNum(raw && raw.uid);
  const item = { id: toLong(id), count: toLong(count) };
  if (uid > 0) item.uid = toLong(uid);
  return item;
}

async function sellItems(items) {
  const request = types.SellRequest.encode(
    types.SellRequest.create({ items: items.map(toSellItem) })
  ).finish();
  const { body } = await sendMsgAsync('gamepb.itempb.ItemService', 'Sell', request);
  return types.SellReply.decode(body);
}

/**
 * 使用背包物品。官方请求要求携带物品 UID；未显式传入时从背包查找。
 */
function assertGeneralItemUse(itemId) {
  const { requiresTargetedFarmItemUse } = require('./farm-interaction-items');
  if (requiresTargetedFarmItemUse(getItemById(toNum(itemId)))) {
    throw Object.assign(new Error('此农场道具需要明确选择目标，请在农场道具面板中操作'), {
      code: 'FARM_ITEM_VALIDATION', outcomeUnknown: false,
    });
  }
}

async function useItem(itemId, count = 1, uid = 0) {
  assertGeneralItemUse(itemId);
  if (toNum(itemId) === FIREWORK_ITEM_ID) return useFirework(count, uid);
  return describeUseReply(await useBagItem(itemId, count, uid));
}

/** 给使用回包补上物品名称，便于前端直接展示「获得：X ×N」 */
function describeUseReply(reply) {
  const items = Array.isArray(reply && reply.items) ? reply.items : [];
  return {
    ...reply,
    rewards: items.map((item) => ({
      id: toNum(item.id),
      count: String(item.count),
      name: resolveItemName(toNum(item.id)) || `物品${item.id}`,
    })),
  };
}

const useFirework = createFireworkUse({
  now: getServerTimeSec,
  getFarm: async () => {
    const request = types.AllLandsRequest.encode(types.AllLandsRequest.create({})).finish();
    const { body } = await sendMsgAsync('gamepb.plantpb.PlantService', 'AllLands', request);
    return types.AllLandsReply.decode(body);
  },
  place: uid => useBagItem(FIREWORK_ITEM_ID, 1, uid, {
    host_gid: toLong(getUserState().gid), use_config_id: 0,
  }),
  ignite: async () => {
    const request = types.FarmingRequest.encode(types.FarmingRequest.create({
      host_gid: toLong(getUserState().gid), host_type: 0, reason: 0,
      clear_farm_social_item_ids: [toLong(FIREWORK_ITEM_ID)],
    })).finish();
    const { body } = await sendMsgAsync('gamepb.plantpb.PlantService', 'Farming', request);
    return types.FarmingReply.decode(body);
  },
});

async function useBagItem(itemId, count, uid, target) {
  let itemUid = toNum(uid);
  if (itemUid <= 0) {
    const bag = await getBag();
    const bagItem = getBagItems(bag).find((item) =>
      toNum(item && item.id) === toNum(itemId) && toNum(item && item.count) > 0
    );
    itemUid = toNum(bagItem && bagItem.uid);
  }

  const request = types.UseRequest.encode(
    types.UseRequest.create({
      item: {
        id: toLong(itemId),
        count: toLong(count),
        uid: toLong(itemUid),
      },
      ...(target ? { target } : {}),
    })
  ).finish();
  const { body } = await sendMsgAsync('gamepb.itempb.ItemService', 'Use', request);
  return types.UseReply.decode(body);
}

async function batchUseItems(entries) {
  // Validate the entire batch before encoding or dispatching any item use.
  for (const entry of entries || []) assertGeneralItemUse(entry.itemId);
  const items = (entries || []).map((e) => ({
    id: toLong(e.itemId),
    count: toLong(e.count || 1),
    uid: toLong(e.uid || 0),
  }));

  const request = types.BatchUseRequest.encode(
    types.BatchUseRequest.create({ items })
  ).finish();

  const { body } = await sendMsgAsync('gamepb.itempb.ItemService', 'BatchUse', request);
  return describeUseReply(types.BatchUseReply.decode(body));
}

// ---- 数据解析 ----

// 牧草（7001）是牧场牧草机的口粮，虽然能在农场种植，但不属于「可出售果实」。
// 目前它既不在 Plant.json 的 fruit 列表里（果实 id 从 40001 起）、sells 也是 null，
// 所以本来就卖不掉；这里再显式拦一道，避免以后配置变动后自动出售把它清空。
const RANCH_GRASS_ITEM_ID = 7001;

function isFruitItemId(id) {
  return !!getPlantByFruitId(Number(id));
}

/**
 * 从背包回复中提取物品列表
 */
function getBagItems(reply) {
  if (reply && reply.item_bag && reply.item_bag.items && reply.item_bag.items.length) {
    return reply.item_bag.items;
  }
  return reply && reply.items ? reply.items : [];
}

/**
 * 判断是否为化肥相关物品
 */
function isFertilizerRelatedItemId(itemId) {
  const id = Number(itemId) || 0;
  if (id <= 0) return false;
  if (id === 1001 || id === 1002) return false;
  if (FERTILIZER_RELATED_IDS.has(id)) return true;

  const info = getItemById(id);
  if (!info || typeof info !== 'object') return false;
  const interactionType = String(info.interaction_type || '').toLowerCase();
  return interactionType === 'fertilizer' || interactionType === 'fertilizerpro';
}

/**
 * 从背包物品中收集化肥类物品的使用负载
 */
function collectFertilizerUsePayload(items) {
  const map = new Map();
  for (const item of items || []) {
    const id = toNum(item && item.id);
    const count = Math.max(0, toNum(item && item.count));
    if (id <= 0 || count <= 0) continue;
    if (!isFertilizerRelatedItemId(id)) continue;
    map.set(id, (map.get(id) || 0) + count);
  }
  return Array.from(map.entries()).map(([id, count]) => ({ id, count }));
}

/**
 * 从背包物品计算化肥容器剩余时间（小时）
 */
function getContainerHoursFromBagItems(items) {
  let normal = 0;
  let organic = 0;

  for (const item of items || []) {
    const id = toNum(item && item.id);
    const count = Math.max(0, toNum(item && item.count));
    if (id === NORMAL_CONTAINER_ID) normal = count;
    if (id === ORGANIC_CONTAINER_ID) organic = count;
  }

  // 容器值存储为秒，转换为小时
  return {
    normal: normal / 3600,
    organic: organic / 3600,
  };
}

/**
 * 获取化肥物品类型和每小时提供时间
 */
function getFertilizerItemTypeAndHours(itemId) {
  const id = Number(itemId) || 0;

  if (NORMAL_FERTILIZER_ITEM_HOURS.has(id)) {
    return { type: 'normal', perItemHours: NORMAL_FERTILIZER_ITEM_HOURS.get(id) };
  }
  if (ORGANIC_FERTILIZER_ITEM_HOURS.has(id)) {
    return { type: 'organic', perItemHours: ORGANIC_FERTILIZER_ITEM_HOURS.get(id) };
  }

  const info = getItemById(id) || {};
  const interactionType = String(info.interaction_type || '').toLowerCase();

  if (interactionType === 'fertilizer') return { type: 'normal', perItemHours: 1 };
  if (interactionType === 'fertilizerpro') return { type: 'organic', perItemHours: 1 };

  return { type: 'other', perItemHours: 0 };
}

/**
 * 判断是否为容器已满错误
 */
function isFertilizerContainerFullError(err) {
  const msg = String(err && err.message || '');
  return (
    msg.includes('code=1003002') ||
    msg.includes('普通化肥容器已达到上限') ||
    msg.includes('普通化肥容器已满') ||
    msg.includes('有机化肥容器已达到上限') ||
    msg.includes('有机化肥容器已满')
  );
}

// ---- 自动使用化肥 ----

async function autoOpenFertilizerGiftPacks() {
  try {
    const bag = await getBag();
    const items = getBagItems(bag);
    const payloads = collectFertilizerUsePayload(items);

    if (payloads.length <= 0) return 0;

    const containerHours = getContainerHoursFromBagItems(items);
    let totalUsed = 0;
    const usedLabels = [];

    for (const payload of payloads) {
      const itemId = Number(payload.id) || 0;
      let count = Math.max(0, Number(payload.count) || 0);
      const { type, perItemHours } = getFertilizerItemTypeAndHours(itemId);

      // 自适应调整使用量（不超过容器上限）
      if (type === 'normal' || type === 'organic') {
        const current = type === 'normal' ? containerHours.normal : containerHours.organic;
        if (current >= FERTILIZER_CONTAINER_LIMIT_HOURS) continue;

        if (perItemHours > 0) {
          const maxNeeded = Math.max(0, FERTILIZER_CONTAINER_LIMIT_HOURS - current);
          const maxByHours = Math.floor(maxNeeded / perItemHours);
          count = Math.max(0, Math.min(count, maxByHours));
          if (count <= 0) continue;
        }
      }

      const info = getItemById(itemId);
      const label = info && info.name ? String(info.name) : `物品#${itemId}`;

      let used = 0;
      try {
        await batchUseItems([{ itemId, count, uid: 0 }]);
        used = count;
      } catch (_) {
        used = 0;
      }

      if (used > 0) {
        totalUsed += used;
        usedLabels.push(`${label}x${used}`);

        if (type === 'normal' && perItemHours > 0) containerHours.normal += used * perItemHours;
        if (type === 'organic' && perItemHours > 0) containerHours.organic += used * perItemHours;
      }

      await sleep(100);
    }

    if (totalUsed > 0) {
      fertilizerGiftDoneDateKey = getDateKey();
      fertilizerGiftLastOpenAt = Date.now();
      log('仓库', `自动使用化肥类道具 x${totalUsed}${usedLabels.length ? ` [${usedLabels.join('，')}]` : ''}`, {
        module: 'warehouse', event: '开启化肥礼包', result: 'ok', count: totalUsed,
      });
    }

    return totalUsed;
  } catch (err) {
    if (isFertilizerContainerFullError(err)) return 0;
    logWarn('仓库', `开启化肥礼包失败: ${err.message}`, {
      module: 'warehouse', event: '开启化肥礼包', result: 'error',
    });
    return 0;
  }
}

async function openFertilizerGiftPacksSilently() {
  return autoOpenFertilizerGiftPacks();
}

// ---- 金币计算 ----

/**
 * 从物品列表获取金币数量（ID=1001）
 */
function getGoldFromItems(items) {
  for (const item of items || []) {
    const id = toNum(item.id);
    if (id === 1001 || id === 500001) {
      const count = toNum(item.count);
      if (count > 0) return count;
    }
  }
  return 0;
}

/**
 * 从出售回复推导金币变动
 */
function deriveGoldGainFromSellReply(reply, prevGold) {
  // 尝试 get_items 字段
  const getItemsGold = getGoldFromItems(reply && reply.get_items || []);
  if (getItemsGold > 0) {
    return { gain: getItemsGold, nextKnownGold: prevGold };
  }

  // 回退：items / sell_items
  const itemsGold = getGoldFromItems(reply && (reply.items || reply.sell_items) || []);
  if (itemsGold <= 0) return { gain: 0, nextKnownGold: prevGold };

  if (prevGold > 0 && itemsGold >= prevGold) {
    return { gain: itemsGold - prevGold, nextKnownGold: itemsGold };
  }

  return { gain: itemsGold, nextKnownGold: prevGold };
}

function getCurrentTotals() {
  const state = getUserState() || {};
  return {
    gold: Number(state.gold || 0),
    exp: Number(state.exp || 0),
  };
}

async function getCurrentTotalsFromBag() {
  const bag = await getBag();
  const items = getBagItems(bag);
  let gold = null;
  let exp = null;
  for (const item of items) {
    const id = toNum(item.id);
    const count = toNum(item.count);
    if (id === 1001 || id === 500001) gold = count;
    if (id === 1002 || id === 500002) exp = count;
  }
  return { gold, exp };
}

// ---- 背包详情 ----

async function getBagDetail(options = {}) {
  const bag = await getBag({ coalesce: true, ...options });
  const items = getBagItems(bag);

  // 原始物品列表
  const originalItems = [];
  for (const item of items || []) {
    const id = toNum(item.id);
    const count = toNum(item.count);
    const uid = toNum(item.uid);
    if (id <= 0 || count <= 0) continue;
    originalItems.push({ id, count, uid });
  }

  // 按 ID 去重合并
  const merged = new Map();
  for (const item of items || []) {
    const id = toNum(item.id);
    const count = toNum(item.count);
    if (id <= 0 || count <= 0) continue;

    const info = getItemById(id) || null;
    const seedPlant = getPlantBySeedId(id);
    let name = info && info.name ? String(info.name) : '';
    let category = 'item';

    if (id === 1001 || id === 500001) { name = '金币'; category = 'gold'; }
    else if (id === 1002 || id === 500002) { name = '经验'; category = 'exp'; }
    else if (getPlantByFruitId(id)) {
      if (!name) name = `${getFruitName(id)  }果实`;
      category = 'fruit';
    } else if (seedPlant) {
      if (!name) name = `${seedPlant.name || '未知'  }种子`;
      category = 'seed';
    }

    if (!name) name = resolveItemName(id);
    if (!name) name = `物品${  id}`;

    const interactionType = info && info.interaction_type ? String(info.interaction_type) : '';
    const priceId = info ? Number(info.price_id) || 0 : 0;
    const directSell = String(info && info.sells || '').match(/^(\d+):(\d+)$/);
    const effectivePriceId = directSell ? Number(directSell[1]) : priceId;
    const effectivePrice = directSell ? Number(directSell[2]) : (info ? Number(info.price) || 0 : 0);
    const priceUnit =
      effectivePriceId === 1005 ? '金豆豆' :
      effectivePriceId === 200 ? '点券' : '金';

    // 出售条件：活动结束后 / 活动区间外 / 道具过期后才能卖的，本地也要拦住
    const sellCondition = evaluateSellCondition(info, {
      nowSec: getServerTimeSec(),
      expireTime: item.expire_time || item.expireTime || 0,
    });

    if (!merged.has(id)) {
      merged.set(id, {
        id,
        count: 0,
        name,
        image: getItemImageById(id),
        category,
        itemType: resolveItemType(id),
        priceId: effectivePriceId,
        price: effectivePrice,
        priceUnit,
        sellable: Boolean((directSell || getPlantByFruitId(id)) && sellCondition.sellable),
        sellBlockedReason: sellCondition.sellable ? '' : sellCondition.reason,
        sellAvailableAt: sellCondition.availableAt || 0,
        usable: Number(info && info.can_use) === 1 || interactionType === 'use',
        level: info ? Number(info.level) || 0 : 0,
        rarity: seedPlant ? Math.max(
          seedPlant.special_fruit ? 3 : 0,
          Number(info && info.rarity) || 0
        ) : 0,
        plantExp: seedPlant ? Math.max(0, Number(seedPlant.exp) || 0) : 0,
        plantingPriority: seedPlant ? Math.max(0, Number(seedPlant.planting_priority) || 0) : 0,
        plantSize: seedPlant ? Math.max(1, Number(seedPlant.size || 1)) : 1,
        interactionType,
        hoursText: '',
      });
    }
    merged.get(id).count += count;
  }

  // 计算容器时间显示
  const resultItems = Array.from(merged.values()).map((entry) => {
    if (entry.interactionType === 'fertilizerbucket' && entry.count > 0) {
      const hours = Math.floor(entry.count / 3600 * 10) / 10;
      entry.hoursText = `${hours.toFixed(1)  }小时`;
    }
    return entry;
  });

  // 排序：按物品类型排序，同类型按数量降序
  const typeOrder = new Map([[1, 1], [2, 2], [4, 3]]);
  resultItems.sort((a, b) => {
    if (a.category === 'seed' && b.category === 'seed')
      return compareBagSeedGameOrder(a, b);

    const typeA = Number(a.itemType || 0);
    const typeB = Number(b.itemType || 0);
    const orderA = typeOrder.has(typeA) ? typeOrder.get(typeA) : (typeA > 0 ? 1000 + typeA : Number.MAX_SAFE_INTEGER);
    const orderB = typeOrder.has(typeB) ? typeOrder.get(typeB) : (typeB > 0 ? 1000 + typeB : Number.MAX_SAFE_INTEGER);
    if (orderA !== orderB) return orderA - orderB;
    const countB = Number(b.count || 0);
    const countA = Number(a.count || 0);
    if (countB !== countA) return countB - countA;
    return Number(a.id || 0) - Number(b.id || 0);
  });

  return {
    totalKinds: resultItems.length,
    items: resultItems,
    originalItems,
    systemItems: buildSystemItems(resultItems),
  };
}

// App 端「库存与化肥」四项依赖 systemItems：普通化肥(1011)/有机化肥(1012)/普通收藏点(3001)/典藏收藏点(3002)。
// 直接从本次 Bag 已去重的 resultItems 中投影，不额外 RPC、不新建缓存；空库存返回 []，App 端可正常显示 0。
const SYSTEM_ITEM_IDS = new Set([1011, 1012, 3001, 3002]);
function buildSystemItems(resultItems) {
  return (resultItems || [])
    .filter((entry) => entry && SYSTEM_ITEM_IDS.has(Number(entry.id)))
    .map((entry) => ({
      id: Number(entry.id),
      count: Number(entry.count) || 0,
      name: entry.name || '',
      interactionType: entry.interactionType || '',
      hoursText: entry.interactionType === 'fertilizerbucket' ? entry.hoursText : '',
    }));
}

// ---- 出售果实 ----

/**
 * 出售所有果实
 */
async function sellAllFruits() {
  const sellEnabled = isAutomationOn('sell');
  if (!sellEnabled) return;

  try {
    const bag = await getBag();
    const items = getBagItems(bag);
    const fruits = [];

    // 青梅（41221）是「青酿换万金」活动专属果实：酿造活动进行中跳过普通出售，
    // 留给活动酿造；活动结束后照常可售。仅当背包里有青梅时才探测活动状态
    // （结果缓存 10 分钟），避免每次出售都多发一次活动查询。
    const activityService = require('./activity');
    const qingmeiWineActive = items.some(item => toNum(item.id) === activityService.QINGMEI_FRUIT_ITEM_ID && toNum(item.count) > 0)
      ? await activityService.isQingmeiWineActiveCached().catch(() => false)
      : false;

    // 用户配置的「不卖出」白名单：名单内的果实整批跳过（不影响背包手动出售）
    const sellExcludes = new Set(getSellFruitExcludes());

    for (const item of items) {
      const id = toNum(item.id);
      const count = toNum(item.count);
      // 牧草留给牧场牧草机，永不参与自动出售
      if (id === RANCH_GRASS_ITEM_ID) continue;
      const reservedForTea = require('./activity-milk-tea').reserveMilkTeaFruit(id, isAutomationOn('milk_tea_craft'), getServerTimeSec());
      // 活动插件可注册果实保留谓词（如奶茶营业期保护活动果实不被自动卖）
      const reservedByPlugin = require('../plugins/worker-host-bridge').reserveFruit(id, {
        automation: require('../models/store').getAutomation(),
        nowSec: getServerTimeSec(),
      });
      if (activityService.reserveQingmeiFruit(id, qingmeiWineActive)) {
        log('仓库', '青梅为活动专属果实，酿造活动进行中已跳过普通出售', { module: 'warehouse', event: '跳过活动专属果实', result: 'skip', itemId: id, count });
        continue;
      }
      if (sellExcludes.has(id)) {
        log('仓库', `${getFruitName(id)}在不卖白名单中，已跳过出售`, { module: 'warehouse', event: '跳过白名单果实', result: 'skip', itemId: id, count });
        continue;
      }
      if (isFruitItemId(id) && count > 0 && !reservedForTea && !reservedByPlugin) {
        fruits.push(item);
      }
    }

    if (fruits.length === 0) {
      log('仓库', '无果实可出售');
      return;
    }

    const totalsBefore = getCurrentTotals();
    const prevGold = totalsBefore.gold;
    let totalGoldFromReply = 0;
    let derivedGold = prevGold;
    const soldLabels = [];
    let soldKindCount = 0;
    let soldTotalCount = 0;
    let skippedKindCount = 0;

    function recordSoldFruit(item) {
      const id = toNum(item.id);
      const count = toNum(item.count);
      soldLabels.push(`${getFruitName(id)  }x${  count}`);
      soldKindCount += 1;
      soldTotalCount += count;
    }

    // 批量出售
    for (let i = 0; i < fruits.length; i += SELL_BATCH_SIZE) {
      const batch = fruits.slice(i, i + SELL_BATCH_SIZE);
      try {
        const sellResult = await sellItems(batch);
        const derived = deriveGoldGainFromSellReply(sellResult, derivedGold);
        const gain = Math.max(0, toNum(derived.gain));
        derivedGold = derived.nextKnownGold;
        if (gain > 0) totalGoldFromReply += gain;
        batch.forEach(recordSoldFruit);
      } catch (err) {
        // 批量失败，逐个重试
        logWarn('仓库', `批量出售失败，改为逐个重试: ${err.message}`);
        for (const fruit of batch) {
          try {
            const result = await sellItems([fruit]);
            const derived = deriveGoldGainFromSellReply(result, derivedGold);
            const gain = Math.max(0, toNum(derived.gain));
            derivedGold = derived.nextKnownGold;
            if (gain > 0) totalGoldFromReply += gain;
            recordSoldFruit(fruit);
          } catch (innerErr) {
            const fid = toNum(fruit.id);
            const fcount = toNum(fruit.count);
            skippedKindCount += 1;
            logWarn('仓库', `跳过不可售物品: ID=${fid} x${fcount} (${innerErr.message})`, {
              module: 'warehouse', event: '跳过不可售物品', result: 'skip', itemId: fid, count: fcount,
            });
          }
        }
      }
      if (i + SELL_BATCH_SIZE < fruits.length) await sleep(300);
    }

    // 等待金币更新
    let finalGold = prevGold;
    const startWait = Date.now();
    while (Date.now() - startWait < 3000) {
      const state = getUserState();
      const stateGold = state && state.gold ? state.gold : finalGold;
      if (stateGold !== prevGold) { finalGold = stateGold; break; }
      await sleep(200);
    }

    const totalsAfter = getCurrentTotals();
    const goldByState = finalGold > prevGold ? finalGold - prevGold : 0;
    const goldDelta = totalsAfter.gold - totalsBefore.gold;
    const expDelta = totalsAfter.exp - totalsBefore.exp;

    // 金币结算：优先用状态差值，回退到出售响应
    let bagGoldGain = 0;
    if (goldByState <= 0 && totalGoldFromReply <= 0) {
      try {
        const bagAfter = await getBag();
        const bagGold = getGoldFromItems(getBagItems(bagAfter));
        if (bagGold > prevGold) bagGoldGain = bagGold - prevGold;
      } catch (_) {}
    }

    const totalGoldGain = Math.max(totalGoldFromReply, goldByState, bagGoldGain);

    // 若状态未更新但出售有响应，手动修正状态
    if (goldByState <= 0 && totalGoldGain > 0) {
      const state = getUserState();
      if (state) {
        state.gold = Number(state.gold || 0) + totalGoldGain;
        updateStatusGold(state.gold);
      }
    }

    if (soldLabels.length === 0) {
      logWarn('仓库', `本轮果实出售未成功${skippedKindCount > 0 ? `，已跳过 ${skippedKindCount} 个不可售物品` : ''}`, {
        module: 'warehouse',
        event: 'sell_done',
        result: 'skipped',
        count: 0,
        skippedCount: skippedKindCount,
        totalsBefore,
        totalsAfter,
        totalsDeltaGold: goldDelta,
        totalsDeltaExp: expDelta,
      });
      return;
    }

    log('仓库', `出售 ${soldLabels.join(', ')}${skippedKindCount > 0 ? `，跳过 ${skippedKindCount} 个不可售物品` : ''}${totalGoldGain > 0 ? `，获得 ${totalGoldGain} 金币` : ''}`, {
      module: 'warehouse',
      event: totalGoldGain > 0 ? 'sell_success' : 'sell_done',
      result: totalGoldGain > 0 ? 'ok' : 'unknown_gain',
      count: soldKindCount,
      soldCount: soldTotalCount,
      skippedCount: skippedKindCount,
      gold: totalGoldGain,
      totalsBefore,
      totalsAfter,
      totalsDeltaGold: goldDelta,
      totalsDeltaExp: expDelta,
    });

    if (totalGoldGain > 0) {
      networkEvents.emit('sell', { gold: totalGoldGain, count: soldTotalCount });
    }
  } catch (err) {
    logWarn('仓库', `出售失败: ${err.message}`);
  }
}

// ---- 种子列表 ----

/**
 * 获取背包中的种子列表
 */
async function getBagSeeds(options = {}) {
  // 自动种植也用此接口核验买后库存，默认仍须独立真实读取。
  const bag = await getBag(options);
  const items = getBagItems(bag);
  const seedMap = new Map();
  const fallbackSeedIds = [];

  for (const item of items || []) {
    const id = toNum(item && item.id);
    const count = toNum(item && item.count);
    if (id <= 0 || count <= 0) continue;

    const plant = getPlantBySeedId(id);
    const info = getItemById(id) || null;
    const interactionType = String(info && info.interaction_type || '').toLowerCase();
    const seedLike = !!plant || isSeedItem(id) || interactionType === 'plant';
    if (!seedLike) continue;

    if (!plant && fallbackSeedIds.length < 20) fallbackSeedIds.push(id);

    const rawName = plant && plant.name ? String(plant.name) : String(info && info.name || `??#${id}`);
    const name = rawName.endsWith('??') ? rawName.slice(0, -2) : rawName;
    const requiredLevel = Math.max(0, Number(
      getSeedLevel(id) || (info && info.level) || (plant && plant.land_level_need) || 0
    ));
    const plantSize = plant ? Math.max(1, Number(plant.size || 1)) : 1;

    const existing = seedMap.get(id) || {
      seedId: id,
      name,
      count: 0,
      requiredLevel,
      rarity: Math.max(
        plant && plant.special_fruit ? 3 : 0,
        Number(info && info.rarity) || 0
      ),
      plantExp: Math.max(0, Number(plant && plant.exp) || 0),
      plantingPriority: Math.max(0, Number(plant && plant.planting_priority) || 0),
      image: getSeedImageBySeedId(id) || getItemImageById(id),
      plantSize,
    };
    existing.count += count;
    seedMap.set(id, existing);
  }

  if (fallbackSeedIds.length > 0) {
    log('warehouse', `bag seed fallback detection: ${fallbackSeedIds.join(',')}`, {
      module: 'warehouse', event: 'bag_seed_detect', result: 'fallback', count: fallbackSeedIds.length,
    });
  }

  return Array.from(seedMap.values());
}

// ---- ?? ----
module.exports = {
  getBag,
  getBagDetail,
  sellItems,
  useItem,
  batchUseItems,
  openFertilizerGiftPacksSilently,
  getFertilizerGiftDailyState: () => ({
    key: 'fertilizer_gift_open',
    doneToday: fertilizerGiftDoneDateKey === getDateKey(),
    lastOpenAt: fertilizerGiftLastOpenAt,
  }),
  sellAllFruits,
  getBagItems,
  getCurrentTotalsFromBag,
  getBagSeeds,
  getContainerHoursFromBagItems,
};
