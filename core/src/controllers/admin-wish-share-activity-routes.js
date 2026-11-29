const { getAuthorizedAccountId, requireConnectedAccount } = require('./admin-activity-route-helpers');
const { registerSweetPotatoExchangeJobs } = require('./sweet-potato-exchange-jobs');

// 允许的牧歌初启写操作（与 services/muge-activity.js 的 OPERATIONS 保持一致）。
const MUGE_ACTIONS = ['claimCelebration', 'claimFriends', 'claimTask', 'claimHandbook', 'saveAnswers', 'settle', 'claimShare'];

function registerAdminWishShareActivityRoutes({ app, provider, getAccountIdFromRequest, canAccessAccount, sendProviderError }) {
  registerSweetPotatoExchangeJobs({ app, provider, getAccountIdFromRequest, canAccessAccount, sendProviderError });
  app.get('/api/activity/solar-terms', async (req, res) => {
    const accountId = getAuthorizedAccountId(req, res, { getAccountIdFromRequest, canAccessAccount });
    if (!accountId) return;
    try {
      if (!requireConnectedAccount(res, provider, accountId, '账号未运行')) return;
      res.json({ ok: true, solarTerms: await provider.getSolarTermsInfo(accountId) });
    } catch (error) { sendProviderError(res, error); }
  });
  app.post('/api/activity/solar-terms/claim', async (req, res) => {
    const accountId = getAuthorizedAccountId(req, res, { getAccountIdFromRequest, canAccessAccount });
    if (!accountId) return;
    try {
      if (!requireConnectedAccount(res, provider, accountId, '账号未运行')) return;
      res.json(await provider.claimSolarTermsReward(accountId, Number(req.body?.termId) || 0));
    } catch (error) { sendProviderError(res, error); }
  });
  app.get('/api/activity/milk-tea', async (req, res) => {
    const accountId = getAuthorizedAccountId(req, res, { getAccountIdFromRequest, canAccessAccount });
    if (!accountId) return;
    try { if (!requireConnectedAccount(res, provider, accountId, '账号未运行')) return;
      res.json({ ok: true, activity: await provider.getMilkTea(accountId) });
    } catch (error) { sendProviderError(res, error); }
  });
  for (const kind of ['operate', 'records']) app.post(`/api/activity/milk-tea/${kind}`, async (req, res) => {
    const accountId = getAuthorizedAccountId(req, res, { getAccountIdFromRequest, canAccessAccount });
    if (!accountId) return;
    try { if (!requireConnectedAccount(res, provider, accountId, '账号未运行')) return;
      const result = kind === 'operate' ? await provider.operateMilkTea(accountId, req.body?.action, req.body?.params) : await provider.milkTeaRecords(accountId, req.body?.kind, req.body?.params);
      res.json({ ok: true, ...result });
    } catch (error) { sendProviderError(res, error); }
  });
  const context = { getAccountIdFromRequest, canAccessAccount };
  // 牧歌初启（muge）：读快照 + 串行写操作。协议来自 muge.proto，字段均有官方定义。
  app.get('/api/activity/muge', async (req, res) => {
    const accountId = getAuthorizedAccountId(req, res, { getAccountIdFromRequest, canAccessAccount });
    if (!accountId) return;
    try {
      if (!requireConnectedAccount(res, provider, accountId, '获取活动失败: 账号未运行')) return;
      res.json({ ok: true, activity: await provider.getMugeActivity(accountId) });
    } catch (error) { sendProviderError(res, error); }
  });
  app.post('/api/activity/muge/operate', async (req, res) => {
    const accountId = getAuthorizedAccountId(req, res, { getAccountIdFromRequest, canAccessAccount });
    if (!accountId) return;
    const action = String(req.body?.action || '');
    if (!MUGE_ACTIONS.includes(action)) return res.status(400).json({ ok: false, error: '活动操作无效' });
    try {
      if (!requireConnectedAccount(res, provider, accountId, '活动操作失败: 账号未运行')) return;
      res.json({ ok: true, ...(await provider.operateMugeActivity(accountId, action, req.body?.params || {})) });
    } catch (error) { sendProviderError(res, error); }
  });
  for (const [slug, getter, operator, actions] of [
    ['sweet-potato', 'getSweetPotatoActivity', 'operateSweetPotato', ['claim', 'share', 'commission', 'sell', 'exchange', 'records']],
    ['wish-sign', 'getWishSignActivity', 'operateWishSign', ['draw', 'claim']],
    ['share-reward', 'getShareRewardActivity', 'operateShareReward', ['daily', 'share', 'milestones']],
  ]) {
    app.get(`/api/activity/${slug}`, async (req, res) => {
      const accountId = getAuthorizedAccountId(req, res, context);
      if (!accountId) return;
      try {
        if (!requireConnectedAccount(res, provider, accountId, '获取活动失败: 账号未运行')) return;
        res.json({ ok: true, activity: await provider[getter](accountId) });
      } catch (error) { sendProviderError(res, error); }
    });
    app.post(`/api/activity/${slug}/operate`, async (req, res) => {
      const accountId = getAuthorizedAccountId(req, res, context);
      if (!accountId) return;
      if (!actions.includes(req.body?.action)) return res.status(400).json({ ok: false, error: '活动操作无效' });
      try {
        if (!requireConnectedAccount(res, provider, accountId, '活动操作失败: 账号未运行')) return;
        res.json(await provider[operator](accountId, req.body.action, slug === 'sweet-potato' ? req.body : req.body.chooseId));
      } catch (error) { sendProviderError(res, error); }
    });
  }
}

module.exports = { registerAdminWishShareActivityRoutes };
