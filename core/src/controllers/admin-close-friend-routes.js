const { CAPABILITIES } = require('../services/close-friend');

function registerAdminCloseFriendRoutes({ app, getProvider, helpers }) {
    const { getAccountIdFromRequest, canAccessAccount, sendProviderError } = helpers;
    function account(req, res) {
        const accountId = getAccountIdFromRequest(req);
        if (!accountId) { res.status(400).json({ ok: false, error: 'Missing x-account-id' }); return null; }
        if (!canAccessAccount(req, accountId)) { res.status(403).json({ ok: false, error: '无权访问此账号' }); return null; }
        return accountId;
    }
    function respondError(res, error) {
        const code = String(error?.code || error?.errorType || '');
        if (code === 'CLOSE_FRIEND_RESULT_UNKNOWN' || error?.outcomeUnknown) {
            return res.status(409).json({ ok: false, error: error.message || '操作结果未能确认，请核对后勿重复提交',
                errorType: 'CLOSE_FRIEND_RESULT_UNKNOWN', outcomeUnknown: true, retryable: false });
        }
        if (code === 'CLOSE_FRIEND_REJECTED') {
            const serverCode = error?.serverCode;
            return res.status(409).json({ ok: false, error: error.message || '游戏服务端拒绝本次操作',
                errorType: code, outcomeUnknown: false, retryable: false,
                ...(typeof serverCode === 'string' || Number.isSafeInteger(serverCode) ? { serverCode: String(serverCode) } : {}) });
        }
        if (code === 'INVALID_ARGUMENT' || code === 'CLOSE_FRIEND_UNSUPPORTED_ACTION') {
            return res.status(400).json({ ok: false, error: error.message, errorType: code });
        }
        return sendProviderError(res, error);
    }
    app.get('/api/close-friends', async (req, res) => {
        const accountId = account(req, res);
        if (!accountId) return;
        const query = req.query || {};
        // Only these public query keys are forwarded. Account scope is worker-owned.
        const options = { force: ['true', '1'].includes(String(query.force ?? query.refresh ?? '')) };
        if (query.weeklyItemId != null) {
            if (typeof query.weeklyItemId !== 'string' || !/^[1-9]\d*$/.test(query.weeklyItemId)) {
                return res.status(400).json({ ok: false, error: '互动道具 ID 无效', errorType: 'INVALID_ARGUMENT' });
            }
            options.weeklyItemId = query.weeklyItemId;
        }
        try {
            const provider = getProvider();
            if (typeof provider?.getCloseFriends !== 'function') return res.status(503).json({ ok: false, error: '密友服务暂不可用' });
            const data = await provider.getCloseFriends(accountId, options);
            return res.json({ ok: true, data });
        } catch (error) { return respondError(res, error); }
    });
    app.post('/api/close-friends/:action', async (req, res) => {
        const accountId = account(req, res);
        if (!accountId) return;
        const action = req.params?.action;
        if (!Object.hasOwn(CAPABILITIES, action) || !CAPABILITIES[action]) {
            return res.status(400).json({ ok: false, error: action === 'cancel' ? '取消申请协议尚未核实，暂不支持' : '不支持的密友操作', errorType: 'CLOSE_FRIEND_UNSUPPORTED_ACTION' });
        }
        if (req.body != null && (typeof req.body !== 'object' || Array.isArray(req.body))) {
            return res.status(400).json({ ok: false, error: '操作参数无效', errorType: 'INVALID_ARGUMENT' });
        }
        const body = req.body || {};
        const allowed = {
            apply: ['gid', 'relationType'], accept: ['gid'], reject: ['gid'], dissolve: ['gid'],
            remark: ['gid', 'remark'], 'claim-reward': ['gid', 'eventType'],
            'interactions-viewed': ['page'], 'applications-viewed': ['gids'],
        };
        const input = {};
        for (const key of allowed[action]) if (Object.hasOwn(body, key)) input[key] = body[key];
        try {
            const provider = getProvider();
            if (typeof provider?.operateCloseFriend !== 'function') return res.status(503).json({ ok: false, error: '密友服务暂不可用' });
            const data = await provider.operateCloseFriend(accountId, action, input);
            return res.json({ ok: true, data });
        } catch (error) { return respondError(res, error); }
    });
}
module.exports = { registerAdminCloseFriendRoutes };
