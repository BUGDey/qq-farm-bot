'use strict';
/**
 * Worker API 调用的超时策略。
 *
 * 默认 10 秒只适合「单次 RPC、回包快」的读接口。凡是内部要串行多次 RPC
 * （读快照 → 提交 → 重读）或回包体量大的接口，都必须单独放宽，否则会
 * 把正常的慢调用误判成 WORKER_API_TIMEOUT，让面板报「Worker 调用超时」。
 * 排队等自动化锁也会吃掉这段时间，所以宁可放宽，不要压缩。
 */

const DEFAULT_API_TIMEOUT_MS = 10000;

const METHOD_TIMEOUT_MS = {
    // 背包是纯读操作，但会让路/排在自动化连续发车的网关队列后面，10 秒默认值容易误判超时。
    getBag: 30000,
    getBagSeeds: 30000,
    // Milk tea mutations validate and refresh through multiple sequential RPCs.
    getMilkTea: 90000,
    operateMilkTea: 180000,
    milkTeaRecords: 90000,
    getPetDiary: 90000,
    operatePetDiary: 180000,
    // 牧歌初启一次操作 = 读快照 → 提交 → 再读快照，10 秒默认值会误判超时。
    getMugeActivity: 90000,
    operateMugeActivity: 180000,
    // 以薯换福一次操作 = 并行读快照（3 个 Operate）→ 提交 → 再读快照。
    getSweetPotatoActivity: 90000,
    operateSweetPotato: 180000,
    getPetDiaryRecords: 30000,
    getPetDiaryFriend: 30000,
    ranchResource: 120000,
    ranchStatus: 120000,
    ranchConnect: 120000,
    ranchDisconnect: 120000,
    ranchAction: 120000,
    // 读接口在好友/背包/商店数据量大时会长时间排队：抓包里 SyncAll 单次请求 10.7KB、
    // 回包 51KB，10~30 秒默认值容易把正常慢读误判成超时。
    syncFriendsFromGids: 120000,
    getFriends: 60000,
    batchGetFriendDogInfo: 90000,
    fetchFriendsDogInfo: 120000,
    getFriendLands: 90000,
    getInteractRecords: 60000,
    getProtectLogs: 45000,
    getBagTab: 30000,
    getShopInfo: 60000,
    getActivityDiscoverySnapshot: 60000,
    getActivityGroupSnapshot: 60000,
    getLands: 45000,
    getIllustratedList: 45000,
    getCollectionsSnapshot: 45000,
    // 神秘商店：读 = 1 次 GetActiveNPC，但同样排在网关队列后面；
    // 购买 = 先 getActiveMysteryShop 再 Buy，共 2 次串行 RPC，10 秒必然误判。
    getMysteryShop: 30000,
    // These manual features validate a snapshot before writing, then verify the reply.
    redeemGiftCode: 60000,
    getRareShop: 60000,
    purchaseRareShop: 90000,
    getCloseFriends: 90000,
    operateCloseFriend: 120000,
    getFarmInteractionItems: 90000,
    operateFarmInteractionItem: 120000,
    doFarmOp: 90000,
    buyMysteryShopGoods: 60000,
    abandonMysteryShop: 45000,
};

/**
 * 取某次调用的超时毫秒数。
 * 调用方在参数尾部用 `{ _timeoutMs }` 显式指定时优先（非法值回落默认）。
 */
function getApiTimeoutMs(method, customTimeout, customValue) {
    if (customTimeout) {
        const explicit = Number(customValue);
        return explicit > 0 ? explicit : DEFAULT_API_TIMEOUT_MS;
    }
    return METHOD_TIMEOUT_MS[method] || DEFAULT_API_TIMEOUT_MS;
}

module.exports = {
    DEFAULT_API_TIMEOUT_MS,
    METHOD_TIMEOUT_MS,
    getApiTimeoutMs,
};
