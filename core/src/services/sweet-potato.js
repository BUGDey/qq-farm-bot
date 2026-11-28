const { SWEET_POTATO_WINDOW, SWEET_POTATO_SEED_ID: SEED_ID, isSweetPotatoActive } = require('../config/sweet-potato');
const { sendMsgAsync, isConnected, getUserState } = require('../utils/network');
const { types } = require('../utils/proto');
const { getServerTimeSec, toNum } = require('../utils/utils');
const { getBag, getBagItems } = require('./warehouse');
const { ranchSession } = require('./ranch-session');
const { withAutomationLock, detachedAutomation, getAutomationLockStats, hasManualIntent } = require('./automation-lock');

const { getItemById, getItemImageById } = require('../config/gameConfig');
const { goods, priceTiers } = require('../activity-data/maple-market-20261125.json');

const GROUP_ID = 2026111707;
const ACTIVITY_ID = 2026111708;
const HONEY_ID = 1032;
const CLAIM_CMD = 91;
const SERVICE = 'gamepb.activitypb.ActivityService';

// 价格档位按实际到手价（基础价 + 暴击）落档；超出区间时归入最近的较低档。
const sortedPriceTiers = [...priceTiers].sort((a, b) => a.min - b.min);
const resolvePriceTier = price => {
    const value = toNum(price);
    if (!(value > 0) || !sortedPriceTiers.length) return null;
    const exact = sortedPriceTiers.find(({ min, max }) => min <= value && value <= max);
    if (exact) return exact.name;
    let fallback = sortedPriceTiers[0];
    for (const tier of sortedPriceTiers) {
        if (value < tier.min) break;
        fallback = tier;
    }
    return fallback?.name || null;
};

let pendingClaim;
let retryAfter = 0;
let marketWritePending = false;
let marketRetryAfter = 0;
function normalizeSweetPotato(node, now = getServerTimeSec()) {
    if (toNum(node?.activity?.id) !== ACTIVITY_ID || !node.sweet_potato?.claims) {
        throw new Error('以薯换福活动数据暂不可用');
    }
    const { activity, sweet_potato: state } = node;
    const startTime = toNum(activity.start_time);
    const endTime = toNum(activity.end_time);
    const settleTime = toNum(activity.settle_start_time);
    const settlement = settleTime >= startTime && settleTime <= endTime && now >= settleTime;
    const active = isSweetPotatoActive(now) && (activity.visible === true || settlement)
        && startTime === SWEET_POTATO_WINDOW.startTime && endTime === SWEET_POTATO_WINDOW.endTime;
    return {
        active,
        settlement,
        startTime: startTime * 1000,
        endTime: endTime * 1000,
        phase: settlement ? 'settlement' : active ? 'active' : now < startTime ? 'upcoming' : 'ended',
        seedClaimed: state.claims.seed_claimed === true,
        // protobufjs exposes omitted booleans as prototype defaults. Only an own
        // false red dot closes the entry; claims remains the source of claim state.
        canClaimSeed: active && !settlement && state.claims.seed_claimed !== true
            && !(Object.prototype.hasOwnProperty.call(state.red_dots || {}, 'seed_unclaimed') && state.red_dots.seed_unclaimed === false),
        shared: state.claims.shared === true,
        // red_dots.share_unclaimed 不是所有平台都会下发（微信账号可能缺这个字段），
        // 严格要求 === true 会让分享暴击永远走不到触发分支；缺省按"可分享"处理，
        // 只在服务端明确返回 false 时才认定入口关闭（与参考实现的 active && !shared 一致）。
        canShare: active && !settlement && state.claims.shared !== true
            && !(Object.prototype.hasOwnProperty.call(state.red_dots || {}, 'share_unclaimed') && state.red_dots.share_unclaimed === false),
        boost: toNum(state.bonus_price),
        commission: toNum(state.pending_commission_coin),
        commissionCount: toNum(state.pending_commission_count),
        purchaseLogUnread: state.red_dots?.purchase_log_unread === true,
        coins: toNum(state.coins),
        priceRateBp: toNum(state.price_rate_bp),
        price: toNum(state.base_price) + toNum(state.bonus_price),
    };
}

async function readGroup(canContinue = () => true) {
    const request = types.ActivityGetGroupRequest.encode({ id: GROUP_ID }).finish();
    const { body } = await sendMsgAsync(SERVICE, 'GetGroup', request, undefined, { isCancelled: () => !isConnected() || !canContinue() });
    const { group } = types.ActivityGetGroupReply.decode(body);
    if (toNum(group?.activity?.id) !== GROUP_ID) throw new Error('以薯换福活动分组暂不可用');
    const node = group.children?.find(node => toNum(node.activity?.id) === ACTIVITY_ID);
    const progress = normalizeSweetPotato(node);
    let rules = [];
    try {
        const lines = JSON.parse(node.activity.payload || '{}').tips?.txt;
        if (Array.isArray(lines)) rules = lines.filter(line => typeof line === 'string').map(line => line.replace(/<[^>]+>/g, '').trim()).filter(Boolean);
    } catch { /* Rules are optional and do not affect availability. */ }
    return { ...progress, rules };
}

async function getSweetPotatoActivity() {
    if (!isSweetPotatoActive()) return { active: false };
    const activity = await readGroup();
    if (!activity.active) return activity;
    const [bag, catalog, quote] = await Promise.all([
        getBag(),
        getCatalog(),
        activity.settlement ? null : getQuote(getUserState().gid),
    ]);
    const items = getBagItems(bag);
    return {
        ...activity, ...catalog, quote, priceRateBp: quote?.priceRateBp ?? activity.priceRateBp,
        serverTime: getServerTimeSec() * 1000,
        seeds: stock(items, SEED_ID),
        honey: stock(items, HONEY_ID),
        sellableHoney: stock(items.filter(item => !item.locked), HONEY_ID),
    };
}

async function claimSweetPotatoSeeds(canContinue = () => true) {
    const allowed = () => isSweetPotatoActive() && isConnected() && canContinue();
    if (!allowed()) throw new Error('账号未运行或以薯换福当前不可用');
    if (pendingClaim) return pendingClaim;
    if (marketWritePending) throw new Error('活动操作正在处理');
    pendingClaim = (async () => {
        const state = await readGroup(canContinue);
        if (!state.active || !allowed()) throw new Error('以薯换福当前不可领取');
        if (state.seedClaimed || !state.canClaimSeed || state.settlement) return { changed: false };
        if (Date.now() < retryAfter) throw new Error('上次领取结果待确认，请稍后刷新');
        const request = types.ActivityOperateRequest.encode({
            id: ACTIVITY_ID, cmd: CLAIM_CMD, sweet_potato_seed_claim: {},
        }).finish();
        retryAfter = Date.now() + 300_000;
        const { body } = await sendMsgAsync(SERVICE, 'Operate', request, undefined, { isCancelled: () => !allowed() });
        const reply = types.ActivityOperateReply.decode(body);
        const reward = reply.sweet_potato_seed_claim?.rewards?.find(item => toNum(item.id) === SEED_ID);
        if (toNum(reply.id) !== ACTIVITY_ID || reply.cmd !== CLAIM_CMD || toNum(reward?.count) <= 0
            || !normalizeSweetPotato(reply.group).seedClaimed) {
            throw new Error('领取结果待确认，请刷新活动');
        }
        retryAfter = 0;
        return { changed: true, count: toNum(reward.count) };
    })();
    try {
        return await pendingClaim;
    } finally {
        pendingClaim = null;
    }
}

const marketOperations = {
    shop: [92, 'maple_market_get_shop'],
    sale: [93, 'maple_market_sell'],
    records: [95, 'maple_market_get_purchase_log'],
    exchange: [96, 'maple_market_exchange'],
    catalog: [97, 'maple_market_get_goods_list'],
    share: [98, 'maple_market_share_boost'],
    commission: [99, 'maple_market_claim_commission'],
};

const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

async function operateMarket(action, params, write = false, canContinue = () => true) {
    if (!isSweetPotatoActive() || !isConnected() || !canContinue()) throw new Error('以薯换福当前不可用');
    const [cmd, field] = marketOperations[action];
    const request = types.MapleMarketOperateRequest.encode({
        id: ACTIVITY_ID, cmd, ...(action === 'commission' ? {} : { [field]: params ?? {} }),
    }).finish();
    if (write) marketRetryAfter = Date.now() + 300_000;
    const { body } = await sendMsgAsync(SERVICE, 'Operate', request, undefined, {
        isCancelled: () => !isConnected() || !isSweetPotatoActive() || !canContinue(),
    });
    const reply = types.ActivityOperateReply.decode(body);
    if (toNum(reply.id) !== ACTIVITY_ID || reply.cmd !== cmd
        || toNum(reply.group?.activity?.id) !== ACTIVITY_ID || !reply[field]) {
        throw new Error(write ? '操作结果待核对，请刷新活动状态' : '以薯换福返回数据不完整');
    }
    return { result: reply[field], state: reply.group.sweet_potato };
}

function stock(items, id) {
    return items.reduce((total, item) => toNum(item.id) === id ? total + toNum(item.count) : total, 0);
}

async function getQuote(gid, canContinue = () => true) {
    if (!positiveInteger(gid)) throw new Error('铺主无效');
    const { result, state } = await operateMarket('shop', { target_gid: gid }, false, canContinue);
    if (!result.shop) return null;
    const { shop } = result;
    if (toNum(shop.owner?.gid) !== gid) throw new Error('报价回包中的铺主不一致');
    const basePrice = toNum(shop.base_price);
    const boost = toNum(shop.boost_value);
    return {
        gid, basePrice, boost, unitPrice: basePrice + boost,
        priceRateBp: toNum(state?.price_rate_bp),
        complete: basePrice > 0 && boost > 0,
        tier: resolvePriceTier(basePrice + boost),
        ownerName: shop.owner?.name || '',
        remaining: toNum(shop.remain_quota), canSell: result.can_sell === true,
    };
}

async function getCatalog(canContinue = () => true) {
    const { result } = await operateMarket('catalog', {}, false, canContinue);
    const offers = result.goods.map(row => {
        const id = toNum(row.goods_id);
        const definition = goods.find(item => item.id === id);
        const limitType = toNum(row.limit_type);
        const purchased = toNum(limitType === 1 ? row.purchased_daily : row.purchased_total);
        const items = (definition?.items || []).map(item => {
            const meta = getItemById(item.id);
            const description = String(meta?.desc || meta?.effectDesc || '').trim();
            return {
                ...item, name: meta?.name || `物品 #${item.id}`, image: getItemImageById(item.id),
                ...(description ? { description } : {}),
            };
        });
        // 商品说明由奖励物品的说明拼接，供 App 在兑换页展示。
        const description = items.map(item => item.description || '').filter(Boolean).join('\n');
        return {
            id, name: definition?.name || `商品 #${id}`,
            items,
            ...(description ? { description } : {}),
            price: toNum(row.activity_coin_price), limitType, limitTimes: limitType ? toNum(row.limit_times) : null,
            remaining: limitType ? Math.max(0, toNum(row.limit_times) - purchased) : null,
            exchangeable: !!definition && row.exchangeable === true,
        };
    });
    return { offers, coins: toNum(result.activity_coin) };
}

async function trade(action, input, canContinue = () => true) {
    if (!isSweetPotatoActive() || !isConnected()) throw new Error('以薯换福当前不可用');
    if (pendingClaim || marketWritePending) throw new Error('活动操作正在处理');
    if (Date.now() < marketRetryAfter) throw new Error('上次操作结果待核对，请稍后刷新');
    marketWritePending = true;
    try {
        const progress = await readGroup(canContinue);
        if (!progress.active || !canContinue()) throw new Error('以薯换福当前不可用');
        let outcome;
        if (action === 'commission') {
            if (progress.commission <= 0) return { ok: true, message: '当前没有可领取的小铺提成' };
            const { result, state } = await operateMarket('commission', {}, true, canContinue);
            const coins = toNum(result.claimed_coin);
            if (!positiveInteger(coins) || !state || toNum(state.coins) !== toNum(result.activity_coin)
                || toNum(state.pending_commission_coin) !== 0) throw new Error('提成领取结果待核对');
            outcome = {
                claimedCoin: coins, claimedCount: toNum(result.claimed_count),
                coinBalance: toNum(state.coins), message: `已领取 ${coins} 福气币`,
            };
        } else {
            if (typeof input === 'function') input = await input(progress);
            if (!input) return { ok: true, changed: false };
            const { count, expectedUnitPrice } = input;
            if (!positiveInteger(count) || !positiveInteger(expectedUnitPrice)
                || !positiveInteger(count * expectedUnitPrice)) throw new Error('数量或价格无效');
            outcome = action === 'sell'
                ? await sell(input, progress, canContinue)
                : await exchange(input, canContinue);
        }
        marketRetryAfter = 0;
        return { ok: true, changed: true, ...outcome };
    } finally {
        marketWritePending = false;
    }
}

async function sell({ gid, count, expectedUnitPrice }, progress, canContinue) {
    if (progress.settlement) throw new Error('当前阶段无法出售蜜薯');
    const ownGid = getUserState().gid;
    const target = gid ?? ownGid;
    if (target !== ownGid) throw new Error('仅支持向自家小铺出售蜜薯');
    const [quote, bag] = await Promise.all([getQuote(target, canContinue), getBag()]);
    if (!quote?.canSell || quote.unitPrice !== expectedUnitPrice) {
        throw Object.assign(new Error('收购价已变化或小铺暂不可收购'), { code: 'SWEET_POTATO_QUOTE_CHANGED' });
    }
    if (count > stock(getBagItems(bag).filter(item => !item.locked), HONEY_ID)) throw new Error('蜜薯库存不足');
    if (!isConnected() || !canContinue()) throw new Error('以薯换福当前不可用');
    const { result, state } = await operateMarket('sale', { target_gid: target, sell_count: count }, true, canContinue);
    const income = toNum(result.activity_coin_income);
    if (!state || toNum(result.sold_count) !== count || toNum(result.final_price) !== expectedUnitPrice
        || income !== count * expectedUnitPrice || toNum(result.activity_coin) !== toNum(state.coins)) {
        throw new Error('出售结果待核对，请刷新活动状态');
    }
    return {
        sold: count, unitPrice: expectedUnitPrice, income,
        coinBalance: toNum(state.coins), remainingQuota: toNum(result.remain_quota),
        message: `已出售 ${count} 个蜜薯，获得 ${income} 福气币`,
    };
}

async function exchange({ goodsId, count, expectedUnitPrice, beforeSubmit }, canContinue) {
    const catalog = await getCatalog(canContinue);
    const offer = catalog.offers.find(row => row.id === goodsId);
    const cost = count * expectedUnitPrice;
    if (!offer?.exchangeable || offer.price !== expectedUnitPrice) throw new Error('商品暂不可兑换或价格已变化');
    if (offer.remaining !== null && count > offer.remaining) throw new Error('兑换数量超过剩余限购');
    if (cost > catalog.coins) throw new Error('福气币不足');
    if (beforeSubmit) await beforeSubmit(catalog, offer);
    const { result, state } = await operateMarket('exchange', { goods_id: goodsId, exchange_count: count }, true, canContinue);
    if (!state || toNum(result.activity_coin_cost) !== cost || toNum(result.activity_coin) !== toNum(state.coins)
        || result.items.some(item => !offer.items.some(reward => reward.id === toNum(item.id)))
        || !offer.items.every(item => stock(result.items, item.id) === item.count * count)) {
        throw new Error('兑换结果待核对，请刷新活动状态');
    }
    const purchased = toNum(offer.limitType === 1 ? result.purchased_daily : result.purchased_total);
    const remaining = offer.remaining === null ? null
        : purchased > 0 ? Math.max(0, (offer.limitTimes ?? 0) - purchased)
            : Math.max(0, offer.remaining - count);
    return {
        goodsId, count, cost, coinBalance: toNum(state.coins), remaining,
        items: offer.items.map(item => ({ ...item, count: toNum(item.count) * count })),
        message: `已兑换 ${offer.name} × ${count}`,
    };
}

async function getRecords() {
    const { result } = await operateMarket('records');
    return result.records.map(row => {
        const sellerGid = toNum(row.seller_gid);
        return {
            timestamp: toNum(row.timestamp) * 1000, sellerGid,
            sellerName: row.seller_name || `GID:${sellerGid}`,
            sellerAvatar: row.seller_avatar || '', sellerLevel: toNum(row.seller_level),
            soldCount: toNum(row.sold_count), income: toNum(row.income), commission: toNum(row.commission),
        };
    }).sort((a, b) => b.timestamp - a.timestamp);
}

// Activity action and share report are separate receipts; neither failure is hidden.
async function reportShareBoost(canContinue = () => true) {
    try {
        const share = require('./share');
        if (!canContinue()) throw new Error('分享已取消');
        if (typeof share.checkCanShare !== 'function') throw new Error('分享检查接口不可用');
        const check = await share.checkCanShare();
        if (!canContinue()) throw new Error('分享已取消');
        if (check?.can_share !== true) throw new Error('当前分享入口不可用（CheckCanShare 未确认可分享）');
        if (typeof share.reportActivityShare !== 'function') throw new Error('分享上报接口不可用');
        await share.reportActivityShare(28, 2017);
        return { reported: true, error: '' };
    } catch (error) {
        return { reported: false, error: String(error?.message || '分享上报失败') };
    }
}

async function shareBoost(progress, canContinue = () => true) {
    if (!progress.active || progress.settlement || !canContinue()) throw new Error('以薯换福当前不可用');
    if (!progress.canShare) return { ok: true, changed: false,
        message: progress.shared ? '今日分享暴击已触发' : '当前不可触发分享暴击' };
    const { result, state } = await operateMarket('share', {}, true, canContinue);
    // Complete the protocol sequence before validating the resulting bonus: some
    // servers only publish the final activity state after ReportShare.
    const report = await reportShareBoost(canContinue);
    let boost = toNum(result.boost_value);
    let finalPrice = toNum(result.final_price);
    let confirmed = boost > 0 && finalPrice > 0 && state?.claims?.shared === true && toNum(state.bonus_price) === boost;
    if (!confirmed && report.reported && canContinue()) {
        const refreshed = await readGroup(canContinue);
        confirmed = refreshed.shared && refreshed.boost > 0;
        if (confirmed) { boost = refreshed.boost; finalPrice = refreshed.price; }
    }
    if (!confirmed) throw new Error(`分享暴击结果待核对${report.error ? `；分享上报失败：${report.error}` : ''}`);
    return {
        ok: true, changed: true, boost, finalPrice,
        priceRateBp: toNum(result.price_rate_bp) || toNum(state?.price_rate_bp),
        seed: toNum(result.seed?.count) > 0 ? { id: toNum(result.seed.id), count: toNum(result.seed.count), name: '红薯种子' } : null,
        shareReported: report.reported, shareReportError: report.error,
        price: finalPrice,
        message: report.error ? `分享暴击已触发，但分享上报失败：${report.error}` : `分享暴击成功，收购价 +${boost} 福气币`,
    };
}

async function operateSweetPotato(action, input = {}) {
    if (action === 'claim') return { ok: true, ...await claimSweetPotatoSeeds() };
    if (!isSweetPotatoActive() || !isConnected()) throw new Error('以薯换福当前不可用');
    if (['commission', 'sell', 'exchange'].includes(action)) return trade(action, input);
    const progress = await readGroup();
    if (!progress.active) throw new Error('以薯换福当前不可用');
    if (action === 'share') return shareBoost(progress);
    if (action === 'records') return { ok: true, records: await getRecords() };
    throw new Error('当前阶段无法执行此操作');
}

let nextAutomationCheck = 0;
let automationRunning = false;
// Runtime state is account-scoped; a new process intentionally starts a new ledger.
const automationLedgers = new Map();

function automationConfig(value = {}) {
    const interval = Number(value.commissionIntervalHours);
    return {
        enabled: value.enabled !== false,
        commissionIntervalHours: Number.isFinite(interval) && interval > 0 ? interval : 6,
        exchangePriority: Array.isArray(value.exchangePriority)
            ? [...new Set(value.exchangePriority.filter(id => positiveInteger(id) && goods.some(row => row.id === id)))]
            : [1, 2, 6, 7, 8, 9, 5, 10, 4, 3],
    };
}

function automationClock() {
    const seconds = getServerTimeSec();
    const shifted = new Date((seconds + 8 * 3600) * 1000);
    return { day: shifted.toISOString().slice(0, 10), minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(), seconds };
}

function manualWaiting() {
    const account = String(process.env.FARM_ACCOUNT_ID || 'default');
    // 手动意图一登记就视为"有人在操作"，自动任务立即停止推进；不一定要等到对方排进锁队列。
    return hasManualIntent(account) || getAutomationLockStats().some(lock =>
        lock.accountId === account && lock.waiting > 0);
}

// 每天只提示一次未执行的分享原因，避免每分钟轮询刷屏，又让用户能在活动日志里看到为什么没分享。
function noticeOnce(ledger, day, key, message) {
    const field = `${key}NoticeDay`;
    if (ledger[field] === day) return undefined;
    ledger[field] = day;
    return { changed: true, message };
}

async function shareSweetPotato(allowed, ledger, day) {
    const progress = await readGroup(allowed);
    if (!allowed() || !progress.active || progress.settlement) return;
    if (ledger.shareRetryAfter > Date.now()) return;
    if (progress.shared) {
        if (ledger.shareReportPending) {
            ledger.shareRetryAfter = Date.now() + 300_000;
            const report = await reportShareBoost(allowed);
            if (!report.reported) throw new Error(`分享上报失败：${report.error}`);
            ledger.shareReportPending = false;
        }
        if (ledger.shareDay === day) return;
        ledger.shareDay = day;
        return { changed: true, message: '今日分享暴击已触发，无需重复分享' };
    }
    if (!progress.canShare) return noticeOnce(ledger, day, 'share', '分享暴击未执行：服务端未开放分享入口，稍后自动重试');
    if (ledger.shareAttemptDay === day) return noticeOnce(ledger, day, 'shareUncertain', '上次分享暴击结果待核对，已暂停重复触发，请刷新活动状态核实');
    if (!allowed()) return;
    // Mark before sending: uncertain receipts must not trigger a mutation loop.
    ledger.shareAttemptDay = day;
    ledger.shareRetryAfter = Date.now() + 300_000;
    ledger.shareReportPending = true;
    const result = await shareBoost(progress, allowed);
    ledger.shareReportPending = result.shareReported !== true;
    if (result.shareReportError) throw new Error(`分享暴击已触发，但分享上报失败：${result.shareReportError}`);
    if (result.changed) ledger.shareDay = day;
    return result;
}

async function exchangeAutomaticGoods(allowed, priority, ledger, persist) {
    if (ledger.exchangeAwaiting) {
        const catalog = await getCatalog(allowed);
        const pending = ledger.exchangeAwaiting;
        const offer = catalog.offers.find(row => row.id === pending.goodsId);
        // An uncertain purchase is never retried. Both balance and a limited
        // offer's counter must prove its completion before the queue can resume.
        if (!offer || pending.remaining === null || catalog.coins !== pending.coins - pending.cost
            || offer.remaining !== pending.remaining - pending.count) throw new Error('上次兑换结果待人工核对，已停止自动兑换');
        ledger.exchangeAwaiting = null;
        await persist();
    }
    if (!ledger.sold) return;
    let exchanged = 0;
    for (const goodsId of priority) {
        if (!allowed()) return;
        const catalog = await getCatalog(allowed);
        const offer = catalog.offers.find(row => row.id === goodsId);
        if (!offer?.exchangeable || !positiveInteger(offer.price)) continue;
        const count = Math.min(Math.floor(catalog.coins / offer.price), offer.remaining ?? Number.MAX_SAFE_INTEGER);
        if (!positiveInteger(count)) continue;
        await trade('exchange', { goodsId, count, expectedUnitPrice: offer.price, beforeSubmit: async (current, row) => {
            ledger.exchangeAwaiting = { goodsId, coins: current.coins, remaining: row.remaining, count, cost: count * row.price };
            await persist();
        } }, allowed);
        ledger.exchangeAwaiting = null;
        await persist();
        exchanged += count;
    }
    if (allowed()) { ledger.exchangeDone = true; await persist(); }
    return exchanged ? { changed: true, message: `售后已按优先级兑换 ${exchanged} 件商品` } : undefined;
}

function runSweetPotatoAutomation(options) {
    // Account lock must precede the farm scene lease, even when started by a timer lease.
    return detachedAutomation(() => ranchSession.detached(() => runAutomaticActions(options)));
}

async function runAutomaticActions({ getSettings = () => ({}), getConfig = () => ({}), getRuntime = () => ({}), setRuntime = () => {}, canRun = () => true, report = () => {} }) {
    const epoch = ranchSession.getEpoch();
    const configNow = () => automationConfig(getConfig() || {});
    const canRunNow = () => ranchSession.getEpoch() === epoch && isSweetPotatoActive() && isConnected() && canRun() && configNow().enabled;
    if (!canRunNow() || automationRunning || Date.now() < nextAutomationCheck) return;
    const account = `${process.env.FARM_ACCOUNT_ID || 'default'}:${getUserState().gid}`;
    const clock = automationClock();
    let ledger = automationLedgers.get(account);
    if (!ledger) { ledger = { commissionAt: null, ...(getRuntime() || {}) }; automationLedgers.set(account, ledger); }
    if (ledger.day !== clock.day) {
        Object.assign(ledger, { day: clock.day, sold: false, saleAttempted: false, exchangeDone: false,
            shareReportPending: false, shareRetryAfter: 0, shareAttemptDay: '' });
    }
    const persist = () => setRuntime({ day: ledger.day, saleAttempted: ledger.saleAttempted === true,
        sold: ledger.sold === true, exchangeDone: ledger.exchangeDone === true, commissionAt: ledger.commissionAt,
        exchangeAwaiting: ledger.exchangeAwaiting || null });
    const config = configNow();
    const enabled = key => getSettings()[key] === true;
    const actions = [
        ['sweet_potato_seed_claim', '自动领种子', () => true, allowed => claimSweetPotatoSeeds(allowed)],
        ['sweet_potato_commission_claim', '自动领提成', () => ledger.commissionAt === null || clock.seconds >= ledger.commissionAt + config.commissionIntervalHours * 3600, async allowed => {
            ledger.commissionAt = clock.seconds;
            await persist();
            return trade('commission', {}, allowed);
        }],
        ['sweet_potato_auto_share', '分享暴击状态', () => ledger.shareDay !== clock.day, allowed => shareSweetPotato(allowed, ledger, clock.day)],
        ['sweet_potato_auto_exchange', '售后自动兑换', () => !!ledger.exchangeAwaiting || (ledger.sold && !ledger.exchangeDone), allowed => exchangeAutomaticGoods(allowed, configNow().exchangePriority, ledger, persist)],
    ];
    nextAutomationCheck = Date.now() + 60_000;
    automationRunning = true;
    try {
        for (const [key, title, due, run] of actions) {
            const allowed = () => canRunNow() && !manualWaiting() && (!key || enabled(key));
            if (!allowed() || !due() || pendingClaim || marketWritePending) continue;
            try {
                const result = await withAutomationLock(`sweet-potato.${key || title}`, () => ranchSession.inFarm(() => {
                    if (allowed() && !pendingClaim && !marketWritePending) return run(allowed);
                }), { lockTimeoutMs: 30000, taskTimeoutMs: 120000 });
                if (result?.changed) report(title, result.message || `领取红薯种子 ×${result.count}`);
            } catch (error) {
                if (allowed()) report(title, error.message, true);
            }
        }
    } finally {
        automationRunning = false;
    }
}

module.exports = { normalizeSweetPotato, getSweetPotatoActivity, claimSweetPotatoSeeds, operateSweetPotato, readSweetPotatoProgress: readGroup, runSweetPotatoAutomation };
