const { buildIllustratedItem, sortIllustratedItems } = require('./admin-illustrated-helpers');
const { getPlantByFruitId } = require('../config/gameConfig');

// The Android client requests both books without illustrated_type. Explicit web
// tab requests keep their original payload and only fetch one book.
function buildMobileIllustratedBook(raw, type, context) {
  const items = sortIllustratedItems((raw?.items || []).map(item => {
    const entry = buildIllustratedItem(item, context);
    const actualSeedId = Number(getPlantByFruitId(entry.seedId)?.seed_id
      || context.nongmeFruitMap?.get(entry.seedId)?.seed_id) || 0;
    const goods = context.seedGoodsMap.get(actualSeedId);
    return {
      ...entry,
      progress: Number(item.reward_score) || 0,
      isNew: item.has_reward === true,
      sort: entry.illustratedTier,
      // Item seedId remains the illustrated fruit identifier, as in the web DTO.
      shopSeed: goods && actualSeedId > 0 ? {
        seedId: actualSeedId, goodsId: goods.goodsId, name: entry.name,
        price: goods.price, requiredLevel: entry.seedLevel,
        locked: context.userLevel < entry.seedLevel, itemCount: 1,
        unknownMeta: false,
      } : null,
    };
  }));
  return {
    type, level: Number(raw?.level) || 0,
    progress: Number(raw?.current_score) || 0,
    nextLevelProgress: Number(raw?.next_score) || 0,
    // The existing RPC claims all books and cannot honor the App's type scope.
    claimable: false, levels: [], buffs: [], currentBuffs: [], items,
    claimUnsupportedReason: '当前服务仅支持全部图鉴领奖，暂不支持按单册领取',
  };
}

function registerMobileIllustratedClaimRoute({ app, getAccountIdFromRequest, canAccessAccount }) {
  app.post('/api/illustrated/claim', (req, res) => {
    const id = getAccountIdFromRequest(req);
    if (!id) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });
    if (!canAccessAccount(req, id)) return res.status(403).json({ ok: false, error: '无权访问此账号' });
    return res.status(409).json({ ok: false, errorType: 'ILLUSTRATED_CLAIM_UNSUPPORTED',
      error: '当前服务暂不支持按单册领取图鉴奖励，请在游戏内领取' });
  });
}

module.exports = { buildMobileIllustratedBook, registerMobileIllustratedClaimRoute };
