const logger = require("../services/logger");

/**
 * 管理后台「系统日志」接口：返回最近的控制台/落盘日志行。
 * Windows 下读的是 combined 日志（与命令行面板输出一致），Linux/Docker 下同样是容器日志。
 */
function registerAdminLogRoutes({ app, provider, requireAdminRole, sendProviderError }) {
  const adminOnly = typeof requireAdminRole === "function"
    ? requireAdminRole
    : (req, res, next) => next();

  // Diagnostics contain all accounts: fail closed if the role guard is unavailable.
  const diagnosticsAdmin = typeof requireAdminRole === 'function' ? requireAdminRole
    : (req, res) => res.status(403).json({ ok: false, error: '需要管理员权限' });
  app.get('/api/admin/diagnostics/memory', diagnosticsAdmin, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (!provider || typeof provider.getMemoryDiagnostics !== 'function') {
        return res.status(503).json({ ok: false, error: '内存诊断尚未就绪' });
      }
      const data = req.query?.summary === '1'
        ? await provider.getMemoryDiagnostics({ summary: true })
        : await provider.getMemoryDiagnostics();
      return res.json({ ok: true, data });
    } catch {
      return res.status(503).json({ ok: false, error: '读取内存诊断失败，请稍后重试' });
    }
  });
  app.post('/api/admin/diagnostics/memory/sample', diagnosticsAdmin, async (req, res) => {
    try {
      if (!provider || typeof provider.sampleMemoryDiagnostics !== 'function') {
        return res.status(503).json({ ok: false, error: '内存诊断尚未就绪' });
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true, data: await provider.sampleMemoryDiagnostics() });
    } catch {
      return res.status(503).json({ ok: false, error: '内存采样失败，请稍后重试' });
    }
  });

  app.get("/api/admin/logs/recent", adminOnly, (req, res) => {
    try {
      const limit = Number(req.query.limit) || 300;
      const { lines, logDir } = logger.readRecentLogLines(limit);
      res.json({
        ok: true,
        data: {
          lines,
          logDir,
          platform: process.platform,
          generatedAt: Date.now(),
        },
      });
    } catch (error) {
      if (typeof sendProviderError === "function") {
        sendProviderError(res, error);
      } else {
        res.status(500).json({ ok: false, error: error.message });
      }
    }
  });
}

module.exports = { registerAdminLogRoutes };