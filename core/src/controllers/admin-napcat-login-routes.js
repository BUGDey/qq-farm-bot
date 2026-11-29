const napcatLogin = require('../services/napcat-login');

function owner(req) { return String(req.currentUser?.username || '').trim(); }
function sendError(res, error) {
  const status = error.statusCode || (error.busy ? 409 : 502);
  res.status(status).json({ ok: false, error: error.message || 'NapCat 登录失败', busy: !!error.busy, code: error.code || '', retryAfterMs: Number(error.retryAfterMs) || 0 });
}

function registerAdminNapcatLoginRoutes({ app, getAccountsForUser = () => [], login = napcatLogin }) {
  function route(method, path, action) {
    app[method](path, async (req, res) => {
      if (!owner(req)) return res.status(401).json({ ok: false, error: '未登录' });
      try { res.json({ ok: true, data: await action(req) }); }
      catch (error) { sendError(res, error); }
    });
  }
  app.get('/api/napcat-login/capability', (_req, res) => res.json({ ok: true, data: login.capability() }));
  route('get', '/api/napcat-login/saved-accounts', async req => ({ accounts: await login.savedAccounts(owner(req), await getAccountsForUser(owner(req))) }));
  route('post', '/api/napcat-login/tasks/quick-login', async req => {
    const accounts = await login.savedAccounts(owner(req), await getAccountsForUser(owner(req)));
    const account = accounts.find(a => a.accountId === String(req.body?.accountId || '') && a.uin === String(req.body?.uin || ''));
    if (!account) throw Object.assign(new Error('该 QQ 没有可用的一键登录资料，请重新扫码'), { statusCode: 404 });
    return login.create(owner(req), { mode: 'quick', uin: account.uin, accountId: account.accountId, channelId: account.channelId });
  });
  route('post', '/api/napcat-login/tasks', req => {
    const body = req.body || {};
    // Quick login must pass the server-owned account/profile intersection above.
    if ((body.mode || body.method) === 'quick') throw Object.assign(new Error('请从保存的账号发起一键登录'), { statusCode: 400 });
    return login.create(owner(req), { mode: body.mode || body.method || 'qr', uin: body.uin, password: body.password, refresh: body.refresh === true });
  });
  route('post', '/api/napcat-login/tasks/:id/status', req => login.status(req.params.id, owner(req)));
  route('post', '/api/napcat-login/tasks/:id/code', async req => ({ ...await login.code(req.params.id, owner(req)), taskId: req.params.id, appId: login.APP_ID }));
  route('post', '/api/napcat-login/tasks/:id/cancel', async req => { await login.cancel(req.params.id, owner(req)); return { cancelled: true }; });
  route('post', '/api/napcat-login/tasks/:id/password/captcha', req => login.passwordAction(req.params.id, owner(req), 'captcha', req.body));
  for (const action of ['qrcode', 'poll', 'login']) {
    route('post', `/api/napcat-login/tasks/:id/password/device/${action}`, req => login.passwordAction(req.params.id, owner(req), action, req.body));
  }
}

module.exports = { registerAdminNapcatLoginRoutes };
