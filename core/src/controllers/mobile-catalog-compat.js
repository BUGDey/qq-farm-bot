'use strict';

const { getItemById, getItemImageById } = require('../config/gameConfig');
const { parseMallPriceInfo, parseMallLimitInfo, parseMallRewardItem } = require('../services/mall');

// 以薯换福（红薯小铺）活动契约常量：活动/物品 ID 固定，缺失字段一律不伪造。
const MAPLE_ACTIVITY_ID = '2026111707';
const MAPLE_CROP_ITEM_ID = 1032;
const MAPLE_COIN_ITEM_ID = 1033;
const MAPLE_SEED_NAME = '红薯种子';
const MAPLE_PHASES = ['upcoming', 'active', 'settlement', 'ended', 'unavailable'];

const list = value => Array.isArray(value) ? value : [];
const number = value => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
function fail(message, status = 400) { const error = new Error(message); error.status = status; throw error; }
function positive(value, label) { const n = Number(value); if (!Number.isSafeInteger(n) || n <= 0) fail(`${label}必须为正整数`); return n; }
function item(value = {}) {
  const id = number(value.id ?? value.itemId ?? value.item_id);
  const meta = getItemById(id) || {};
  const description = String(value.description || meta.desc || meta.effectDesc || '').trim();
  return { id, count: number(value.count ?? value.itemCount ?? value.item_count), name: value.name || value.itemName || meta.name || `物品${id}`, image: value.image || value.itemImage || getItemImageById(id) || '', rarity: number(value.rarity ?? meta.rarity), ...(description ? { description } : {}) };
}
function petSnapshot(raw) {
  if (!raw || !Array.isArray(raw.dogs)) fail('宠物数据未下发', 502);
  return { ...raw, dogs: raw.dogs.map(dog => ({ ...dog, active: dog.deployed === true, skillDescription: dog.desc || '', rarityLabel: dog.rarityLabel || '' })), activeDogId: number(raw.deployedId), protectDuration: number(raw.foodSeconds), remainingDuration: number(raw.foodSeconds), maxProtectDuration: number(raw.protectSeconds) };
}
function calendarSnapshot(raw) {
  if (!raw || !Array.isArray(raw.terms)) fail('节令数据未下发', 502);
  return { serverTime: number(raw.nowTime), defaultEventId: number(raw.currentTerm?.id), seasons: [], events: raw.terms.map(term => ({ id: number(term.id), name: term.title, description: term.description || '', startTime: number(term.startTime), endTime: number(term.endTime), status: number(term.status), directClaimed: term.status === 3, rewards: list(term.rewards).map(item), canClaim: term.claimable === true, canAnswer: false, options: [], questionRewards: [] })), capabilities: { directClaim: true, quiz: false, seasonClaim: false } };
}
function currency(id, status) {
  const keys = { 1001: 'gold', 1002: 'coupon', 1004: 'diamond', 1005: 'goldBean' };
  const value = status?.status?.[keys[id]];
  return { ...item({ id, count: value }), balanceKnown: value != null };
}
function mallCatalog(raw, status, slotType = 1, subSlotType = 1) {
  if (!Array.isArray(raw)) fail('商城数据未下发', 502);
  const currencies = new Map();
  const now = Date.now() / 1000;
  const goods = raw.filter(g => number(g.goods_id) > 0).map(g => {
    const parsed = parseMallPriceInfo(g.price);
    const parsedRewards = list(g.item_ids).map(parseMallRewardItem).filter(Boolean);
    const rewards = parsedRewards.map(item);
    const priceId = parsed.currencyId;
    const balance = currency(priceId, status);
    if (priceId) currencies.set(priceId, balance);
    const limits = parseMallLimitInfo(g.limit);
    const limited = limits.limitCount > 0;
    const remaining = limited ? Math.max(0, limits.limitCount - limits.boughtNum) : null;
    const expired = number(g.end_time) > 0 && number(g.end_time) <= now;
    const known = rewards.length > 0 && (g.is_free === true || (priceId > 0 && parsed.price > 0));
    const available = g.enabled !== false && !expired && (!limited || remaining > 0);
    const reason = !known ? '商品价格或奖励无法确认' : !available ? '商品已失效或售罄' : priceId === 1004 ? '暂不支持钻石购买' : '';
    return { id: number(g.goods_id), name: String(g.name || `商品${g.goods_id}`), type: number(g.type), rewards, price: { id: priceId, count: parsed.price, name: balance.name, image: balance.image, ...(balance.balanceKnown ? { balance: balance.count } : {}) }, isFree: g.is_free === true, isLimited: limited, limit: limited ? { type: limits.limitType, bought: limits.boughtNum, max: limits.limitCount, remaining } : null, discountText: String(g.discount || ''), discountEndTime: number(g.end_time), available, purchasable: !reason, purchaseStatus: reason ? 'unavailable' : 'available', unavailableReason: reason };
  });
  // Existing worker reads slot 1 and 5 together; preserve that truthful scope explicitly.
  return { slotType, subSlotType, serverTime: Date.now(), currencies: [...currencies.values()], goods, supportedSlotTypes: [1, 5], combinedSlots: true };
}
function sameItems(a, b) {
  const key = values => list(values).map(x => [number(x.id ?? x.itemId), number(x.count)]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  return JSON.stringify(key(a)) === JSON.stringify(key(b));
}
function validateOffer(expected, goods) {
  if (!expected || number(expected.id) !== goods.price.id || number(expected.count) !== goods.price.count || !sameItems(expected.rewards, goods.rewards)) fail('商品价格或奖励已变化，请刷新后重试', 409);
}
function mysterySnapshot(raw, status) {
  if (!raw || typeof raw.active !== 'boolean') fail('神秘商人数据未下发', 502);
  const balance = currency(number(raw.currencyId), status);
  return { active: raw.active, purchaseState: raw.purchased ? 'purchased' : raw.active ? 'available' : 'inactive', serverTime: Date.now(), activeTime: number(raw.startTime), expireTime: number(raw.endTime), npc: number(raw.npcId) > 0 ? { id: number(raw.npcId), reward: item({ id: raw.itemId, count: raw.itemCount, name: raw.itemName, image: raw.itemImage }), price: { id: number(raw.currencyId), count: number(raw.price), name: raw.currencyName || balance.name, image: balance.image, ...(balance.balanceKnown ? { balance: balance.count } : {}) }, originalPrice: number(raw.originalPrice), discountPercent: number(raw.discount) } : null };
}
function wishSnapshot(raw) {
  return { ...raw, day: raw.activityDay, remaining: raw.remainingCount, canDraw: raw.active === true && !raw.pending && number(raw.remainingCount) > 0, canClaim: raw.active === true && !!raw.pending, pending: raw.pending ? { ...raw.pending, rewards: list(raw.pending.rewards).map(item) } : null, rewardDays: list(raw.rewardPool).map(x => ({ day: x.dayId, reward: item(x) })) };
}
function shareSnapshot(raw) {
  const daily = raw.daily || {};
  return { ...raw, id: String(raw.activityId), score: number(raw.currentScore), ...daily, poolClaimedCount: number(daily.poolClaimed), poolClaimLimit: number(daily.poolLimit), canShare: false, canClaimDaily: raw.active === true && daily.rewardClaimed === false, canClaimMilestones: raw.active === true && list(raw.milestones).some(x => x.state === 2 && number(raw.currentScore) >= number(x.threshold)), milestones: list(raw.milestones).map(x => ({ ...x, rewards: list(x.rewards).map(item) })) };
}
function milkSnapshot(raw) {
  const active = ['business', 'settling'].includes(raw.phase);
  const recipes = list(raw.recipes).map(r => ({ ...r, fruitId: number(String(r.config?.fruit_item_id || '').split(':')[0]) }));
  return { ...raw, active, settling: raw.phase === 'settling', rules: Array.isArray(raw.rules) ? raw.rules : String(raw.rules || '').split(/\r?\n/).filter(Boolean), balances: Object.fromEntries(list(raw.balances).map(x => [String(x.id), x.count])), recipes, fruits: recipes.flatMap(r => list(r.fruits)), employeeSlotCount: number(list(raw.levels).find(x => number(x.level) === number(raw.summary?.level))?.employee_slot_count), goods: list(raw.goods).map(g => ({ ...g, rewards: list(g.items).map(item), costs: list(g.costs).map(item), available: active && g.unlocked === true && g.paid !== true && number(g.maxPurchasable) > 0, purchaseLimit: number(g.purchase_limit), conditions: list(g.cond_hints) })), fund: raw.fund ? { ...raw.fund, costs: list(raw.fund.unlock_cost).map(item), tiers: list(raw.fund.tiers).map(t => ({ ...t, rewards: list(t.reward).map(item) })) } : null, actionAvailability: { craft: false, hire: false, boost: false, interact: false, share: false, exchange: active } };
}

function registerMobileCatalogCompatRoutes({ app, provider, accountAccess, getAccountIdFromRequest, canAccessAccount, sendProviderError }) {
  const access = accountAccess || { getAccountIdFromRequest, canAccessAccount };
  const route = (method, path, operation) => app[method](path, async (req, res) => {
    const id = access.getAccountIdFromRequest(req);
    if (!id) return res.status(400).json({ ok: false, error: '缺少账号标识' });
    if (!access.canAccessAccount(req, id)) return res.status(403).json({ ok: false, error: '无权访问此账号' });
    try {
      if (!provider.getStatus(id)?.connection?.connected) fail('账号未运行', 409);
      const data = await operation(id, req.body || {}, req);
      res.json({ ok: true, data });
    } catch (error) {
      // 客户端按 errorCode/errorMessage 展示可读原因，error 保持兼容旧字段。
      if (error.status) return res.status(error.status).json({ ok: false, error: error.message, errorMessage: error.message, errorCode: error.code || `HTTP_${error.status}` });
      sendProviderError(res, error);
    }
  });
  const unsupported = () => fail('当前后端未支持该操作，未发送游戏请求', 501);
  const result = raw => { if (!raw || raw.ok === false) fail(raw?.error || '游戏操作未确认成功', 502); return { ...raw, rewards: list(raw.rewards).map(item) }; };
  route('get', '/api/pets', async id => petSnapshot(await provider.getPetOverview(id)));
  for (const [path, action] of [['deploy', (id, b) => provider.deployDog(id, positive(b.dogId, '宠物ID'))], ['withdraw', id => provider.withdrawDog(id)], ['food/use', (id, b) => { if (number(b.uid) !== 0) fail('不支持指定狗粮UID'); return provider.feedDog(id, positive(b.itemId, '狗粮ID'), positive(b.count ?? 1, '数量')); }]]) {
    route('post', `/api/pets/${path}`, async (id, body) => { result(await action(id, body)); return petSnapshot(await provider.getPetOverview(id)); });
  }
  const catalog = async (id, req) => {
    const slot = Number(req.query?.slotType ?? 1); const sub = Number(req.query?.subSlotType ?? 1);
    if (![1, 5].includes(slot) || sub !== 1) fail('当前后端仅支持商城槽位1/5的合并商品列表', 501);
    return mallCatalog(await provider.getMallGoods(id), provider.getStatus(id), slot, sub);
  };
  for (const slug of ['game-mall', 'props-shop']) {
    route('get', `/api/${slug}`, (id, b, req) => catalog(id, req));
    route('post', `/api/${slug}/purchase`, async (id, b, req) => {
      const goodsId = positive(b.goodsId, '商品ID'); const count = positive(b.count, '数量');
      const current = await catalog(id, { ...req, query: { slotType: b.slotType ?? 1 } });
      const goods = current.goods.find(x => x.id === goodsId);
      if (!goods || !goods.purchasable) fail(goods?.unavailableReason || '商品已失效');
      if (goods.limit?.remaining != null && count > goods.limit.remaining) fail('购买数量超过限购');
      validateOffer(b.expectedPrice, goods);
      if (slug === 'props-shop') validateOffer(b.expectedOffer ? { ...b.expectedOffer.price, rewards: b.expectedOffer.rewards } : null, goods);
      const purchase = result(await provider.buyMallGoods(id, goodsId, count, { allowShareFallback: false }));
      return { purchase: { ...purchase, rewards: list(purchase.get_items || purchase.items || purchase.rewards).map(item) }, refreshRequired: true };
    });
  }
  route('get', '/api/mystery-shop', async id => mysterySnapshot(await provider.getMysteryShop(id), provider.getStatus(id)));
  route('post', '/api/mystery-shop/purchase', async (id, b) => {
    const npcId = positive(b.npcId, '商人ID');
    const before = mysterySnapshot(await provider.getMysteryShop(id), provider.getStatus(id));
    const expected = b.expectedOffer;
    if (!before.active || before.npc?.id !== npcId) fail('神秘商人商品已失效', 409);
    if (!expected?.npc || number(expected.npc.id) !== npcId || !sameItems([expected.npc.reward], [before.npc.reward]) || number(expected.npc.price?.id) !== before.npc.price.id || number(expected.npc.price?.count) !== before.npc.price.count) fail('神秘商人报价已变化，请刷新后重试', 409);
    if (before.npc.price.id === 1004) fail('暂不支持钻石购买');
    const purchased = result(await provider.buyMysteryShopGoods(id, npcId));
    return { purchase: { reward: purchased.reward ? item(purchased.reward) : null }, shop: mysterySnapshot(await provider.getMysteryShop(id), provider.getStatus(id)) };
  });
  route('get', '/api/solar-calendar', async id => calendarSnapshot(await provider.getSolarTermsInfo(id)));
  route('post', '/api/solar-calendar/claim', async (id, b) => { const raw = result(await provider.claimSolarTermsReward(id, positive(b.id, '节令ID'))); return { rewards: raw.rewards, calendar: calendarSnapshot(raw.solarTerms || await provider.getSolarTermsInfo(id)) }; });
  route('post', '/api/solar-calendar/answer', unsupported);
  route('post', '/api/solar-calendar/season-claim', unsupported);
  route('get', '/api/activity-center/activities', async id => {
    const raw = await provider.getActivityDiscoverySnapshot(id);
    if (!Array.isArray(raw?.activities)) fail('活动目录未下发', 502);
    return { serverTime: Date.now(), activities: raw.activities.map(a => ({ id: String(a.id), activityIds: [String(a.id)], name: a.title, startTime: a.startTime, endTime: a.endTime })) };
  });
  route('get', '/api/activity-center/ranch-activities', async id => {
    const raw = await provider.getRanchResource(id, 'activity');
    if (!Array.isArray(raw?.activities)) fail('牧场活动目录未下发', 502);
    return { ...raw, serverTime: Date.now() };
  });
  // 以薯换福：服务层错误按语义映射状态码，绝不吞掉原始错误信息。
  const mapleMs = value => { const n = number(value); return n > 0 ? (n < 1e12 ? n * 1000 : n) : 0; };
  const mapleErrorStatus = message => /已变化|待核对|超过|不足|限购|余额/.test(message) ? 409
    : /无效/.test(message) ? 400
      : /不可用/.test(message) ? 503
        : /无法/.test(message) ? 409 : null;
  const mapleCall = async operation => {
    try { return await operation(); } catch (error) {
      const message = String(error?.message || '');
      if (error?.status || !message) throw error;
      const status = mapleErrorStatus(message);
      if (!status) throw error;
      const mapped = new Error(message); mapped.status = status; throw mapped;
    }
  };
  const mapleRoute = (method, path, operation) => route(method, path, (id, body, req) => mapleCall(() => operation(id, body, req)));
  const mapleReceipt = raw => { if (!raw || raw.ok === false) fail(raw?.error || '游戏操作未确认成功', 502); return raw; };
  const { SWEET_POTATO_WINDOW, SWEET_POTATO_SEED_ID } = require('../config/sweet-potato');
  const mapleState = async id => {
    const raw = await provider.getSweetPotatoActivity(id);
    if (!raw || typeof raw.active !== 'boolean') fail('小铺活动数据未下发', 502);
    // 服务层直接下发 phase；仅在缺失/未知时才回退推断，不覆盖真实阶段。
    const phase = MAPLE_PHASES.includes(raw.phase) ? raw.phase
      : raw.settlement === true ? 'settlement'
        : raw.active === true ? 'active' : 'unavailable';
    const pendingCommissionCoin = number(raw.commission);
    const quote = raw.quote || null;
    const goods = list(raw.offers).map(g => {
      const remaining = g.remaining == null ? null : number(g.remaining);
      return {
        id: number(g.id),
        name: String(g.name || `商品${number(g.id)}`),
        items: list(g.items).map(item),
        ...(g.description ? { description: String(g.description) } : {}),
        price: number(g.price),
        limitType: number(g.limitType),
        limitTimes: g.limitTimes == null ? null : number(g.limitTimes),
        remaining,
        // 售罄或服务层明确不可兑换时不冒充可兑换。
        exchangeable: g.exchangeable === true && (remaining == null || remaining > 0),
      };
    });
    return {
      activityId: MAPLE_ACTIVITY_ID,
      serverTime: number(raw.serverTime) || Date.now(),
      startTime: mapleMs(raw.startTime ?? raw.start_time ?? SWEET_POTATO_WINDOW.startTime),
      endTime: mapleMs(raw.endTime ?? raw.end_time ?? SWEET_POTATO_WINDOW.endTime),
      phase,
      seedClaimed: raw.seedClaimed === true,
      canClaimSeed: raw.canClaimSeed === true,
      seedItemId: SWEET_POTATO_SEED_ID,
      cropItemId: MAPLE_CROP_ITEM_ID,
      coinItemId: MAPLE_COIN_ITEM_ID,
      shared: raw.shared === true,
      canShare: raw.canShare === true,
      coinBalance: number(raw.coins),
      pendingCommissionCoin,
      pendingCommissionCount: number(raw.commissionCount),
      canClaimCommission: (phase === 'active' || phase === 'settlement') && pendingCommissionCoin > 0,
      purchaseLogUnread: raw.purchaseLogUnread === true,
      rules: Array.isArray(raw.rules) ? raw.rules.map(String) : [],
      quote: quote ? {
        basePrice: number(quote.basePrice),
        boost: number(quote.boost),
        unitPrice: number(quote.unitPrice),
        priceRateBp: number(quote.priceRateBp),
        complete: quote.complete === true,
        tier: quote.tier ?? null,
        canSell: quote.canSell === true,
        remainingQuota: number(quote.remainingQuota ?? quote.remaining),
        ownerName: String(quote.ownerName || ''),
      } : null,
      goods,
      seedStock: number(raw.seeds),
      cropStock: number(raw.honey),
      sellableCropStock: number(raw.sellableHoney),
    };
  };
  mapleRoute('get', '/api/activities/maple-market', mapleState);
  mapleRoute('post', '/api/activities/maple-market/claim-seed', async id => {
    const raw = mapleReceipt(await provider.operateSweetPotato(id, 'claim', {}));
    const changed = raw.changed === true;
    return {
      status: changed ? 'confirmed' : 'skipped',
      data: changed ? { activityId: MAPLE_ACTIVITY_ID, seed: { id: SWEET_POTATO_SEED_ID, count: number(raw.count), name: MAPLE_SEED_NAME } } : null,
      ...(raw.message ? { message: String(raw.message) } : {}),
    };
  });
  mapleRoute('post', '/api/activities/maple-market/share-boost', async id => {
    const raw = mapleReceipt(await provider.operateSweetPotato(id, 'share', {}));
    const changed = raw.changed === true;
    const seed = raw.seed && typeof raw.seed === 'object' ? { id: number(raw.seed.id), count: number(raw.seed.count) } : null;
    return {
      status: changed ? 'confirmed' : 'skipped',
      data: changed ? { activityId: MAPLE_ACTIVITY_ID, boost: number(raw.boost), finalPrice: number(raw.finalPrice), priceRateBp: number(raw.priceRateBp), seed } : null,
      ...(raw.message ? { message: String(raw.message) } : {}),
    };
  });
  mapleRoute('post', '/api/activities/maple-market/claim-commission', async id => {
    const raw = mapleReceipt(await provider.operateSweetPotato(id, 'commission', {}));
    const changed = raw.changed === true;
    return {
      status: changed ? 'confirmed' : 'skipped',
      data: changed ? { activityId: MAPLE_ACTIVITY_ID, claimedCoin: number(raw.claimedCoin), claimedCount: number(raw.claimedCount), coinBalance: number(raw.coinBalance) } : null,
      ...(raw.message ? { message: String(raw.message) } : {}),
    };
  });
  mapleRoute('post', '/api/activities/maple-market/exchange', async (id, b) => {
    const goodsId = positive(b.goodsId, '商品ID');
    const count = positive(b.count, '数量');
    const expectedUnitPrice = positive(b.expectedUnitPrice, '单价');
    const raw = mapleReceipt(await provider.operateSweetPotato(id, 'exchange', { goodsId, count, expectedUnitPrice }));
    return {
      goodsId: number(raw.goodsId ?? goodsId),
      count: number(raw.count ?? count),
      cost: number(raw.cost),
      coinBalance: number(raw.coinBalance),
      remaining: raw.remaining == null ? null : number(raw.remaining),
      items: list(raw.items).map(item),
      refreshRequired: true,
    };
  });
  mapleRoute('get', '/api/activities/maple-market/purchase-log', async id => {
    const raw = mapleReceipt(await provider.operateSweetPotato(id, 'records', {}));
    // 服务层已按时间排好序，这里只做字段归一化，不重排。
    return { records: list(raw.records).map(record => ({ timestamp: number(record.timestamp), sellerGid: record.sellerGid ?? null, sellerName: String(record.sellerName || ''), sellerAvatar: String(record.sellerAvatar || ''), sellerLevel: number(record.sellerLevel), soldCount: number(record.soldCount), income: number(record.income), commission: number(record.commission) })) };
  });
  for (const method of ['get', 'post']) mapleRoute(method, '/api/activities/maple-market/friend-quotes', async (id, b, req) => {
    const offset = Number(req.query?.offset ?? 0); if (!Number.isSafeInteger(offset) || offset < 0) fail('页码无效');
    const raw = mapleReceipt(await provider.operateSweetPotato(id, 'quotes', { offset }));
    return { ...raw, status: raw.nextOffset == null ? 'complete' : 'partial', partial: raw.nextOffset != null, checked: offset + list(raw.rows).length, queried: list(raw.rows).filter(x => !x.reused).length, reused: list(raw.rows).filter(x => x.reused).length, updatedAt: Date.now() };
  });
  for (const path of ['sell', 'friend-quotes/sell']) mapleRoute('post', `/api/activities/maple-market/${path}`, async (id, b) => {
    const count = positive(b.count, '数量'); const expectedUnitPrice = positive(b.expectedUnitPrice, '单价');
    const params = { count, expectedUnitPrice };
    if (path !== 'sell') params.gid = positive(b.gid, '好友ID');
    const raw = mapleReceipt(await provider.operateSweetPotato(id, 'sell', params));
    // 优先采用服务层回执余额；缺失时二次读取活动确认，仍缺失即视为结果不确定。
    let coinBalance = raw.coinBalance;
    if (!Number.isFinite(Number(coinBalance))) {
      const after = await provider.getSweetPotatoActivity(id);
      if (!Number.isFinite(Number(after?.coins))) fail('出售后余额未确认，请刷新活动', 502);
      coinBalance = after.coins;
    }
    return { sold: number(raw.sold), unitPrice: number(raw.unitPrice ?? expectedUnitPrice), income: number(raw.income), coinBalance: Number(coinBalance), remainingQuota: number(raw.remainingQuota), refreshRequired: true };
  });
  route('get', '/api/activities/muge', id => provider.getMugeActivity(id));
  for (const action of ['claimCelebration', 'claimFriends', 'claimTask', 'claimHandbook', 'saveAnswers', 'settle', 'claimShare']) route('post', `/api/activities/muge/${action}`, async (id, b) => result(await provider.operateMugeActivity(id, action, b)));
  route('get', '/api/activities/milk-tea', async (id, b, req) => {
    if (req.query?.view && !['shop', 'overview', 'workshop', 'work'].includes(req.query.view)) fail('该奶茶查询视图尚未适配', 501);
    return milkSnapshot(await provider.getMilkTea(id));
  });
  const milkActions = { create: 'create', rename: 'rename', claim: 'cashier', wages: 'wages', upgrade: 'upgrade', hireSetting: 'hireDisabled', fundClaim: 'fundRewards', shareDaily: 'shareDaily', shareRewards: 'shareRewards', exchange: 'buy' };
  for (const [alias, action] of Object.entries(milkActions)) route('post', `/api/activities/milk-tea/${alias}`, async (id, b) => {
    const params = {};
    if (['create', 'rename'].includes(alias)) params.shopName = String(b.name || '').trim();
    if (alias === 'hireSetting') { if (typeof b.disabled !== 'boolean') fail('雇佣设置必须为布尔值'); params.disabled = b.disabled; }
    if (alias === 'upgrade') { const current = await provider.getMilkTea(id); if (!Number.isSafeInteger(Number(b.expectedLevel)) || number(b.expectedLevel) !== number(current.summary?.level)) fail('店铺等级已变化，请刷新', 409); }
    if (alias === 'exchange') {
      params.goodsId = positive(b.goodsId, '商品ID'); params.count = positive(b.count, '数量');
      const current = await provider.getMilkTea(id); const offer = list(current.goods).find(g => String(g.id) === String(params.goodsId));
      if (!offer || !Array.isArray(b.expectedCosts) || !sameItems(b.expectedCosts, offer.costs)) fail('商品成本已变化，请刷新', 409);
    }
    const raw = result(await provider.operateMilkTea(id, action, params));
    return { ...raw, activity: raw.activity ? milkSnapshot(raw.activity) : undefined, refreshRequired: !raw.activity };
  });
  for (const action of ['share', 'unlock', 'craft', 'hire', 'boost', 'interact']) route('post', `/api/activities/milk-tea/${action}`, unsupported);
  route('get', '/api/activities/autumn/wish', async id => wishSnapshot(await provider.getWishSignActivity(id)));
  for (const action of ['draw', 'claim']) route('post', `/api/activities/autumn/wish/${action}`, async (id, b) => { const before = await provider.getWishSignActivity(id); const raw = result(await provider.operateWishSign(id, action, positive(b.chooseId ?? before.pending?.chooseId, '签文ID'))); return { ...raw, refreshRequired: true }; });
  route('get', '/api/activities/share-reward/:activityId', async (id, b, req) => { const raw = await provider.getShareRewardActivity(id); if (String(raw.activityId) !== req.params.activityId) fail('不支持该分享活动', 404); return shareSnapshot(raw); });
  for (const action of ['daily', 'milestones', 'share']) route('post', `/api/activities/share-reward/:activityId/${action}`, async (id, b, req) => { if (action === 'share') return unsupported(); const before = await provider.getShareRewardActivity(id); if (String(before.activityId) !== req.params.activityId) fail('不支持该分享活动', 404); const raw = result(await provider.operateShareReward(id, action)); return { ...raw, result: { granted_score: raw.grantedScore }, refreshRequired: true }; });
  route('get', '/api/activity-center/stellar', async id => {
    const raw = await provider.getStarActivity(id);
    if (raw.warning) fail(raw.warning, 502);
    const pass = raw.passport;
    return { title: raw.title, startTime: raw.startTime, endTime: raw.endTime, serverTime: Date.now(), season: { title: raw.title, endTime: raw.endTime, pass: pass ? { title: pass.title, level: pass.currentLevel, progress: pass.currentProgress, progressMax: pass.nextLevelNeed, nodes: list(pass.levelRewardTiers).map(t => ({ id: String(t.level), level: t.level, claimed: number(t.level) <= number(pass.freeClaimedLevel), claimable: number(t.level) > number(pass.freeClaimedLevel) && number(t.level) <= number(pass.currentLevel), locked: number(t.level) > number(pass.currentLevel), rewards: list(t.freeRewards).map(item) })) } : null }, constellation: { groups: list(raw.starRecord?.records).map(r => ({ ...r, name: r.title, visualState: r.claimed ? 'claimed' : r.claimable ? 'lightable' : r.unlocked ? 'unlocked' : 'locked', rewards: list(r.rewards).map(item) })) }, shop: { currencies: [{ ...item({ id: raw.starSandCurrencyId, count: raw.starSandBalance }), balance: raw.starSandBalance, balanceKnown: !raw.shopWarning }], goods: list(raw.exchangeShop).map(g => ({ ...g, item: item({ id: g.itemId, count: g.itemCount, name: g.itemName, image: g.image }), cost: item({ id: g.currencyId, count: g.price }), soldOut: g.ownedBlocksExchange === true, exchangeable: !raw.shopReadOnly && !g.ownedBlocksExchange && (g.status === 1 || g.exchangeLimit > 0 || g.status === 120 || g.status === 130), maxExchangeCount: g.exchangeLimit || 1 })) }, solarTerms: raw.solarTerms ? { terms: list(raw.solarTerms.terms).map(t => ({ ...t, name: t.title, rewards: list(t.rewards).map(item) })) } : null, actions: { claimPass: { available: number(pass?.claimableLevels) > 0 }, lightConstellation: { attemptable: number(raw.starRecord?.claimableCount) > 0 } } };
  });
  route('get', '/api/activity-center/qingmei', async id => {
    const raw = (await provider.getStarActivity(id))?.qingmei;
    if (!raw || raw.warning) fail(raw?.warning || '青梅数据未下发', 502);
    return { name: raw.title, balance: raw.material?.itemCount, dailySeed: { claimed: raw.claimed }, actions: {}, capabilities: { dailySeedClaim: raw.claimable === true, brewing: false } };
  });
  route('post', '/api/activity-center/pass/claim', async id => result(await provider.claimSeasonPassportRewards(id)));
  route('post', '/api/activity-center/constellation/light', async id => result(await provider.claimStarRecordRewards(id)));
  route('post', '/api/activity-center/shop/exchange', async (id, b) => result(await provider.exchangeStarShopItem(id, positive(b.goodsId, '商品ID'), positive(b.count, '数量'))));
  route('post', '/api/activity-center/solar-terms/:termId/claim', async (id, b, req) => result(await provider.claimSolarTermsReward(id, positive(req.params.termId, '节令ID'))));
  route('get', '/api/activity-center/qixi', async id => {
    const raw = await provider.getQixiActivity(id);
    return { ...raw, balances: { feather: raw.items?.feather?.itemCount, sachet: raw.items?.sachet?.itemCount }, bridge: { ...raw.bridge, stages: list(raw.bridge?.stages).map((s, i) => ({ ...s, stage: i + 1, claimable: raw.active && raw.bridge?.canBuild && s.id === raw.bridge?.nextStage?.id, rewards: list(s.rewards).map(item) })) }, actions: { bridge: { available: raw.active === true && raw.bridge?.canBuild === true } } };
  });
  route('post', '/api/activity-center/qixi/bridge/claim', async id => result(await provider.buildQixiBridge(id)));
  // Existing provider chooses a random greeting and cannot honor App messageTextId.
  route('post', '/api/activity-center/qixi/gift', unsupported);
  route('post', '/api/activity-center/qingmei/daily-seed/claim', async id => result(await provider.claimQingmeiSeeds(id)));
  for (const action of ['brew/start', 'brew/continue', 'brew/settle']) route('post', `/api/activity-center/qingmei/${action}`, unsupported);
  route('get', '/api/activity-center/charity-red-flower', async id => { const raw = await provider.getCharityFlowerActivity(id); return { ...raw, loveBalance: raw.love?.count, donatedLove: raw.love?.personalScore, agreementStatus: raw.publicFund?.complianceAgreed ? '1' : '0', progressRewards: list(raw.personalRewards).map(x => ({ target: x.needScore, claimed: x.claimed, claimable: false, reward: list(x.rewards).length === 1 ? item(x.rewards[0]) : undefined })), actions: {} }; });
  for (const action of ['seeds/claim', 'daily-gift/claim', 'progress/claim', 'love/donate']) route('post', `/api/activity-center/charity-red-flower/${action}`, unsupported);
  route('get', '/api/activity-center/weather', async id => {
    const raw = await provider.getRainPoemActivity(id); const next = list(raw.research?.stages).find(s => s.available);
    return { active: raw.active, activity: { name: raw.title, endTime: raw.endTime }, inventory: [item({ id: 5001, count: raw.items?.collectionBottles }), item({ id: 5002, count: raw.items?.summonBottles }), item({ id: 1027, count: raw.items?.badges })], ownWeather: { ...raw.weather, active: raw.weather?.rainstorm === true, isThunderstorm: raw.weather?.rainstorm === true }, actions: { exchangeCollector: { enabled: raw.active && raw.shop?.available }, summonThunderstorm: { enabled: raw.active && !raw.weather?.rainstorm && number(raw.items?.summonBottles) > 0 }, advanceResearch: { enabled: !!next && raw.active, nodeId: next ? String(next.id) : '' } } };
  });
  route('post', '/api/activity-center/weather/shop/exchange', async id => result(await provider.buyRainPoemCollectionBottle(id)));
  route('post', '/api/activity-center/weather/summon', async id => result(await provider.useRainPoemSummonBottle(id)));
  route('post', '/api/activity-center/weather/research/:nodeId/advance', async (id, b, req) => { const raw = await provider.getRainPoemActivity(id); const next = list(raw.research?.stages).find(s => s.available); if (!next || String(next.id) !== req.params.nodeId) fail('研究进度已变化，请刷新', 409); return result(await provider.unlockRainPoemResearch(id)); });
  route('post', '/api/seeds/purchase', async (id, b) => {
    const goodsId = positive(b.goodsId, '商品ID'); const count = positive(b.count, '数量');
    const shop = await provider.getShopInfo(id, 2); const goods = list(shop?.goods_list).find(g => number(g.id) === goodsId);
    if (!goods || !goods.unlocked || !Number.isSafeInteger(Number(goods.price)) || number(goods.price) < 0) fail('种子未解锁或价格无法确认');
    if (number(goods.limit_count) > 0 && number(goods.bought_num) + count > number(goods.limit_count)) fail('购买数量超过限购');
    const raw = result(await provider.buyGoods(id, goodsId, count, number(goods.price)));
    return { ...raw, get_items: list(raw.get_items).map(item), cost_items: list(raw.cost_items).map(item) };
  });
}
module.exports = { registerMobileCatalogCompatRoutes, petSnapshot, calendarSnapshot, mallCatalog, mysterySnapshot, wishSnapshot, shareSnapshot, milkSnapshot };
