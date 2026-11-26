'use strict';

const { randomBytes } = require('node:crypto');
const { describeRanchIllustrated } = require('./admin-ranch-illustrated');
const config = require('../gameConfig/RanchConfig.json');

const list = value => Array.isArray(value) ? value : [];
const decimal = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d*$/.test(String(value));
const fail = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const animals = new Map(list(config.MCAnimalConfig).map(row => [String(row.id), row]));
const cans = new Map(list(config.MCCanConfig).map(row => [String(row.id), row]));
const stable = value => JSON.stringify(value);

function rewards(rows, multiplier = 1n) {
    const sums = new Map();
    if (!list(rows).length) return [];
    for (const row of rows) {
        if (!decimal(row?.id) || !decimal(row?.count)) return [];
        const id = String(row.id);
        sums.set(id, (sums.get(id) || 0n) + BigInt(row.count) * multiplier);
    }
    return [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([id, count]) => ({ id, count: String(count) }));
}

function mobileAnimal(a, ranchId) {
    const row = animals.get(String(a.animalId));
    const nextKey = { 1: 'infantReadyAtMs', 2: 'growReadyAtMs', 3: 'produceReadyAtMs', 4: 'matureReadyAtMs' }[a.stage];
    return {
        id: a.animalInstId, ranchId: String(ranchId), slot: a.slotIndex, name: a.name, image: a.image,
        stage: a.stage, stageName: a.stageLabel, canHarvest: a.canHarvest === true,
        canProduce: a.canTriggerProduce === true, canFeed: a.canFeed === true,
        limitedCanUsed: a.limitedCanUsed === true, canRelease: false, grassBlocked: a.grassBlocked === true,
        produceCount: a.produceCount, maxProduceCount: row?.max_produce_count,
        mutation: a.mutation ? { type: a.mutation.mutationType, weightX10: a.mutation.weightFinalX10 || a.mutation.weightDisplayX10 } : null,
        nextAtMs: nextKey ? a[nextKey] : null, deliveringUntilMs: a.deliveringUntilMs,
        // The provider has no current player's stroke marker; do not advertise a write capability.
        canStroke: false,
    };
}

function mobileBase(state, profile) {
    return {
        unlocked: state.sceneReady === true, level: state.ranchLevel, serverTime: state.serverTime,
        grass: list(state.items).filter(i => String(i.id) === '7001' && !i.locked).reduce((n, i) => n + BigInt(i.count || 0), 0n).toString(),
        hourglassSeconds: null, currencies: list(state.currencies),
        buckets: list(state.items).filter(i => ['7003', '7004'].includes(String(i.id))).map(i => ({ id: i.id, seconds: i.count })),
        currentExp: profile?.levelProgress?.current, neededExp: profile?.levelProgress?.needed,
        notice: '安卓牧场兼容：仅单项出售支持核验执行；其他操作暂未开放。',
        facilities: list(state.facilities).map(f => {
            const ranch = list(state.ranches).find(r => String(r.ranchInstId) === String(f.ranch?.ranchInstId));
            return {
                id: String(f.instId ?? f.instanceId), moduleType: f.moduleType, name: f.name, level: f.level,
                state: f.state, active: f.state === 1, canActivate: false, capacity: f.capacity ?? ranch?.capacity,
                upgradeState: f.upgradeState, upgradeEndTime: f.upgradeEndTime,
                ranch: ranch ? { count: ranch.animalCount, capacity: ranch.capacity, hazards: list(ranch.hazards),
                    shelves: list(ranch.shelves).map(s => ({ canCollect: s.canCollect === true })),
                    animals: list(ranch.animals).map(a => mobileAnimal(a, ranch.ranchInstId)) } : null,
                feed: f.feedMachine ? { count: f.feedMachine.feedCount, remainingSec: f.feedMachine.remainingSecs } : null,
                next: f.nextLevel == null ? null : { level: f.nextLevel, durationSec: f.nextUpgradeSeconds,
                    available: false, costs: list(f.nextUpgradeCost) },
            };
        }),
    };
}

function mobileBag(state) {
    return list(state.items).map(i => {
        const animal = list(config.MCAnimalConfig).find(a => String(a.cub_item_id) === String(i.id));
        const can = cans.get(String(i.id));
        return { uid: i.uid == null ? '' : String(i.uid), id: i.id, name: i.name, image: i.image, count: i.count,
            type: i.type, locked: i.locked === true, lockable: false, animalId: animal?.id,
            husbandryType: animal?.husbandry_type, giantCub: false,
            canSell: i.locked !== true && rewards(i.manualSellPrices).length > 0,
            sellPrices: list(i.manualSellPrices), can: can ? { speed_up_secs: can.speed_up_secs } : null,
            product: i.detail?.ranchProduct ? { weightX10: i.detail.ranchProduct.weightX10 } : null };
    });
}

function mobileBook(value) {
    if (!value || !Array.isArray(value.list)) throw fail('RANCH_RESOURCE_INCOMPLETE', '牧场图鉴读取不完整');
    const book = describeRanchIllustrated(value);
    return { normal: { level: book.currentLevel, progress: book.totalProgress, nextProgress: book.nextLevelProgress,
        canClaim: false, rewards: list(book.totalRewards) },
    giant: { score: book.weightScore?.totalScore, levels: list(book.weightScore?.levels).map(l => ({
        id: l.id, score: l.scoreCondition, claimed: l.claimed === true, canClaim: false, rewards: list(l.rewards),
    })) },
    animals: list(book.list).map(a => ({ id: a.fruitId, name: a.name, image: a.image, unlocked: a.unlocked === true,
        giantItem: a.giantItem, giant: a.giant ? { unlocked: a.giant.unlocked === true, isNew: a.giant.isNew === true,
            weightKg: Number(a.giant.bestWeightX10 || 0) / 100, harvestCount: a.giant.harvestCount } : null })),
    };
}

function mobileGoods(g, shop, market = false) {
    const itemId = g.itemId;
    const priceId = market ? g.costItemId : g.priceId;
    const cost = market ? g.effectiveCostCount ?? g.costCount : g.price;
    const animal = list(config.MCAnimalConfig).find(a => String(a.cub_item_id) === String(itemId));
    const remaining = g.limitCount > 0 ? Math.max(0, Number(g.limitCount) - Number((market ? g.limitUsed : g.boughtNum) || 0)) : null;
    const reward = { id: itemId, name: g.name, image: g.image, count: g.itemCount };
    return { id: String(g.id ?? g.goodsId), name: g.name, reward, rewards: [reward],
        price: { id: priceId, count: cost, name: g.currencyName ?? g.costItemName,
            balance: list(shop.resources).find(r => String(r.id) === String(priceId))?.count ?? null },
        // Reading an offer is supported; buying it has no validated confirmation adapter yet.
        available: false, free: Number(cost) === 0, maxCount: g.maxQuantity, remaining,
        requiredLevel: g.requiredLevel, shelfId: g.shelfId,
        animal: animal ? { husbandry_type: animal.husbandry_type } : null };
}

// All execute paths are explicit: never intercept the web /action, /settings or /connect routes.
const EXECUTE_ACTIONS = [
    'sell', 'harvest', 'produce', 'feed', 'release', 'addGrass', 'useCan', 'buyCan', 'buyAnimal', 'buy',
    'buyMall', 'exchange', 'upgrade', 'completeUpgrade', 'speedUpUpgrade', 'activateShed', 'claimTasks',
    'claimIllustrated', 'claimWeight', 'setItemLock', 'steal', 'help', 'helpFarming', 'midwife', 'stroke',
    'putMosquito', 'clean', 'reportEntry', 'dailyShare', 'dailyBenefit', 'placeAnimal',
];

function registerMobileRanchCompatRoutes({ app, provider, getAccountIdFromRequest, canAccessAccount,
    isMobileRequest = () => true, now = Date.now, quoteTtlMs = 30000, maxQuotes = 1000 }) {
    if (!Number.isSafeInteger(quoteTtlMs) || quoteTtlMs < 1 || quoteTtlMs > 60000
        || !Number.isSafeInteger(maxQuotes) || maxQuotes < 1) throw new Error('Invalid ranch quote limits');
    const quotes = new Map();
    const prune = () => { for (const [key, quote] of quotes) if (quote.expiresAt <= now()) quotes.delete(key); };
    const route = (method, path, fn) => app[method](path, async (req, res, next) => {
        if (!isMobileRequest(req)) return next();
        const id = getAccountIdFromRequest(req);
        if (!id) return res.status(400).json({ ok: false, error: '缺少账号标识', code: 'ACCOUNT_REQUIRED' });
        if (!canAccessAccount(req, id)) return res.status(403).json({ ok: false, error: '无权访问此账号', code: 'ACCOUNT_FORBIDDEN' });
        try { res.json({ ok: true, data: await fn(String(id), req) }); }
        catch (err) { res.status(err.status || 502).json({ ok: false, error: err.message, code: err.code || 'RANCH_PROVIDER_ERROR' }); }
    });
    const unsupported = () => { throw fail('RANCH_ACTION_UNSUPPORTED', '此安卓牧场操作尚无可核验的执行适配，暂不支持', 422); };
    const saleInput = (body, execution = false) => {
        if (!body || typeof body !== 'object' || Array.isArray(body)
            || Object.keys(body).some(k => !['uid', 'itemId', 'count', ...(execution ? ['expected'] : [])].includes(k))
            || !decimal(body.uid) || !decimal(body.itemId) || !Number.isSafeInteger(body.count) || body.count < 1 || body.count > 99999) {
            throw fail('RANCH_INVALID_INPUT', '仅支持 uid、itemId、count 指定的单项出售', 400);
        }
        return { uid: String(body.uid), itemId: String(body.itemId), count: body.count };
    };
    const saleState = async (id, input) => {
        const state = await provider.getRanchStatus(id);
        if (state?.sceneReady !== true) throw fail('RANCH_SCENE_NOT_READY', '牧场场景未就绪，请重新连接');
        const matches = list(state.items).filter(i => String(i.uid) === input.uid);
        const item = matches.length === 1 ? matches[0] : null;
        const expectedRewards = rewards(item?.manualSellPrices, BigInt(input.count));
        if (!item || item.locked === true || String(item.id) !== input.itemId || !decimal(item.count)
            || BigInt(item.count) < BigInt(input.count) || !expectedRewards.length) {
            throw fail('RANCH_QUOTE_STALE', '物品已锁定、库存不足或无可核验报价，请刷新仓库');
        }
        return { expectedRewards, fingerprint: stable([String(item.count), expectedRewards]) };
    };

    route('get', '/api/ranch', async (id, req) => {
        const view = req.query?.view || 'animals';
        if (!['animals', 'overview', 'facilities', 'bag', 'tasks', 'illustrated', 'friends', 'shop', 'market', 'cans', 'mall'].includes(view)) {
            throw fail('RANCH_VIEW_UNSUPPORTED', '未知牧场页面', 422);
        }
        if (req.query?.hostGid) throw fail('RANCH_VIEW_UNSUPPORTED', '当前 provider 不支持只读好友牧场详情', 422);
        const state = await provider.getRanchStatus(id);
        if (!state) throw fail('RANCH_SNAPSHOT_UNAVAILABLE', '牧场快照不可用');
        const profile = ['animals', 'overview', 'facilities'].includes(view) && state.sceneReady === true
            ? await provider.getRanchResource(id, 'profile') : null;
        const result = mobileBase(state, profile);
        if (view === 'bag') result.bag = mobileBag(state);
        if (view === 'tasks') {
            const tasks = await provider.getRanchResource(id, 'tasks');
            if (!Array.isArray(tasks?.tasks)) throw fail('RANCH_RESOURCE_INCOMPLETE', '牧场任务读取不完整');
            result.tasks = tasks.tasks.map(t => ({
                id: String(t.id), category: String(t.taskType ?? ''), desc: t.description ?? t.desc ?? '', progress: t.progress,
                total: t.totalProgress, unlocked: t.isUnlocked === true, claimed: t.isClaimed === true, canClaim: false,
            }));
        }
        if (view === 'illustrated') result.book = mobileBook(await provider.getRanchResource(id, 'illustrated'));
        if (view === 'friends') {
            const friends = await provider.getRanchResource(id, 'friends');
            if (!Array.isArray(friends?.friends)) throw fail('RANCH_RESOURCE_INCOMPLETE', '牧场好友读取不完整');
            result.friends = friends.friends.map(f => ({
                gid: String(f.gid), name: f.name, avatarUrl: f.avatarUrl ?? f.avatar,
                canSteal: false, canMidwife: false, canHelp: false,
            }));
        }
        if (['shop', 'market', 'cans', 'mall'].includes(view)) {
            if (view === 'mall') throw fail('RANCH_VIEW_UNSUPPORTED', '当前 provider 未提供安卓商城槽位数据', 422);
            const shop = await provider.getRanchResource(id, 'shop');
            if (view === 'market') {
                const market = shop?.exchangeMarket;
                if (!market || shop.errors?.exchange) throw fail('RANCH_RESOURCE_INCOMPLETE', '牧场兑换市场读取不完整');
                result.market = { present: market.present === true,
                    shelves: list(market.shelves).map(s => ({ id: s.shelfId, name: s.shelfName, sort: s.sort })),
                    goods: list(market.goods).map(g => mobileGoods(g, shop, true)) };
            } else {
                const shopId = String(req.query?.shopId || (view === 'cans' ? 6 : 5));
                if (!['5', '6'].includes(shopId)) throw fail('RANCH_VIEW_UNSUPPORTED', '不支持此牧场商店', 422);
                const selected = list(shop?.shops).find(s => String(s.shopId) === shopId);
                if (!selected || selected.error) throw fail('RANCH_RESOURCE_INCOMPLETE', '牧场商店读取不完整');
                result[view === 'cans' ? 'canShop' : 'shop'] = { goods: list(selected.goodsList).map(g => mobileGoods(g, shop)) };
            }
        }
        return result;
    });

    route('post', '/api/ranch/:action/quote', async (id, req) => {
        if (req.params.action !== 'sell') return unsupported();
        const input = saleInput(req.body);
        const current = await saleState(id, input);
        prune();
        if (quotes.size >= maxQuotes) throw fail('RANCH_QUOTE_LIMIT', '待确认报价过多，请稍后重试', 429);
        const signature = randomBytes(32).toString('hex');
        const expiresAt = now() + quoteTtlMs;
        quotes.set(signature, { id, action: 'sell', input, ...current, expiresAt });
        return { action: 'sell', label: '单项出售', count: input.count, skipped: false,
            expected: { signature }, expiresAt, costItems: [], rewards: current.expectedRewards,
            message: '报价短时有效，仅可执行一次；库存或价格变化后须重新报价。' };
    });

    for (const action of EXECUTE_ACTIONS) route('post', `/api/ranch/${action}`, async (id, req) => {
        if (action !== 'sell') return unsupported();
        const input = saleInput(req.body, true);
        const signature = req.body.expected?.signature;
        prune();
        const quote = typeof signature === 'string' ? quotes.get(signature) : null;
        if (!quote || quote.id !== id || quote.action !== action || stable(quote.input) !== stable(input)) {
            throw fail('RANCH_QUOTE_INVALID', '报价已过期、已使用或与账号及参数不匹配，请重新报价');
        }
        // Consume before the first await: concurrent requests cannot reuse this authorization.
        quotes.delete(signature);
        const current = await saleState(id, input);
        if (current.fingerprint !== quote.fingerprint) throw fail('RANCH_QUOTE_STALE', '库存或报价已变化，请重新确认');
        if (now() >= quote.expiresAt) throw fail('RANCH_QUOTE_INVALID', '报价已过期，请重新确认');
        let result;
        try { result = await provider.ranchAction(id, { action, ...input, expectedRewards: quote.expectedRewards }); }
        catch (err) { throw fail('RANCH_RESULT_UNKNOWN', `出售未获确认，请刷新核对，请勿直接重试：${err.message}`); }
        const sold = result?.reply?.sellItems;
        if (!Array.isArray(sold) || sold.length !== 1 || String(sold[0].id) !== input.itemId
            || String(sold[0].uid) !== input.uid || String(sold[0].count) !== String(input.count)
            || stable(rewards(result?.reply?.getItems)) !== stable(quote.expectedRewards)) {
            throw fail('RANCH_RESULT_UNKNOWN', '出售回执与报价不一致，请刷新核对，请勿直接重试');
        }
        return { status: 'confirmed', notice: '出售回执已核对', refreshRequired: true };
    });
}

module.exports = { registerMobileRanchCompatRoutes };
