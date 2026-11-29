'use strict';

function registerLoginFeatureFlagsRoutes({ app, store, requireAdminRole }) {
  const noStore = (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
  const superAdminOnly = (req, res, next) => {
    if (req.currentUser?.role !== 'super_admin') {
      return res.status(403).json({ ok: false, error: '仅超级管理员可管理登录功能开关' });
    }
    next();
  };
  const read = (req, res) => {
    try {
      res.json({ ok: true, data: store.getLoginFeatureFlags() });
    } catch {
      res.status(500).json({ ok: false, error: '读取登录功能开关失败' });
    }
  };
  app.get('/api/login-feature-flags', noStore, read);
  app.get('/api/admin/login-feature-flags', noStore, requireAdminRole, superAdminOnly, read);
  app.post('/api/admin/login-feature-flags', noStore, requireAdminRole, superAdminOnly, (req, res) => {
    const body = req.body || {};
    if (typeof body.harLogin !== 'boolean' || body.confirmed !== true) {
      return res.status(400).json({ ok: false, error: '请确认后提交有效的 HAR 登录开关' });
    }
    try {
      res.json({ ok: true, data: store.setLoginFeatureFlags({ harLogin: body.harLogin }) });
    } catch {
      res.status(500).json({ ok: false, error: '保存登录功能开关失败' });
    }
  });
}

module.exports = { registerLoginFeatureFlagsRoutes };
