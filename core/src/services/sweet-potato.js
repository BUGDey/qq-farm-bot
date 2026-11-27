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
let quoteCacheDay = '';
let quoteCacheOwner = '';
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
    const active = isSweetPotatoActive(now) && (activity.visible === true || settlement)
        && startTime === SWEET_POTATO_WINDOW.startTime && endTime === SWEET_POTATO_WINDOW.endTime;
    return {
        active,
        settlement,
        startTime: startTime * 1000,
        endTime: endTime * 1000,
        phase: settlement ? 'settlement' : active ? 'active' : now < startTime ? 'upcoming' : 'ended',
        seedClaimed: state.claims.seed_claimed === true,
        canClaimSeed: active && state.red_dots?.seed_unclaimed === true && !state.claims.seed_claimed,
        shared: state.claims.shared === true,
        canShare: active && state.red_dots?.share_unclaimed === true && state.claims.shared !== true,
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

async function sell({ gid, count, expectedUnitPrice, beforeSubmit, keepCount = 0 }, progress, canContinue) {
    if (progress.settlement) throw new Error('当前阶段无法出售蜜薯');
    const ownGid = getUserState().gid;
    const target = gid ?? ownGid;
    if (target !== ownGid) {
        const friends = await require('./friend').getFriendsList();
        if (!friends.some(friend => friend.gid === target)) throw new Error('当前账号没有此好友');
    }
    const [quote, bag] = await Promise.all([getQuote(target, canContinue), getBag()]);
    if (!quote?.canSell || quote.unitPrice !== expectedUnitPrice) {
        throw Object.assign(new Error('收购价已变化或小铺暂不可收购'), { code: 'SWEET_POTATO_QUOTE_CHANGED' });
    }
    if (target !== ownGid && count > quote.remaining) {
        throw Object.assign(new Error('好友小铺剩余接收额度不足'), { code: 'SWEET_POTATO_QUOTE_CHANGED' });
    }
    if (count > Math.max(0, stock(getBagItems(bag).filter(item => !item.locked), HONEY_ID) - keepCount)) throw new Error('蜜薯库存不足或低于保留量');
    if (!isConnected() || !canContinue()) throw new Error('以薯换福当前不可用');
    if (beforeSubmit) await beforeSubmit();
    completeQuotes.delete(target);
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

async function getFriendQuotes(offset, canContinue = () => true, fresh = false, deadline = Date.now() + 5_000) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('好友比价页码无效');
    const friends = await require('./friend').getFriendsList();
    const day = quoteDayFormatter.format(getServerTimeSec() * 1000);
    const owner = `${process.env.FARM_ACCOUNT_ID || 'default'}:${getUserState().gid}`;
    if (day !== quoteCacheDay || owner !== quoteCacheOwner) {
        completeQuotes.clear();
        quoteCacheDay = day;
        quoteCacheOwner = owner;
    }
    // Yield between RPCs: a single game request already has a 20s network
    // timeout. Do not multiply that wait by ten or shorten it (which disconnects
    // the game session on timeout). Always allow one row so slow pages advance.
    const page = friends.slice(offset, offset + 10);
    const rows = [];
    for (const friend of page) {
        if (!isConnected() || !isSweetPotatoActive() || !canContinue() || (rows.length && Date.now() >= deadline)) break;
        try {
            const cached = fresh ? null : completeQuotes.get(friend.gid);
            const quote = cached || await getQuote(friend.gid, canContinue);
            if (quote?.complete && !cached) completeQuotes.set(friend.gid, quote);
            rows.push({ name: friend.name, gid: friend.gid, quote, reused: !!cached });
        } catch {
            rows.push({ name: friend.name, gid: friend.gid, quote: null });
        }
    }
    const next = offset + rows.length;
    return { rows, total: friends.length, nextOffset: next < friends.length ? next : null };
}

async function shareBoost(progress) {
    if (!progress.active || progress.settlement) throw new Error('以薯换福当前不可用');
    if (!progress.canShare) {
        return { ok: true, changed: false, message: progress.shared ? '今日分享暴击已触发' : '当前不可触发分享暴击' };
    }
    const { result, state } = await operateMarket('share', {}, true);
    const boost = toNum(result.boost_value);
    const finalPrice = toNum(result.final_price);
    // 回执里的 price_rate_bp 可能不下发，缺省时用状态值兜底，不据此判定失败。
    const priceRateBp = toNum(result.price_rate_bp) || toNum(state?.price_rate_bp);
    const seed = toNum(result.seed?.count) > 0
        ? { id: toNum(result.seed.id), count: toNum(result.seed.count), name: '红薯种子' }
        : null;
    if (!(boost > 0) || !(finalPrice > 0) || !state || state.claims?.shared !== true
        || toNum(state.bonus_price) !== boost) {
        throw new Error('分享暴击结果待核对');
    }
    try {
        const share = require('./share');
        // 分享暴击成功即代表已在游戏内分享；检查能力缺失时按可上报处理。
        const check = typeof share.checkCanShare === 'function' ? await share.checkCanShare() : null;
        if (check?.can_share !== false && typeof share.reportActivityShare === 'function') await share.reportActivityShare(28, 2017);
    } catch { /* The protocol result is already authoritative; share analytics are best-effort. */ }
    return {
        ok: true, changed: true, boost, finalPrice, priceRateBp, seed,
        price: toNum(state.base_price) + boost,
        message: `分享暴击成功，收购价 +${boost} 福气币`,
    };
}

async function operateSweetPotato(action, input = {}) {
    if (action === 'claim') return { ok: true, ...await claimSweetPotatoSeeds() };
    if (!isSweetPotatoActive() || !isConnected()) throw new Error('以薯换福当前不可用');
    if (['commission', 'sell', 'exchange'].includes(action)) return trade(action, input);
    const quoteDeadline = Date.now() + 5_000;
    const progress = await readGroup();
    if (!progress.active) throw new Error('以薯换福当前不可用');
    if (action === 'share') return shareBoost(progress);
    if (action === 'records') return { ok: true, records: await getRecords() };
    if (action === 'quotes' && !progress.settlement) return { ok: true, ...await getFriendQuotes(input.offset ?? 0, undefined, false, quoteDeadline) };
    throw new Error('当前阶段无法执行此操作');
}

let nextAutomationCheck = 0;
let automationRunning = false;
// Runtime state is account-scoped; a new process intentionally starts a new ledger.
const automationLedgers = new Map();

function automationConfig(value = {}) {
    const interval = Number(value.commissionIntervalHours);
    const diff = Number(value.minFriendPriceDiff);
    const keep = Number(value.keepCount);
    return {
        enabled: value.enabled !== false,
        commissionIntervalHours: Number.isFinite(interval) && interval > 0 ? interval : 6,
        compareAt10: value.compareAt10 === true,
        compareAtNight: value.compareAtNight === true,
        sellTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(value.sellTime) ? value.sellTime : '23:00',
        minFriendPriceDiff: Number.isSafeInteger(diff) && diff >= 1 ? diff : 1,
        keepCount: Number.isSafeInteger(keep) && keep >= 0 ? keep : 0,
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
    return getAutomationLockStats().some(lock =>
        lock.accountId === String(process.env.FARM_ACCOUNT_ID || 'default') && lock.waiting > 0);
}

async function shareSweetPotato(allowed, ledger, day) {
    // The bot cannot establish that a user really shared. Only observe the game
    // result; never manufacture a share/click report or claim its reward.
    const progress = await readGroup(allowed);
    if (allowed() && progress.active && !progress.settlement && progress.shared && ledger.shareDay !== day) {
        ledger.shareDay = day;
        return { changed: true, message: '已确认真实分享状态；无需自动上报，请在游戏内完成分享暴击' };
    }
}

async function compareAutomaticQuotes(allowed, scan) {
    const page = await getFriendQuotes(scan.offset, allowed, true);
    if (!allowed()) return false;
    for (const row of page.rows) {
        if (row.quote) scan.quotes.set(row.gid, row.quote);
    }
    scan.offset = page.nextOffset;
    return scan.offset === null;
}

async function selectAutomaticSale(allowed, config, quotes) {
    const owned = Math.max(0, stock(getBagItems(await getBag()).filter(item => !item.locked), HONEY_ID) - config.keepCount);
    if (!owned || !allowed()) return null;
    const own = await getQuote(getUserState().gid, allowed);
    if (!positiveInteger(own?.unitPrice) || !allowed()) return null;
    const best = [...quotes.values()].filter(quote => quote.gid !== getUserState().gid
        && quote.canSell && quote.remaining > 0 && positiveInteger(quote.unitPrice)
        && quote.unitPrice >= own.unitPrice + config.minFriendPriceDiff)
        .sort((a, b) => b.unitPrice - a.unitPrice || a.gid - b.gid)[0];
    return best ? { gid: best.gid, count: Math.min(owned, best.remaining), expectedUnitPrice: best.unitPrice } : null;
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
        Object.assign(ledger, { day: clock.day, morning: null, night: null, sold: false, saleAttempted: false, exchangeDone: false });
    }
    const persist = () => setRuntime({ day: ledger.day, saleAttempted: ledger.saleAttempted === true,
        sold: ledger.sold === true, exchangeDone: ledger.exchangeDone === true, commissionAt: ledger.commissionAt,
        exchangeAwaiting: ledger.exchangeAwaiting || null });
    const config = configNow();
    const sellMinute = Number(config.sellTime.slice(0, 2)) * 60 + Number(config.sellTime.slice(3));
    const inSaleWindow = () => {
        const now = automationClock();
        return now.day === clock.day && now.minute >= sellMinute && now.minute < Math.min(1440, sellMinute + 60);
    };
    const enabled = key => getSettings()[key] === true;
    const actions = [
        ['sweet_potato_seed_claim', '自动领种子', () => true, allowed => claimSweetPotatoSeeds(allowed)],
        ['sweet_potato_commission_claim', '自动领提成', () => ledger.commissionAt === null || clock.seconds >= ledger.commissionAt + config.commissionIntervalHours * 3600, async allowed => {
            ledger.commissionAt = clock.seconds;
            await persist();
            return trade('commission', {}, allowed);
        }],
        ['sweet_potato_auto_share', '分享暴击状态', () => ledger.shareDay !== clock.day, allowed => shareSweetPotato(allowed, ledger, clock.day)],
        [null, '10点好友比价', () => config.compareAt10 && clock.minute >= 600 && clock.minute < 660 && ledger.morning?.offset !== null, async allowed => {
            ledger.morning ||= { offset: 0, quotes: new Map() };
            if (await compareAutomaticQuotes(allowed, ledger.morning)) return { changed: true, message: `10点好友比价完成，共 ${ledger.morning.quotes.size} 个有效报价` };
        }],
        [null, '晚间好友比价', () => config.compareAtNight && inSaleWindow() && ledger.night?.offset !== null, async allowed => {
            ledger.night ||= { offset: 0, quotes: new Map() };
            if (await compareAutomaticQuotes(allowed, ledger.night)) return { changed: true, message: `晚间好友比价完成，共 ${ledger.night.quotes.size} 个有效报价` };
        }],
        ['sweet_potato_auto_sell', '晚间出售蜜薯', () => inSaleWindow() && !ledger.saleAttempted && !ledger.sold && !ledger.exchangeAwaiting, async allowed => {
            if (config.compareAtNight && ledger.night?.offset !== null) return;
            const quotes = config.compareAtNight ? ledger.night.quotes
                : (ledger.morning?.quotes || (quoteCacheDay === clock.day && quoteCacheOwner === account ? completeQuotes : new Map()));
            return trade('sell', async progress => {
                if (progress.settlement) return null;
                const sale = await selectAutomaticSale(allowed, configNow(), quotes);
                if (!sale || !allowed()) return null;
                return { ...sale, keepCount: configNow().keepCount, beforeSubmit: async () => { ledger.saleAttempted = true; await persist(); } };
            }, allowed).then(async result => {
                if (result?.sold > 0) { ledger.sold = true; await persist(); }
                return result;
            });
        }],
        ['sweet_potato_auto_exchange', '售后自动兑换', () => !!ledger.exchangeAwaiting || (ledger.sold && !ledger.exchangeDone), allowed => exchangeAutomaticGoods(allowed, configNow().exchangePriority, ledger, persist)],
    ];
    nextAutomationCheck = Date.now() + 60_000;
    automationRunning = true;
    try {
        for (const [key, title, due, run] of actions) {
            const allowed = () => canRunNow() && !manualWaiting() && (!key || enabled(key))
                && (key !== 'sweet_potato_auto_sell' || inSaleWindow())
                && (title !== '晚间好友比价' || (configNow().compareAtNight && inSaleWindow()))
                && (title !== '10点好友比价' || (configNow().compareAt10 && automationClock().day === clock.day
                    && automationClock().minute >= 600 && automationClock().minute < 660));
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
