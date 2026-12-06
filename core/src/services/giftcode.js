const SERVICE = 'gamepb.giftcode.GiftCodeService';
const MAX_CODE_LENGTH = 64;

function giftCodeError(code, message, extra = {}) {
    return Object.assign(new Error(message), { code, outcomeUnknown: false, ...extra });
}

function normalizeGiftCode(value) {
    if (typeof value !== 'string' || !value.trim()) {
        throw giftCodeError('GIFT_CODE_INVALID', '请输入口令码');
    }
    const code = value.trim();
    if (code.length > MAX_CODE_LENGTH) {
        throw giftCodeError('GIFT_CODE_INVALID', '口令码最多 64 个字符');
    }
    return code;
}

function serverCode(error) {
    const explicit = Number(error?.serverCode || error?.code);
    if (Number.isSafeInteger(explicit) && explicit > 0) return explicit;
    const match = String(error?.message || '').match(/\bcode\s*[=:]\s*(\d+)\b/i);
    return match ? Number(match[1]) : 0;
}

function classifyGiftCodeError(error) {
    const code = serverCode(error);
    if (code === 1048006) {
        return giftCodeError('GIFT_CODE_RATE_LIMITED', '兑换过于频繁，已停止本次批量兑换，请稍后再操作', {
            serverCode: code, rateLimited: true,
        });
    }
    if (code) {
        const message = code === 1048002 ? '礼包码无效或不存在' : `游戏拒绝兑换（错误码 ${code}）`;
        return giftCodeError('GIFT_CODE_REJECTED', message, { serverCode: code });
    }
    if (error?.rateLimited === true) return giftCodeError('GIFT_CODE_RATE_LIMITED', '兑换过于频繁，已停止本次批量兑换，请稍后再操作', { rateLimited: true });
    if (error?.approved === false || error?.outcomeUnknown === false) return giftCodeError('GIFT_CODE_NOT_SENT', '本账号未完成兑换，请核对账号状态后再操作');
    if (['ENCODE_TIMEOUT', 'GATEWAY_BUSY', 'GIFT_CODE_INVALID', 'GIFT_CODE_NOT_SENT', 'PROTO_NOT_READY'].includes(error?.code)) {
        return giftCodeError(error.code, '兑换请求未发送，请稍后再操作');
    }
    // A missing response does not prove that the game rejected the write.
    // Do not expose upstream text: it may echo the user's secret code.
    return giftCodeError('GIFT_CODE_OUTCOME_UNKNOWN', '未能确认兑换结果，请先到游戏背包或邮件核对，勿重复提交', {
        outcomeUnknown: true,
    });
}

function createGiftCodeService(deps = {}) {
    const send = deps.sendMsgAsync || ((...args) => require('../utils/network').sendMsgAsync(...args));
    const getTypes = () => deps.types || require('../utils/proto').types;

    async function redeemGiftCode(value) {
        const code = normalizeGiftCode(value);
        const type = getTypes().GiftCodeRedeemRequest;
        if (!type) throw giftCodeError('PROTO_NOT_READY', '口令协议尚未加载');
        const request = type.encode(type.create({ code })).finish();
        try {
            const response = await send(SERVICE, 'RedeemGiftCode', request, 12000, {
                expectedErrorCodes: [1048002, 1048006],
            });
            const body = response instanceof Uint8Array ? response : response?.body;
            const errorCode = Number(response?.meta?.error_code) || 0;
            if (errorCode) throw { serverCode: errorCode };
            if (!(body instanceof Uint8Array)) throw new Error('Missing response body');
            return {
                status: 'accepted',
                outcomeUnknown: false,
                rewardsConfirmed: false,
                items: [],
                bodyBytes: body.byteLength,
                message: '游戏已响应兑换请求；奖励结构尚未核实，请到游戏背包或邮件确认',
            };
        } catch (error) {
            throw classifyGiftCodeError(error);
        }
    }

    return { redeemGiftCode };
}

const service = createGiftCodeService();
module.exports = { ...service, createGiftCodeService, normalizeGiftCode, classifyGiftCodeError, MAX_CODE_LENGTH };
