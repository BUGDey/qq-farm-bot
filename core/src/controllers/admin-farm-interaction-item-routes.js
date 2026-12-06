'use strict';

function register({ app, getProvider, helpers }) {
  const { getAccountIdFromRequest, canAccessAccount, sendProviderError } = helpers;

  function account(req, res) {
    // Resolve the acting account only through authenticated request helpers.
    // Account identifiers in the query/body never select another worker.
    const accountId = getAccountIdFromRequest(req);
    if (!accountId) {
      res.status(400).json({ ok: false, error: '缺少账号标识' });
      return '';
    }
    if (!canAccessAccount(req, accountId)) {
      res.status(403).json({ ok: false, error: '无权访问此账号' });
      return '';
    }
    return accountId;
  }

  function failure(res, error) {
    if (error?.code === 'FARM_ITEM_VALIDATION' || String(error?.message || '').startsWith('农场道具：')) {
      return res.status(400).json({ ok: false, code: 'FARM_ITEM_VALIDATION', error: error.message });
    }
    return sendProviderError(res, error);
  }

  app.get('/api/farm-items', async (req, res) => {
    const id = account(req, res);
    if (!id) return;
    try {
      const data = await getProvider().getFarmInteractionItems(id, { gid: req.query?.gid });
      res.json({ ok: true, data });
    } catch (error) { failure(res, error); }
  });

  app.post('/api/farm-items/:action', async (req, res) => {
    const id = account(req, res);
    if (!id) return;
    const action = req.params?.action;
    if (!['place', 'clear'].includes(action)) {
      return res.status(400).json({ ok: false, code: 'FARM_ITEM_VALIDATION', error: '仅支持 place 或 clear 手动操作' });
    }
    const body = req.body || {};
    // Keep unsupported bulk / implicit-clear arguments visible to service validation.
    const input = action === 'place'
      ? { gid: body.gid, itemId: body.itemId, landId: body.landId, uid: body.uid, count: body.count,
        landIds: body.landIds, clearBefore: body.clearBefore, clearItemIds: body.clearItemIds, itemIds: body.itemIds }
      : { gid: body.gid, itemIds: body.itemIds, clearItemIds: body.clearItemIds };
    try {
      const data = await getProvider().operateFarmInteractionItem(id, action, input);
      res.json({ ok: true, data });
    } catch (error) { failure(res, error); }
  });
}

module.exports = { register, registerAdminFarmInteractionItemRoutes: register };
