const { normalizeGiftCode, classifyGiftCodeError } = require('../services/giftcode');
const { validatePurchaseInput } = require('../services/rare-shop');

const MAX_ACCOUNTS = 20;
const GAP_MS = 400;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function apiError(res, status, code, message, extra = {}) {
    return res.status(status).json({ ok: false, code, error: message, outcomeUnknown: false, ...extra });
}

function registerAdminExtraShopRoutes({ app, getProvider, helpers }) {
    const { getAccountIdFromRequest, canAccessAccount, resolveAccountReference } = helpers;

    function selectedAccount(req, res) {
        const id = getAccountIdFromRequest(req);
        if (!id) { apiError(res, 400, 'ACCOUNT_REQUIRED', '请选择账号'); return ''; }
        if (!canAccessAccount(req, id)) { apiError(res, 403, 'ACCOUNT_FORBIDDEN', '无权访问此账号'); return ''; }
        return id;
    }

    function sendShopError(res, error, writing = false) {
        const code = String(error?.code || 'RARE_SHOP_FAILED');
        const known = typeof error?.code === 'string' && (code.startsWith('RARE_SHOP_') || code === 'PROTO_NOT_READY');
        if (error?.outcomeUnknown === true || code === 'RARE_SHOP_OUTCOME_UNKNOWN'
            || (writing && !known && error?.outcomeUnknown !== false && error?.approved !== false && !['ENCODE_TIMEOUT', 'GATEWAY_BUSY'].includes(code))) {
            return apiError(res, 200, 'RARE_SHOP_OUTCOME_UNKNOWN', '购买结果未能确认，请先核对游戏背包与余额，勿重复提交', { outcomeUnknown: true });
        }
        const status = code === 'RARE_SHOP_INVALID_INPUT' ? 400 : ['RARE_SHOP_SLOT_STALE', 'RARE_SHOP_STOCK_CHANGED'].includes(code) ? 409 : 200;
        return apiError(res, status, code, known ? String(error.message || '稀有商店操作失败') : '稀有商店操作失败，请刷新后核对', {
            ...(Number(error?.serverCode) > 0 ? { serverCode: Number(error.serverCode) } : {}),
        });
    }

    app.get('/api/rare-shop', async (req, res) => {
        const accountId = selectedAccount(req, res);
        if (!accountId) return;
        try {
            const data = await getProvider().getRareShop(accountId);
            return res.json({ ok: true, data });
        } catch (error) { return sendShopError(res, error); }
    });

    app.post('/api/rare-shop/purchase', async (req, res) => {
        const accountId = selectedAccount(req, res);
        if (!accountId) return;
        let input;
        try { input = validatePurchaseInput(req.body); } catch (error) { return sendShopError(res, error); }
        try {
            const data = await getProvider().purchaseRareShop(accountId, input);
            return res.json({ ok: true, data });
        } catch (error) { return sendShopError(res, error, true); }
    });

    app.post('/api/giftcode/redeem', async (req, res) => {
        let code;
        try { code = normalizeGiftCode(req.body?.code); } catch (error) {
            return apiError(res, 400, 'GIFT_CODE_INVALID', error.message);
        }
        const explicit = Object.hasOwn(req.body || {}, 'accountIds');
        if (explicit && (!Array.isArray(req.body.accountIds) || req.body.accountIds.length === 0 || req.body.accountIds.length > MAX_ACCOUNTS)) {
            return apiError(res, 400, 'GIFT_CODE_ACCOUNTS_INVALID', '请选择 1 至 20 个账号');
        }
        const refs = explicit ? req.body.accountIds : [getAccountIdFromRequest(req)];
        const accountIds = [];
        // Resolve and authorize the entire batch before sending any write.
        for (const ref of refs) {
            if ((typeof ref !== 'string' && typeof ref !== 'number') || !String(ref).trim()) {
                return apiError(res, 400, 'GIFT_CODE_ACCOUNTS_INVALID', '请选择有效账号');
            }
            const accountId = resolveAccountReference ? resolveAccountReference(String(ref).trim()) : String(ref).trim();
            if (!accountId || !canAccessAccount(req, accountId)) {
                return apiError(res, 403, 'ACCOUNT_FORBIDDEN', '无权访问此账号');
            }
            if (!accountIds.includes(accountId)) accountIds.push(accountId);
        }
        if (!accountIds.length || accountIds.length > MAX_ACCOUNTS) return apiError(res, 400, 'GIFT_CODE_ACCOUNTS_INVALID', '请选择 1 至 20 个账号');

        const results = [];
        let stopReason = '';
        const stoppedMessage = {
            rate_limited: '前序账号触发限流，本账号未发送',
            unknown: '前序账号兑换结果未知，本账号未发送；请先核对游戏',
            deadline: '本次请求剩余时间不足，本账号未发送',
            disconnected: '请求已结束，本账号未发送',
        };
        const requestEnded = () => req.aborted === true || res.destroyed === true || res.writableEnded === true || res.locals?.requestTimedOut === true;
        const enoughTime = () => !Number.isFinite(Number(res.locals?.requestDeadlineAt))
            || Number(res.locals.requestDeadlineAt) - Date.now() >= 61000;
        for (const accountId of accountIds) {
            if (!stopReason && requestEnded()) stopReason = 'disconnected';
            if (!stopReason && !enoughTime()) stopReason = 'deadline';
            if (stopReason) {
                results.push({ accountId, status: 'not_attempted', message: stoppedMessage[stopReason], outcomeUnknown: false, items: [], rewardsConfirmed: false });
                continue;
            }
            // Ownership can change while awaiting previous accounts. Recheck at dispatch too.
            if (!canAccessAccount(req, accountId)) {
                results.push({ accountId, status: 'failed', message: '无权访问此账号，本账号未发送', outcomeUnknown: false, items: [], rewardsConfirmed: false });
                continue;
            }
            try {
                const data = await getProvider().redeemGiftCode(accountId, code);
                if (data?.status !== 'accepted' || data?.outcomeUnknown === true) throw { outcomeUnknown: true };
                results.push({ accountId, status: 'accepted', message: '游戏已响应兑换请求；奖励结构尚未核实，请到游戏背包或邮件确认',
                    outcomeUnknown: false, items: [], rewardsConfirmed: false });
            } catch (error) {
                const classified = classifyGiftCodeError(error);
                const rateLimited = classified.rateLimited === true;
                results.push({ accountId, status: rateLimited ? 'rate_limited' : classified.outcomeUnknown ? 'unknown' : 'failed',
                    message: classified.message, code: classified.code, ...(classified.serverCode ? { serverCode: classified.serverCode } : {}),
                    outcomeUnknown: classified.outcomeUnknown === true, items: [], rewardsConfirmed: false });
                stopReason = rateLimited ? 'rate_limited' : classified.outcomeUnknown ? 'unknown' : '';
            }
            if (!stopReason && !requestEnded() && results.length < accountIds.length) await sleep(GAP_MS);
        }
        if (requestEnded()) return;
        return res.json({ ok: true, data: {
            results, total: accountIds.length, stopped: Boolean(stopReason),
            ...(stopReason ? { stopReason } : {}),
            acceptedCount: results.filter(row => row.status === 'accepted').length,
            unknownCount: results.filter(row => row.status === 'unknown').length,
            failedCount: results.filter(row => row.status === 'failed' || row.status === 'rate_limited').length,
            notAttemptedCount: results.filter(row => row.status === 'not_attempted').length,
        } });
    });
}

module.exports = { registerAdminExtraShopRoutes };
