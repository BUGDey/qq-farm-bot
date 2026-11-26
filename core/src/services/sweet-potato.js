const { SWEET_POTATO_WINDOW, SWEET_POTATO_SEED_ID: SEED_ID, isSweetPotatoActive } = require('../config/sweet-potato');
const { sendMsgAsync, isConnected, getUserState } = require('../utils/network');
const { types } = require('../utils/proto');
const { getServerTimeSec, toNum } = require('../utils/utils');
const { getBag, getBagItems } = require('./warehouse');
const { ranchSession } = require('./ranch-session');
const { withAutomationLock, detachedAutomation, getAutomationLockStats } = require('./automation-lock');

const { getItemById, getItemImageById } = require('../config/gameConfig');
const { goods, priceTiers } = require('../activity-data/maple-market-20261125.json');

const GROUP_ID = 2026111707;
const ACTIVITY_ID = 2026111708;
const HONEY_ID = 1032;
const CLAIM_CMD = 91;
const SERVICE = 'gamepb.activitypb.ActivityService';

let pendingClaim;
let retryAfter = 0;
let marketWritePending = false;
let pendingShareDay = '';
let marketRetryAfter = 0;
let quoteCacheDay = '';
const completeQuotes = new Map();
const quoteDayFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });

function normalizeSweetPotato(node, now = getServerTimeSec()) {
    if (toNum(node?.activity?.id) !== ACTIVITY_ID || !node.sweet_potato?.claims) {
        throw new Error('以薯换福活动数据暂不可用');
    }
    const { activity, sweet_potato: state } = node;
    const startTime = toNum(activity.start_time);
    const endTime = toNum(activity.end_time);
    const settleTime = toNum(activity.settle_start_time);
    const settlement = settleTime >= startTime && settleTime <= endTime && now >= settleTime;
    return {
        active: isSweetPotatoActive(now) && (activity.visible === true || settlement)
            && startTime === SWEET_POTATO_WINDOW.startTime && endTime === SWEET_POTATO_WINDOW.endTime,
        settlement,
        seedClaimed: state.claims.seed_claimed === true,
        canClaimSeed: state.red_dots?.seed_unclaimed === true && !state.claims.seed_claimed,
        shared: state.claims.shared === true,
        canShare: state.red_dots?.share_unclaimed === true,
        boost: toNum(state.bonus_price),
        commission: toNum(state.pending_commission_coin),
        commissionCount: toNum(state.pending_commission_count),
        purchaseLogUnread: state.red_dots?.purchase_log_unread === true,
        coins: toNum(state.coins),
        price: toNum(state.base_price) + toNum(state.bonus_price),
    };
}

async function readGroup() {
    const request = types.ActivityGetGroupRequest.encode({ id: GROUP_ID }).finish();
    const { body } = await sendMsgAsync(SERVICE, 'GetGroup', request);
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
        ...activity, ...catalog, quote, serverTime: getServerTimeSec() * 1000,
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
        const state = await readGroup();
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
    share: [98, 'maple_market_share'],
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
        isCancelled: () => !isSweetPotatoActive() || !canContinue(),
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

async function getQuote(gid) {
    if (!positiveInteger(gid)) throw new Error('铺主无效');
    const { result } = await operateMarket('shop', { target_gid: gid });
    if (!result.shop) return null;
    const { shop } = result;
    if (toNum(shop.owner?.gid) !== gid) throw new Error('报价回包中的铺主不一致');
    const basePrice = toNum(shop.base_price);
    const boost = toNum(shop.boost_value);
    return {
        gid, basePrice, boost, unitPrice: basePrice + boost,
        complete: basePrice > 0 && boost > 0,
        tier: priceTiers.find(({ min, max }) => basePrice >= min && basePrice <= max)?.name || null,
        ownerName: shop.owner?.name || '',
        remaining: toNum(shop.remain_quota), canSell: result.can_sell === true,
    };
}

async function getCatalog() {
    const { result } = await operateMarket('catalog');
    const offers = result.goods.map(row => {
        const id = toNum(row.goods_id);
        const definition = goods.find(item => item.id === id);
        const limitType = toNum(row.limit_type);
        const purchased = toNum(limitType === 1 ? row.purchased_daily : row.purchased_total);
        return {
            id, name: definition?.name || `商品 #${id}`,
            items: (definition?.items || []).map(item => ({
                ...item, name: getItemById(item.id)?.name || `物品 #${item.id}`, image: getItemImageById(item.id),
            })),
            price: toNum(row.activity_coin_price), limitType, limitTimes: limitType ? toNum(row.limit_times) : null,
            remaining: limitType ? Math.max(0, toNum(row.limit_times) - purchased) : null,
            exchangeable: !!definition && [0, 1, 2].includes(limitType) && row.exchangeable === true,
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
        const progress = await readGroup();
        if (!progress.active || !canContinue()) throw new Error('以薯换福当前不可用');
        let outcome;
        if (action === 'commission') {
            if (progress.commission <= 0) return { ok: true, message: '当前没有可领取的小铺提成' };
            const { result, state } = await operateMarket('commission', {}, true, canContinue);
            const coins = toNum(result.claimed_coin);
            if (!positiveInteger(coins) || !state || toNum(state.coins) !== toNum(result.activity_coin)
                || toNum(state.pending_commission_coin) !== 0) throw new Error('提成领取结果待核对');
            outcome = { message: `已领取 ${coins} 福气币` };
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
    if (target !== ownGid) {
        const friends = await require('./friend').getFriendsList();
        if (!friends.some(friend => friend.gid === target)) throw new Error('当前账号没有此好友');
    }
    const [quote, bag] = await Promise.all([getQuote(target), getBag()]);
    if (!quote?.canSell || quote.unitPrice !== expectedUnitPrice) {
        throw Object.assign(new Error('收购价已变化或小铺暂不可收购'), { code: 'SWEET_POTATO_QUOTE_CHANGED' });
    }
    if (target !== ownGid && count > quote.remaining) {
        throw Object.assign(new Error('好友小铺剩余接收额度不足'), { code: 'SWEET_POTATO_QUOTE_CHANGED' });
    }
    if (count > stock(getBagItems(bag).filter(item => !item.locked), HONEY_ID)) throw new Error('蜜薯库存不足');
    completeQuotes.delete(target);
    const { result, state } = await operateMarket('sale', { target_gid: target, sell_count: count }, true, canContinue);
    const income = toNum(result.activity_coin_income);
    if (!state || toNum(result.sold_count) !== count || toNum(result.final_price) !== expectedUnitPrice
        || income !== count * expectedUnitPrice || toNum(result.activity_coin) !== toNum(state.coins)) {
        throw new Error('出售结果待核对，请刷新活动状态');
    }
    return { sold: count, income, remainingQuota: toNum(result.remain_quota), message: `已出售 ${count} 个蜜薯，获得 ${income} 福气币` };
}

async function exchange({ goodsId, count, expectedUnitPrice }, canContinue) {
    const catalog = await getCatalog();
    const offer = catalog.offers.find(row => row.id === goodsId);
    const cost = count * expectedUnitPrice;
    if (!offer?.exchangeable || offer.price !== expectedUnitPrice) throw new Error('商品暂不可兑换或价格已变化');
    if (offer.remaining !== null && count > offer.remaining) throw new Error('兑换数量超过剩余限购');
    if (cost > catalog.coins) throw new Error('福气币不足');
    const { result, state } = await operateMarket('exchange', { goods_id: goodsId, exchange_count: count }, true, canContinue);
    if (!state || toNum(result.activity_coin_cost) !== cost || toNum(result.activity_coin) !== toNum(state.coins)
        || result.items.some(item => !offer.items.some(reward => reward.id === toNum(item.id)))
        || !offer.items.every(item => stock(result.items, item.id) === item.count * count)) {
        throw new Error('兑换结果待核对，请刷新活动状态');
    }
    return { count, cost, message: `已兑换 ${offer.name} × ${count}` };
}

async function getRecords() {
    const { result } = await operateMarket('records');
    return result.records.map(row => ({
        timestamp: toNum(row.timestamp) * 1000, sellerGid: toNum(row.seller_gid),
        sellerName: row.seller_name || '好友', sellerLevel: toNum(row.seller_level),
        soldCount: toNum(row.sold_count), income: toNum(row.income), commission: toNum(row.commission),
    })).sort((a, b) => b.timestamp - a.timestamp);
}

async function getFriendQuotes(offset, canContinue = () => true, fresh = false, deadline = Date.now() + 5_000) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('好友比价页码无效');
    const friends = await require('./friend').getFriendsList();
    const day = quoteDayFormatter.format(getServerTimeSec() * 1000);
    if (day !== quoteCacheDay) {
        completeQuotes.clear();
        quoteCacheDay = day;
    }
    // Yield between RPCs: a single game request already has a 20s network
    // timeout. Do not multiply that wait by ten or shorten it (which disconnects
    // the game session on timeout). Always allow one row so slow pages advance.
    const page = friends.slice(offset, offset + 10);
    const rows = [];
    for (const friend of page) {
        if (!isSweetPotatoActive() || !canContinue() || (rows.length && Date.now() >= deadline)) break;
        try {
            const cached = fresh ? null : completeQuotes.get(friend.gid);
            const quote = cached || await getQuote(friend.gid);
            if (quote?.complete && !cached) completeQuotes.set(friend.gid, quote);
            rows.push({ name: friend.name, gid: friend.gid, quote, reused: !!cached });
        } catch {
            rows.push({ name: friend.name, gid: friend.gid, quote: null });
        }
    }
    const next = offset + rows.length;
    return { rows, total: friends.length, nextOffset: next < friends.length ? next : null };
}

async function operateSweetPotato(action, input = {}) {
    if (action === 'claim') return { ok: true, ...await claimSweetPotatoSeeds() };
    if (!isSweetPotatoActive() || !isConnected()) throw new Error('以薯换福当前不可用');
    if (['commission', 'sell', 'exchange'].includes(action)) return trade(action, input);
    const quoteDeadline = Date.now() + 5_000;
    const progress = await readGroup();
    if (!progress.active) throw new Error('以薯换福当前不可用');
    if (action === 'records') return { ok: true, records: await getRecords() };
    if (action === 'quotes' && !progress.settlement) return { ok: true, ...await getFriendQuotes(input.offset ?? 0, undefined, false, quoteDeadline) };
    throw new Error('当前阶段无法执行此操作');
}

let nextAutomationCheck = 0;
let automationRunning = false;

async function selectAutomaticSale(canContinue) {
    const owned = stock(getBagItems(await getBag()).filter(item => !item.locked), HONEY_ID);
    if (!owned || !canContinue()) return null;
    const own = await getQuote(getUserState().gid);
    const ownSale = own?.canSell && positiveInteger(own.unitPrice)
        ? { count: owned, expectedUnitPrice: own.unitPrice }
        : null;
    let best = ownSale;
    try {
        let offset = 0;
        const mayCompare = () => canContinue() && !getAutomationLockStats().some(lock =>
            lock.accountId === String(process.env.FARM_ACCOUNT_ID || 'default') && lock.waiting > 0);
        while (offset !== null && mayCompare()) {
            const page = await getFriendQuotes(offset, mayCompare, true);
            for (const { gid, quote } of page.rows) {
                if (quote?.canSell && quote.tier === '超高价' && quote.remaining > 0 && positiveInteger(quote.unitPrice)
                    && quote.unitPrice > (best?.expectedUnitPrice ?? 0)) {
                    best = { gid, count: Math.min(owned, quote.remaining), expectedUnitPrice: quote.unitPrice };
                }
            }
            offset = page.nextOffset;
        }
    } catch {
        // The personal shop remains available when the friend directory cannot be read.
    }
    // A manual request waiting for this account must get its turn before any
    // sale is submitted. The next timer may compare again; never retry a sale.
    if (getAutomationLockStats().some(lock => lock.accountId === String(process.env.FARM_ACCOUNT_ID || 'default') && lock.waiting > 0)) return null;
    return { best, ownSale };
}

async function shareSweetPotato(allowed) {
    if (pendingClaim || marketWritePending || Date.now() < marketRetryAfter) return;
    marketWritePending = true;
    try {
        const progress = await readGroup();
        const day = quoteDayFormatter.format(getServerTimeSec() * 1000);
        const pending = pendingShareDay === day;
        if (!progress.active || progress.settlement || !allowed()
            || (!pending && (progress.shared || !progress.canShare))) return;
        const options = { isCancelled: () => !allowed() };
        const rpc = (method, request) => sendMsgAsync('gamepb.sharepb.ShareService', method, request, undefined, options);
        let rewarded = false;
        if (!pending) {
            const { result, state } = await operateMarket('share', {}, true, allowed);
            if (!state?.claims?.shared) throw new Error('分享前置结果待核对');
            rewarded = result.rewards.some(item => toNum(item.count) > 0);
            pendingShareDay = day;
        }
        if (!allowed()) return;
        const check = await rpc('CheckCanShare', types.CheckCanShareRequest.encode({}).finish());
        if (!types.CheckCanShareReply.decode(check.body).can_share || !allowed()) return;
        marketRetryAfter = Date.now() + 300_000;
        await rpc('ReportShare', types.SweetPotatoReportShareRequest.encode({ field_1: 28, field_4: 2017 }).finish());
        if (!allowed()) return;
        const after = await readGroup();
        if (!after.shared || (!rewarded && after.boost <= 0)) throw new Error('分享加价或奖励待核对');
        pendingShareDay = '';
        marketRetryAfter = 0;
        return { changed: true, message: '已确认游戏内分享加价或奖励' };
    } finally {
        marketWritePending = false;
    }
}

function runSweetPotatoAutomation(options) {
    // The worker starts this in the background from inside its activity timer lease.
    return detachedAutomation(() => ranchSession.detached(() => runAutomaticActions(options)));
}

async function runAutomaticActions({ getSettings, canRun, report }) {
    const epoch = ranchSession.getEpoch();
    const canRunNow = () => ranchSession.getEpoch() === epoch && isSweetPotatoActive() && isConnected() && canRun();
    const actions = [
        ['sweet_potato_seed_claim', '自动领种子', allowed => claimSweetPotatoSeeds(allowed)],
        ['sweet_potato_commission_claim', '自动领提成', allowed => trade('commission', {}, allowed)],
        ['sweet_potato_auto_share', '自动分享', shareSweetPotato],
        ['sweet_potato_auto_sell', '自动出售蜜薯', async (allowed) => {
            let fallback;
            try {
                return await trade('sell', async progress => {
                    if (progress.settlement) return null;
                    const selection = await selectAutomaticSale(allowed);
                    fallback = selection?.best?.gid ? selection.ownSale : null;
                    return selection?.best;
                }, allowed);
            } catch (error) {
                if (error.code === 'SWEET_POTATO_QUOTE_CHANGED' && fallback && allowed()) {
                    return trade('sell', fallback, allowed);
                }
                throw error;
            }
        }],
        ['sweet_potato_auto_exchange', '自动兑换', allowed => trade('exchange', async () => {
            const catalog = await getCatalog();
            const offer = goods.map(definition => catalog.offers.find(row => row.id === definition.id))
                .find(row => row?.exchangeable && row.remaining !== 0 && positiveInteger(row.price) && row.price <= catalog.coins);
            return offer ? { goodsId: offer.id, count: 1, expectedUnitPrice: offer.price } : null;
        }, allowed)],
    ];
    if (!canRunNow() || automationRunning || Date.now() < nextAutomationCheck
        || !actions.some(([key]) => getSettings()[key] === true)) return;
    nextAutomationCheck = Date.now() + 60_000;
    automationRunning = true;
    try {
        for (const [key, title, run] of actions) {
            const allowed = () => canRunNow() && getSettings()[key] === true;
            if (!allowed() || pendingClaim || marketWritePending) continue;
            try {
                // Account lock must precede the scene lease. This runner was
                // detached from the activity timer and owns a fresh lock per action.
                const result = await withAutomationLock(`sweet-potato.${key}`, () => ranchSession.inFarm(() => {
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
