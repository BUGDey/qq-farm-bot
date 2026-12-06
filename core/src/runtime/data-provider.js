const {
    findAccountByRef,
    normalizeAccountRef,
    resolveAccountId: resolveAccountIdByList
} = require('../services/account-resolver');
const { getSchedulerRegistrySnapshot } = require('../services/scheduler');

/**
 * 创建数据提供器 —— 封装对 Worker 的 API 调用，供 Admin Server 使用
 */
function createDataProvider(deps) {
    const {
        workers,
        globalLogs,
        accountLogs,
        store,
        getAccounts,
        callWorkerApi,
        buildDefaultStatus,
        normalizeStatusForPanel,
        filterLogs,
        nextConfigRevision,
        broadcastConfigToWorkers,
        startWorker,
        stopWorker,
        restartWorker,
        getResourceStatus,
        scheduleAutoCodeRefresh,
        stopAutoCodeRefresh,
        refreshAccountCode
    } = deps;

    /** 获取账号列表 */
    function getAllAccountList() {
        const data = getAccounts();
        return Array.isArray(data.accounts) ? data.accounts : [];
    }

    /** 解析账号引用（account-ref / accountId） */
    function resolveAccountId(ref) {
        const normalized = normalizeAccountRef(ref);
        if (!normalized) return '';
        const id = resolveAccountIdByList(getAllAccountList(), normalized);
        return id || normalized;
    }

    /** 根据引用查找账号 */
    function findAccount(ref) {
        return findAccountByRef(getAllAccountList(), ref);
    }

    // 超时配置
    const FRIEND_TIMEOUT = { _timeoutMs: 180000 };       // 3分钟
    const SYNC_TIMEOUT = { _timeoutMs: 180000 };          // 3分钟
    const DOG_INFO_TIMEOUT = { _timeoutMs: 600000 };     // 10分钟

    // 浏览器整页刷新后，旧 HTTP 请求仍会在服务端继续执行。按账号合并并发的
    // 背包只读请求，避免刷新风暴把同一个 Bag RPC 重复塞进游戏连接队列。
    const pendingReadRequests = new Map();

    function callWorkerReadOnce(key, accountId, method, ...args) {
        const pending = pendingReadRequests.get(key);
        if (pending) return pending;

        const request = Promise.resolve()
            .then(() => callWorkerApi(accountId, method, ...args))
            .finally(() => {
                if (pendingReadRequests.get(key) === request) pendingReadRequests.delete(key);
            });
        pendingReadRequests.set(key, request);
        return request;
    }

    function getBag(ref) {
        const accountId = resolveAccountId(ref);
        return callWorkerReadOnce(`bag:${String(accountId || '')}`, accountId, 'getBag');
    }

    function getIllustratedList(ref, type, level) {
        const accountId = resolveAccountId(ref);
        const key = `illustrated:${String(accountId || '')}:${String(type)}:${String(level)}`;
        return callWorkerReadOnce(key, accountId, 'getIllustratedList', type, level);
    }

    function getCollectionsSnapshot(ref) {
        const accountId = resolveAccountId(ref);
        return callWorkerReadOnce(`collections:${String(accountId || '')}`, accountId, 'getCollectionsSnapshot');
    }

    /** 藏品写操作：upgrade（激活/升星）/ claim（领评分奖励）/ display（展示或取消） */
    function operateCollections(ref, action, input) {
        const accountId = resolveAccountId(ref);
        return callWorkerApi(accountId, 'operateCollections', action, input || {});
    }

    /** 装扮清单（小屋 / 木牌 / 栅栏 / 围栏 / 仓库 / 街道 / 头像框） */
    function getDecorations(ref) {
        const accountId = resolveAccountId(ref);
        return callWorkerReadOnce(`decorations:${String(accountId || '')}`, accountId, 'getDecorations');
    }

    /** 装备一件已拥有的装扮 */
    function equipDecoration(ref, itemId) {
        const accountId = resolveAccountId(ref);
        return callWorkerApi(accountId, 'equipDecoration', itemId);
    }

    /** 装扮诊断：三路来源的原始 ID（只读） */
    function getDecorationDiagnostics(ref) {
        const accountId = resolveAccountId(ref);
        return callWorkerApi(accountId, 'getDecorationDiagnostics');
    }

    /** 向全部 worker 广播消息（活动插件宿主装载/卸载用） */
    function sendToWorkers(message) {
        for (const worker of Object.values(workers || {})) {
            try {
                if (worker && worker.process) worker.process.send(message);
            } catch { /* worker 已退出 */ }
        }
    }

    /**
     * 取消该账号已排程的自动刷新 Code / 自动重登，再停 Worker。
     * 顺序不能反：自动刷新成功后走 restartWorker，会把刚停掉的号重新拉起来，
     * 表现就是「手动停止停不了，账号又变回运行中」。
     */
    function stopAccountNow(ref) {
        const id = resolveAccountId(ref);
        const account = findAccount(id || ref);
        if (!account) return { ok: false, key: '', pending: null };
        const key = String(id || account.id);
        if (typeof stopAutoCodeRefresh === 'function') {
            try { stopAutoCodeRefresh(key); } catch { }
        }
        // 托管模式下这里注入的是 stopAccountWorker(account)，必须传账号对象而不是 id
        let pending = null;
        try { pending = stopWorker(account); } catch (error) {
            pending = Promise.reject(error);
        }
        // 用户手动停止账号：清空登录计时锚点，下次登录重新开始计时（自动刷新 Code 不走这里）
        if (typeof store.clearAccountLogin === 'function') {
            store.clearAccountLogin(key);
        }
        return { ok: true, key, pending };
    }

    /** 等 Worker 从 workers 表里消失；超时返回 false，不抛错 */
    function waitForWorkerGone(key, waitMs) {
        const deadline = Date.now() + Math.max(0, Number(waitMs) || 0);
        return new Promise(resolve => {
            const check = () => {
                if (!workers[key]) return resolve(true);
                if (Date.now() >= deadline) return resolve(false);
                setTimeout(check, 100);
            };
            check();
        });
    }

    return {
        /** 活动插件宿主使用：向全部 worker 广播消息 / 按账号同步配置快照 */
        sendToWorkers,
        broadcastConfigToWorkers,
        callWorker: (ref, method, ...args) => callWorkerApi(resolveAccountId(ref), method, ...args),
        /** 获取账号运行状态 */
        getStatus: (ref) => {
            const id = resolveAccountId(ref);
            if (!id) return buildDefaultStatus('');

            const worker = workers[id];
            if (!worker || !worker.status) return buildDefaultStatus(id);

            return {
                ...buildDefaultStatus(id),
                ...normalizeStatusForPanel(worker.status, id, worker.name),
                wsError: worker.wsError || null
            };
        },

        /** 获取日志 */
        getLogs: (ref, opts) => {
            const options = typeof opts === 'object' && opts ? opts : { limit: opts };
            const limit = Math.max(100, Number(options.limit) || 200);

            const normalized = normalizeAccountRef(ref);
            const id = resolveAccountId(ref);

            if (!normalized || normalized === 'all') {
                return filterLogs(globalLogs, options).slice(-limit);
            }

            if (!id) return [];

            const accountIdStr = String(id || '');
            return filterLogs(
                globalLogs.filter(e => String(e.accountId || '') === accountIdStr),
                options
            ).slice(-limit);
        },

        /** 获取账号操作日志 */
        getAccountLogs: (limit) => accountLogs.slice(-limit).reverse(),

        /** 清空日志 */
        clearLogs: (ref) => {
            const normalized = normalizeAccountRef(ref);
            const id = resolveAccountId(ref);

            if (!normalized || normalized === 'all') {
                const clearedRuntimeLogs = globalLogs.length;
                const clearedAccountLogs = accountLogs.length;
                globalLogs.length = 0;
                accountLogs.length = 0;
                return {
                    cleared: 'all',
                    clearedRuntimeLogs,
                    clearedAccountLogs
                };
            }

            const result = {
                cleared: 0,
                clearedRuntimeLogs: 0,
                clearedAccountLogs: 0
            };
            if (!id) return result;

            const idStr = String(id || '');
            const runtimeLogsBefore = globalLogs.length;
            for (let i = globalLogs.length - 1; i >= 0; i--) {
                if (String(globalLogs[i].accountId || '') === idStr) {
                    globalLogs.splice(i, 1);
                }
            }
            const accountLogsBefore = accountLogs.length;
            for (let i = accountLogs.length - 1; i >= 0; i--) {
                if (String(accountLogs[i].accountId || accountLogs[i].id || '') === idStr) {
                    accountLogs.splice(i, 1);
                }
            }

            result.clearedRuntimeLogs = runtimeLogsBefore - globalLogs.length;
            result.clearedAccountLogs = accountLogsBefore - accountLogs.length;
            result.cleared = result.clearedRuntimeLogs + result.clearedAccountLogs;
            return { ...result, accountId: id };
        },

        // ========== Farm API ==========
        getLands: (ref) => callWorkerApi(resolveAccountId(ref), 'getLands'),
        getDiamondBalance: (ref) => callWorkerApi(resolveAccountId(ref), 'getDiamondBalance'),
        getSeeds: (ref) => callWorkerApi(resolveAccountId(ref), 'getSeeds'),
        getBag,
        getLocalDiagnosticCounts: () => ({ pendingReadRequests: pendingReadRequests.size }),
        getBagSeeds: (ref) => callWorkerApi(resolveAccountId(ref), 'getBagSeeds'),
        getDogSkillGiftStatus: (ref) => callWorkerApi(resolveAccountId(ref), 'getDogSkillGiftStatus'),
        claimDogSkillGifts: (ref) => callWorkerApi(resolveAccountId(ref), 'claimDogSkillGifts'),
        getPetOverview: (ref) => callWorkerApi(resolveAccountId(ref), 'getPetOverview'),
        activateDog: (ref, dogId) => callWorkerApi(resolveAccountId(ref), 'activateDog', dogId),
        deployDog: (ref, dogId) => callWorkerApi(resolveAccountId(ref), 'deployDog', dogId),
        withdrawDog: (ref) => callWorkerApi(resolveAccountId(ref), 'withdrawDog'),
        feedDog: (ref, foodId, count) => callWorkerApi(resolveAccountId(ref), 'feedDog', foodId, count),
        getProtectLogs: (ref) => callWorkerApi(resolveAccountId(ref), 'getProtectLogs'),
        runPetAutoFeed: (ref) => callWorkerApi(resolveAccountId(ref), 'runPetAutoFeed'),
        getPetAutoFeedState: (ref) => callWorkerApi(resolveAccountId(ref), 'getPetAutoFeedState'),
        doFarmOp: (ref, op, landId) => landId === undefined
            ? callWorkerApi(resolveAccountId(ref), 'doFarmOp', op)
            : callWorkerApi(resolveAccountId(ref), 'doFarmOp', op, landId),
        buyFertilizer: (ref, type, count) => callWorkerApi(resolveAccountId(ref), 'buyFertilizer', type, count),
        checkAndBuyFertilizer: (ref, opts) => callWorkerApi(resolveAccountId(ref), 'checkAndBuyFertilizer', opts),
        fertilizeLand: (ref, landId) => callWorkerApi(resolveAccountId(ref), 'fertilizeLand', landId),
        removePlant: (ref, landId) => callWorkerApi(resolveAccountId(ref), 'removePlant', landId),
        removeAllPlants: (ref) => callWorkerApi(resolveAccountId(ref), 'removeAllPlants'),
        redeemGiftCode: (ref, code) => callWorkerApi(resolveAccountId(ref), 'redeemGiftCode', code),
        getRareShop: (ref) => callWorkerReadOnce(`rare-shop:${resolveAccountId(ref)}`, resolveAccountId(ref), 'getRareShop'),
        purchaseRareShop: (ref, input) => callWorkerApi(resolveAccountId(ref), 'purchaseRareShop', input || {}),
        getCloseFriends: (ref, options) => callWorkerApi(resolveAccountId(ref), 'getCloseFriends', options || {}),
        operateCloseFriend: (ref, action, input) => callWorkerApi(resolveAccountId(ref), 'operateCloseFriend', action, input || {}),
        getFarmInteractionItems: (ref, input) => callWorkerApi(resolveAccountId(ref), 'getFarmInteractionItems', input || {}),
        operateFarmInteractionItem: (ref, action, input) => callWorkerApi(resolveAccountId(ref), 'operateFarmInteractionItem', action, input || {}),
        getShopInfo: (ref, shopId) => callWorkerApi(resolveAccountId(ref), 'getShopInfo', shopId),
        buyGoods: (ref, goodsId, count, price) => callWorkerApi(resolveAccountId(ref), 'buyGoods', goodsId, count, price),
        doAnalytics: (ref, days) => callWorkerApi(resolveAccountId(ref), 'getAnalytics', days),

        // ========== Friend API ==========
        getFriendOptions: (ref, force = false) => callWorkerApi(resolveAccountId(ref), 'getFriendOptions', force),
        getFriends: (ref, force = false) => callWorkerApi(resolveAccountId(ref), 'getFriends', force,
            force ? FRIEND_TIMEOUT : undefined),
        clearFriendsCache: (ref) => callWorkerApi(resolveAccountId(ref), 'clearFriendsCache'),
        getInteractRecords: (ref) => callWorkerApi(resolveAccountId(ref), 'getInteractRecords'),
        getFriendLands: (ref, gid) => callWorkerApi(resolveAccountId(ref), 'getFriendLands', gid),
        doFriendOp: (ref, gid, op) => callWorkerApi(resolveAccountId(ref), 'doFriendOp', gid, op),
        getFriendDogInfo: (ref, gid) => callWorkerApi(resolveAccountId(ref), 'getFriendDogInfo', gid),
        batchGetFriendDogInfo: (ref, gids) => callWorkerApi(resolveAccountId(ref), 'batchGetFriendDogInfo', gids),
        syncFriendsFromGids: (ref, gids) => callWorkerApi(resolveAccountId(ref), 'syncFriendsFromGids', gids, SYNC_TIMEOUT),
        fetchFriendsDogInfo: (ref) => callWorkerApi(resolveAccountId(ref), 'fetchFriendsDogInfo', DOG_INFO_TIMEOUT),
        delFriend: (ref, gid) => callWorkerApi(resolveAccountId(ref), 'delFriend', gid),
        // 手动批量加好友：items = [{ uid, openid, shareSource, shareKey }]，逐条返回结果
        // 每条要 Enter 拿令牌再 ApplyFriend，10 条一批约 20-60s，给足超时
        applyFriendInvites: (ref, items, options) => callWorkerApi(
            resolveAccountId(ref), 'applyFriendInvites', items, options, { _timeoutMs: 300000 }),

        // 批量读取分享人等级/昵称（Enter → Leave），用于号池按等级筛选；不发好友申请
        fetchSharerLevels: (ref, items, options) => callWorkerApi(
            resolveAccountId(ref), 'fetchSharerLevels', items, options, { _timeoutMs: 300000 }),

        // ========== 仓库 ==========
        useItem: (ref, itemId, count, uid) => callWorkerApi(resolveAccountId(ref), 'useItem', itemId, count, uid),
        sellItems: (ref, items) => callWorkerApi(resolveAccountId(ref), 'sellItems', items),

        // ========== 每日礼包 ==========
        getDailyGifts: (ref) => callWorkerApi(resolveAccountId(ref), 'getDailyGiftOverview'),

        // ========== Mall ==========
        getMallGoods: (ref) => callWorkerApi(resolveAccountId(ref), 'getMallGoods'),
        buyMallGoods: (ref, goodsId, count, options) => callWorkerApi(resolveAccountId(ref), 'buyMallGoods', goodsId, count, options),
        getMysteryShop: (ref) => callWorkerApi(resolveAccountId(ref), 'getMysteryShop'),
        buyMysteryShopGoods: (ref, npcId) => callWorkerApi(resolveAccountId(ref), 'buyMysteryShopGoods', npcId),
        abandonMysteryShop: (ref) => callWorkerApi(resolveAccountId(ref), 'abandonMysteryShop'),

        // ========== Activity ==========
        getActivityShop: (ref) => callWorkerApi(resolveAccountId(ref), 'getActivityShop'),
        getActivityDiscoveryList: (ref) => callWorkerApi(resolveAccountId(ref), 'getActivityDiscoveryList'),
        getActivityDiscoverySnapshot: (ref) => callWorkerApi(resolveAccountId(ref), 'getActivityDiscoverySnapshot'),
        getActivityGroupSnapshot: (ref, activityId, uid = '') => callWorkerApi(resolveAccountId(ref), 'getActivityGroupSnapshot', activityId, uid),
        buyActivityShopItem: (ref, itemId, count) => callWorkerApi(resolveAccountId(ref), 'buyActivityShopItem', itemId, count),
        refreshActivityShop: (ref) => callWorkerApi(resolveAccountId(ref), 'refreshActivityShop'),
        getHeluActivity: (ref) => callWorkerApi(resolveAccountId(ref), 'getHeluActivity'),
        getStarActivity: (ref) => callWorkerApi(resolveAccountId(ref), 'getStarActivity'),
        claimStarRecordRewards: (ref) => callWorkerApi(resolveAccountId(ref), 'claimStarRecordRewards'),
        exchangeStarShopItem: (ref, slotId, count) => callWorkerApi(resolveAccountId(ref), 'exchangeStarShopItem', slotId, count),
        getQixiActivity: (ref) => callWorkerApi(resolveAccountId(ref), 'getQixiActivity'),
        buildQixiBridge: (ref) => callWorkerApi(resolveAccountId(ref), 'buildQixiBridge'),
        sendQixiSachet: (ref, friendGid, count) => callWorkerApi(resolveAccountId(ref), 'sendQixiSachet', friendGid, count),
        useQixiDew: (ref, options) => callWorkerApi(resolveAccountId(ref), 'useQixiDew', options),
        getRainPoemActivity: (ref) => callWorkerApi(resolveAccountId(ref), 'getRainPoemActivity'),
        buyRainPoemCollectionBottle: (ref) => callWorkerApi(resolveAccountId(ref), 'buyRainPoemCollectionBottle'),
        collectRainPoemWeather: (ref) => callWorkerApi(resolveAccountId(ref), 'collectRainPoemWeather'),
        useRainPoemSummonBottle: (ref) => callWorkerApi(resolveAccountId(ref), 'useRainPoemSummonBottle'),
        unlockRainPoemResearch: (ref) => callWorkerApi(resolveAccountId(ref), 'unlockRainPoemResearch'),
        getCharityFlowerActivity: (ref) => callWorkerApi(resolveAccountId(ref), 'getCharityFlowerActivity'),
        getWishSignActivity: (ref) => callWorkerApi(resolveAccountId(ref), 'getWishSignActivity'),
        operateWishSign: (ref, action, chooseId) => callWorkerApi(resolveAccountId(ref), 'operateWishSign', action, chooseId),
        getShareRewardActivity: (ref) => callWorkerApi(resolveAccountId(ref), 'getShareRewardActivity'),
        operateShareReward: (ref, action) => callWorkerApi(resolveAccountId(ref), 'operateShareReward', action),
        getMilkTea: ref => callWorkerApi(resolveAccountId(ref), 'getMilkTea'),
        operateMilkTea: (ref, action, params) => callWorkerApi(resolveAccountId(ref), 'operateMilkTea', action, params || {}),
        milkTeaRecords: (ref, kind, params) => callWorkerApi(resolveAccountId(ref), 'milkTeaRecords', kind, params || {}),
        getMugeActivity: ref => callWorkerApi(resolveAccountId(ref), 'getMugeActivity'),
        operateMugeActivity: (ref, action, params) => callWorkerApi(resolveAccountId(ref), 'operateMugeActivity', action, params || {}),
        getSweetPotatoActivity: ref => callWorkerApi(resolveAccountId(ref), 'getSweetPotatoActivity'),
        operateSweetPotato: (ref, action, params) => callWorkerApi(resolveAccountId(ref), 'operateSweetPotato', action, params || {}),
        getPetDiaryActivity: (ref) => callWorkerApi(resolveAccountId(ref), 'getPetDiaryActivity'),
        getPetDiary: (ref) => callWorkerApi(resolveAccountId(ref), 'getPetDiary'),
        operatePetDiary: (ref, action, params) => callWorkerApi(resolveAccountId(ref), 'operatePetDiary', action, params || {}),
        getPetDiaryRecords: (ref, kind) => callWorkerApi(resolveAccountId(ref), 'getPetDiaryRecords', kind),
        getPetDiaryFriend: (ref, gid) => callWorkerApi(resolveAccountId(ref), 'getPetDiaryFriend', gid),
        exchangeHeluShopItem: (ref, slotId, count) => callWorkerApi(resolveAccountId(ref), 'exchangeHeluShopItem', slotId, count),
        drawHeluGiftLotus: (ref, options) => callWorkerApi(resolveAccountId(ref), 'drawHeluGiftLotus', options || {}),
        claimSeasonPassportRewards: (ref) => callWorkerApi(resolveAccountId(ref), 'claimSeasonPassportRewards'),
        getSolarTermsInfo: (ref) => callWorkerApi(resolveAccountId(ref), 'getSolarTermsInfo'),
        claimSolarTermsReward: (ref, termId) => callWorkerApi(resolveAccountId(ref), 'claimSolarTermsReward', termId),
        claimQingmeiSeeds: (ref) => callWorkerApi(resolveAccountId(ref), 'claimQingmeiSeeds'),
        brewAndSellQingmeiWine: (ref, options) => callWorkerApi(resolveAccountId(ref), 'brewAndSellQingmeiWine', options || {}),

        // ========== Illustrated ==========
        getIllustratedList,
        claimIllustratedRewards: (ref, type) => callWorkerApi(resolveAccountId(ref), 'claimIllustratedRewards', type),

        // ========== Collections（蓝晶藏品） ==========
        getCollectionsSnapshot,
        operateCollections,

        // ========== Decoration（小屋 / 木牌 / 栅栏等装扮） ==========
        getDecorations,
        equipDecoration,
        getDecorationDiagnostics,

        // ========== Ranch ==========
        getRanchResource: (ref, resource) => callWorkerApi(resolveAccountId(ref), 'ranchResource', resource, { _timeoutMs: 120000 }),
        getRanchStatus: (ref) => {
            const id = resolveAccountId(ref);
            return callWorkerReadOnce(`ranch:${String(id || '')}`, id, 'ranchStatus', { _timeoutMs: 120000 });
        },
        connectRanch: (ref) => callWorkerApi(resolveAccountId(ref), 'ranchConnect', { _timeoutMs: 120000 }),
        disconnectRanch: (ref) => callWorkerApi(resolveAccountId(ref), 'ranchDisconnect', { _timeoutMs: 120000 }),
        ranchAction: (ref, body) => callWorkerApi(resolveAccountId(ref), 'ranchAction', body, { _timeoutMs: 120000 }),

        // ========== Career ==========
        getCareerInfo: (ref, gid) => callWorkerApi(resolveAccountId(ref), 'getCareerInfo', gid),

        // ========== 配置 ==========
        setAutomation: async (ref, key, value) => {
            const id = resolveAccountId(ref);
            if (!id) throw new Error('Missing x-account-id');
            store.setAutomation(key, value, id);
            const rev = nextConfigRevision();
            broadcastConfigToWorkers(id);
            return { automation: store.getAutomation(id), configRevision: rev };
        },

        saveSettings: async (ref, settings) => {
            const id = resolveAccountId(ref);
            if (!id) throw new Error('Missing x-account-id');
            const { normalizeMobileSettings } = require('../controllers/mobile-settings');
            const s = normalizeMobileSettings(settings, store, id);
            const patch = {
                plantingStrategy: s.plantingStrategy !== undefined ? s.plantingStrategy : s.strategy,
                prioritize2x2Crops: s.prioritize2x2Crops,
                prioritizeGrowthTasks: s.prioritizeGrowthTasks,
                intervals: s.intervals,
                automation: s.automation,
                sweetPotatoAutomation: s.sweetPotatoAutomation,
                friendQuietHours: s.friendQuietHours,
                autoCodeRefresh: s.autoCodeRefresh,
                fertilizerBuyOrganicCount: s.fertilizerBuyOrganicCount,
                fertilizerBuyOrganicThresholdHours: s.fertilizerBuyOrganicThresholdHours,
                fertilizerBuyNormalCount: s.fertilizerBuyNormalCount,
                fertilizerBuyNormalThresholdHours: s.fertilizerBuyNormalThresholdHours,
                fertilizerBuyCheckIntervalMinutes: s.fertilizerBuyCheckIntervalMinutes,
                goldenBugKeepCount: s.goldenBugKeepCount,
                goldenBugRoundLimit: s.goldenBugRoundLimit,
                autoAcceptFriendMinLevel: s.autoAcceptFriendMinLevel,
                bagSeedPriority: s.bagSeedPriority,
                bagSeedKnownIds: s.bagSeedKnownIds,
                bagSeedFallbackStrategy: s.bagSeedFallbackStrategy,
            };
            store.applyConfigSnapshot(patch, { accountId: id });
            const rev = nextConfigRevision();
            broadcastConfigToWorkers(id);
            if (s.autoCodeRefresh && typeof scheduleAutoCodeRefresh === 'function') {
                scheduleAutoCodeRefresh(id);
            }
            return {
                strategy: store.getPlantingStrategy(id),
                plantingStrategy: store.getPlantingStrategy(id),
                automation: store.getAutomation(id),
                sweetPotatoAutomation: store.getConfigSnapshot(id).sweetPotatoAutomation,
                prioritize2x2Crops: store.getPrioritize2x2Crops(id),
                prioritizeGrowthTasks: store.getPrioritizeGrowthTasks(id),
                intervals: store.getIntervals(id),
                friendQuietHours: store.getFriendQuietHours(id),
                autoCodeRefresh: store.getAutoCodeRefresh(id),
                fertilizerBuyOrganicCount: store.getFertilizerBuyOrganicCount(id),
                fertilizerBuyOrganicThresholdHours: store.getFertilizerBuyOrganicThresholdHours(id),
                fertilizerBuyNormalCount: store.getFertilizerBuyNormalCount(id),
                fertilizerBuyNormalThresholdHours: store.getFertilizerBuyNormalThresholdHours(id),
                fertilizerBuyCheckIntervalMinutes: store.getFertilizerBuyCheckIntervalMinutes(id),
                goldenBugKeepCount: store.getConfigSnapshot(id).goldenBugKeepCount,
                goldenBugRoundLimit: store.getConfigSnapshot(id).goldenBugRoundLimit,
                autoAcceptFriendMinLevel: store.getAutoAcceptFriendMinLevel(id),
                bagSeedPriority: store.getBagSeedPriority(id),
                bagSeedFallbackStrategy: store.getBagSeedFallbackStrategy(id),
                configRevision: rev
            };
        },

        syncAccountConfig: (ref, { rescheduleAutoCodeRefresh = false } = {}) => {
            const id = resolveAccountId(ref);
            if (!id) return false;
            nextConfigRevision();
            broadcastConfigToWorkers(id);
            if (rescheduleAutoCodeRefresh && typeof scheduleAutoCodeRefresh === 'function') {
                scheduleAutoCodeRefresh(id);
            }
            return true;
        },

        saveAutoCodeRefresh: async (ref, config) => {
            const id = resolveAccountId(ref);
            if (!id) throw new Error('Missing x-account-id');
            const data = store.setAutoCodeRefresh(id, config || {});
            if (typeof scheduleAutoCodeRefresh === 'function') scheduleAutoCodeRefresh(id);
            return { autoCodeRefresh: data };
        },

        refreshAccountCode: async (ref) => {
            const id = resolveAccountId(ref);
            if (!id) throw new Error('Missing x-account-id');
            if (typeof refreshAccountCode !== 'function') throw new Error('自动刷新服务不可用');
            const ok = await refreshAccountCode(id, 'manual');
            return { ok };
        },

        setUITheme: async (theme) => {
            const result = store.setUITheme(theme);
            return { ui: result.ui || store.getUI() };
        },

        broadcastConfig: (accountId) => {
            broadcastConfigToWorkers(accountId);
        },

        setRuntimeAccountName: (ref, name) => {
            const id = resolveAccountId(ref);
            if (!id) return;
            const worker = workers[id];
            if (worker) {
                worker.name = String(name || worker.name || id);
            }
        },

        // ========== 账号管理 ==========
        getAccounts: () => {
            const data = getAccounts();
            // 凭证有效期按「最近一次写入凭证的时间（即最近一次扫码/凭证刷新）」估算：
            // 重新扫码或凭证轮转后倒计时会重新开始，不再永远显示「已超过预计时长」。
            // 绝对时间戳交给前端逐秒递减，不轮询接口也不会累积漂移。
            const sysConfig = store.getSystemConfig() || {};
            const validityHours = Number(sysConfig.credentialValidityHours) || 2;
            const validityMs = validityHours * 3600 * 1000;
            data.accounts.forEach(acc => {
                const worker = workers[acc.id];
                const connected = worker?.status?.connection?.connected;
                acc.online = !!worker && !worker.stopping && connected === true;
                acc.running = acc.online;
                acc.workerAlive = !!worker;
                acc.connectionState = !worker ? 'offline' : worker.stopping ? 'stopping'
                    : acc.online ? 'online' : worker.connectionState || (connected === false ? 'offline' : 'connecting');
                acc.connecting = acc.connectionState === 'connecting';
                acc.reconnecting = acc.connectionState === 'reconnecting';
                acc.hasWxCredential = acc.platform === 'wx' && !!acc.loginBuffer;
                delete acc.loginBuffer;
                delete acc.refreshtoken;
                delete acc.accesstoken;
                delete acc.qqFriendOpenIds;
                delete acc.friendOpenIdsError;
                delete acc.qqFriendImportResult;
                delete acc.napcatChannelId;
                acc.credentialValidityHours = validityHours;
                const credentialUpdatedAt = Number(acc.credentialUpdatedAt) || 0;
                const createdAt = Number(acc.createdAt) || 0;
                // 老账号没有 credentialUpdatedAt，回退到创建时间，保证行为不突然变成“无倒计时”。
                const credentialBaseAt = credentialUpdatedAt > 0 ? credentialUpdatedAt : createdAt;
                acc.credentialUpdatedAt = credentialBaseAt;
                acc.credentialExpireAt = acc.hasWxCredential && credentialBaseAt > 0
                    ? credentialBaseAt + validityMs
                    : 0;
                if (worker && worker.status && worker.status.status && worker.status.status.name) {
                    acc.nick = worker.status.status.name;
                }
            });
            return data;
        },

        startAccount: async (ref) => {
            const id = resolveAccountId(ref);
            const account = findAccount(id || ref);
            if (!account) return false;
            if (typeof deps.assertAccountStartAllowed === 'function') deps.assertAccountStartAllowed(account);
            if (typeof scheduleAutoCodeRefresh === 'function') scheduleAutoCodeRefresh(account.id);
            // 手动启动 QQ 账号必然要重新扫码/填 Code，按用户约定从这次登录重新计时
            if (account.platform !== 'wx' && typeof store.clearAccountLogin === 'function') {
                store.clearAccountLogin(account.id);
            }
            if (account.platform === 'wx' && account.loginBuffer && typeof refreshAccountCode === 'function') {
                const refreshed = await refreshAccountCode(account.id, 'manual_start');
                if (refreshed) return true;
            }
            return (await startWorker(account)) !== false;
        },

        stopAccount: (ref) => {
            const result = stopAccountNow(ref);
            if (result.pending) Promise.resolve(result.pending).catch(() => {});
            return result.ok;
        },

        stopAccountAsync: async (ref, { waitMs = 8000 } = {}) => {
            const result = stopAccountNow(ref);
            if (!result.ok) return false;
            // 托管模式要等宿主会话真的关掉；非托管要等 1s 强杀兜底走完
            if (result.pending) await result.pending;
            if (!await waitForWorkerGone(result.key, waitMs)) {
                throw new Error('账号停止超时，Worker 仍未退出，请检查运行日志');
            }
            return true;
        },

        restartAccount: async (ref) => {
            const id = resolveAccountId(ref);
            const account = findAccount(id || ref);
            if (!account) return false;
            if (typeof deps.assertAccountStartAllowed === 'function') deps.assertAccountStartAllowed(account);
            if (typeof scheduleAutoCodeRefresh === 'function') scheduleAutoCodeRefresh(account.id);
            return (await restartWorker(account)) !== false;
        },

        isAccountRunning: (ref) => {
            const id = resolveAccountId(ref);
            return !!(id && workers[id]);
        },

        getRunningAccountCount: () => Object.keys(workers).length,

        // ========== 调度器状态 ==========
        getSchedulerStatus: async (ref) => {
            const id = resolveAccountId(ref);
            const runtimeSchedulers = getSchedulerRegistrySnapshot();
            let workerSchedulers = null;
            let workerError = '';

            if (!id) {
                return { accountId: '', runtime: runtimeSchedulers, resources: getResourceStatus?.() || null, worker: workerSchedulers, workerError: '' };
            }

            if (!workers[id]) {
                return { accountId: id, runtime: runtimeSchedulers, resources: getResourceStatus?.() || null, worker: workerSchedulers, workerError: '账号未运行' };
            }

            try {
                workerSchedulers = await callWorkerApi(id, 'getSchedulers');
            } catch (err) {
                workerError = err && err.message ? err.message : String(err || 'unknown');
            }

            return { accountId: id, runtime: runtimeSchedulers, resources: getResourceStatus?.() || null, worker: workerSchedulers, workerError };
        }
    };
}

module.exports = { createDataProvider };
