const SHOP_ID = 8;
const SERVICE = 'gamepb.shoppb.ShopService';
const MAX_INT64 = 9223372036854775807n;

function shopError(code, message, extra = {}) {
    return Object.assign(new Error(message), { code, outcomeUnknown: false, ...extra });
}

function wholeNumber(value, { positive = false, max = Number.MAX_SAFE_INTEGER } = {}) {
    if (typeof value !== 'number' && typeof value !== 'string' && typeof value?.toString !== 'function') return null;
    if (typeof value === 'boolean' || value == null || Array.isArray(value)) return null;
    const text = String(value);
    if (!/^\d+$/.test(text)) return null;
    const number = Number(text);
    return Number.isSafeInteger(number) && number >= (positive ? 1 : 0) && number <= max ? number : null;
}

function amount(value) {
    if (value == null || typeof value === 'boolean' || Array.isArray(value)) return null;
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
    const text = String(value);
    if (!/^\d{1,19}$/.test(text)) return null;
    const integer = BigInt(text);
    return integer <= MAX_INT64 ? integer.toString() : null;
}

function validatePurchaseInput(input) {
    const index = wholeNumber(input?.index, { positive: true });
    const count = wholeNumber(input?.count, { positive: true, max: 999 });
    const itemId = wholeNumber(input?.expected?.itemId, { positive: true });
    const priceId = wholeNumber(input?.expected?.priceId, { positive: true });
    const price = amount(input?.expected?.price);
    if (index === null || count === null || itemId === null || priceId === null || price === null) {
        throw shopError('RARE_SHOP_INVALID_INPUT', '请提供有效货架、购买数量及确认的物品、币种和单价');
    }
    return { index, count, expected: { itemId, priceId, price } };
}

function extractServerCode(error) {
    const value = Number(error?.serverCode || error?.code);
    if (Number.isSafeInteger(value) && value > 0) return value;
    const match = String(error?.message || '').match(/\bcode\s*[=:]\s*(\d+)\b/i);
    return match ? Number(match[1]) : 0;
}

function createRareShopService(deps = {}) {
    const send = deps.sendMsgAsync || ((...args) => require('../utils/network').sendMsgAsync(...args));
    const getTypes = () => deps.types || require('../utils/proto').types;
    const getItem = deps.getItemById || (id => require('../config/gameConfig').getItemById(id));
    const getImage = deps.getItemImageById || (id => require('../config/gameConfig').getItemImageById(id));

    function itemMeta(id) {
        let name = '', image = '';
        try { name = String(getItem(id)?.name || ''); } catch { /* display fallback */ }
        try { image = String(getImage(id) || ''); } catch { /* display fallback */ }
        const currencies = { 1001: '金币', 1002: '点券', 1004: '钻石', 1005: '金豆' };
        return { id, name: name || currencies[id] || `物品 #${id}`, image };
    }

    function decodeGoods(goods) {
        const index = wholeNumber(goods?.index, { positive: true });
        const itemId = wholeNumber(goods?.item_id, { positive: true });
        const priceId = wholeNumber(goods?.price_id, { positive: true });
        const price = amount(goods?.price);
        const remaining = wholeNumber(goods?.item_count);
        const totalLimit = wholeNumber(goods?.bought_count);
        if ([index, itemId, priceId, price, remaining, totalLimit].some(value => value === null)) {
            throw shopError('RARE_SHOP_INVALID_REPLY', '货架数据不完整，请刷新后核对');
        }
        const item = itemMeta(itemId), currency = itemMeta(priceId);
        return {
            index, itemId, itemName: item.name, itemImage: item.image,
            remaining, totalLimit, priceId, priceName: currency.name, priceImage: currency.image,
            price, discount: String(goods?.discount || ''),
        };
    }

    function type(name) {
        const found = getTypes()[name];
        if (!found) throw shopError('PROTO_NOT_READY', '稀有商店协议尚未加载');
        return found;
    }

    function unwrap(response) {
        const code = Number(response?.meta?.error_code) || 0;
        if (code) throw { serverCode: code };
        const body = response instanceof Uint8Array ? response : response?.body;
        if (!(body instanceof Uint8Array)) throw new Error('Missing response body');
        return body;
    }

    async function getRareShop() {
        const requestType = type('RefreshShopInfoRequest');
        const replyType = type('RefreshShopInfoReply');
        const body = requestType.encode(requestType.create({ shop_id: SHOP_ID })).finish();
        const response = await send(SERVICE, 'RefreshShopInfo', body, 20000);
        const reply = replyType.decode(unwrap(response));
        return {
            shopId: SHOP_ID,
            status: wholeNumber(reply.status) ?? 0,
            goods: (reply.goods_list || []).map(decodeGoods),
            nextRefreshTime: wholeNumber(reply.rotation?.next_refresh_time) ?? 0,
        };
    }

    async function purchaseRareShop(rawInput) {
        const input = validatePurchaseInput(rawInput);
        const requestType = type('RefreshShopBuyRequest');
        const replyType = type('RefreshShopBuyReply');
        // Worker owns the account mutex/scene around this whole read + write.
        // Do not add a second scene lease or reverse the worker's lock order.
        let shop;
        try { shop = await getRareShop(); } catch {
            throw shopError('RARE_SHOP_NOT_SENT', '读取货架失败，购买请求未发送，请刷新后核对');
        }
        const matches = shop.goods.filter(goods => goods.index === input.index);
        if (matches.length !== 1) throw shopError('RARE_SHOP_SLOT_STALE', '货架已变化，请刷新后重新确认');
        const slot = matches[0];
        if (slot.itemId !== input.expected.itemId || slot.priceId !== input.expected.priceId || slot.price !== input.expected.price) {
            throw shopError('RARE_SHOP_SLOT_STALE', '物品、币种或价格已变化，请刷新后重新确认');
        }
        if (input.count > slot.remaining || (slot.totalLimit > 0 && input.count > slot.totalLimit)) {
            throw shopError('RARE_SHOP_STOCK_CHANGED', `剩余库存或限购不足，当前剩余 ${slot.remaining} 颗`);
        }
        const totalCost = BigInt(slot.price) * BigInt(input.count);
        if (totalCost > MAX_INT64) throw shopError('RARE_SHOP_INVALID_INPUT', '购买总价超出可确认范围');
        const body = requestType.encode(requestType.create({ shop_id: SHOP_ID, source: 1, index: input.index, count: input.count })).finish();
        let responded = false;
        try {
            const response = await send(SERVICE, 'RefreshShopBuy', body, 20000);
            responded = true;
            const reply = replyType.decode(unwrap(response));
            const itemId = wholeNumber(reply.get_item?.id, { positive: true });
            const itemCount = wholeNumber(reply.get_item?.count, { positive: true });
            const costId = wholeNumber(reply.cost_item?.id, { positive: true });
            const costCount = amount(reply.cost_item?.count);
            const updated = decodeGoods(reply.goods);
            if (itemId !== slot.itemId || itemCount !== input.count || costId !== slot.priceId || costCount !== totalCost.toString()
                || updated.index !== slot.index || updated.itemId !== slot.itemId) {
                throw new Error('Purchase response mismatch');
            }
            return {
                status: 'confirmed', outcomeUnknown: false,
                item: { ...itemMeta(itemId), count: itemCount },
                cost: { ...itemMeta(costId), count: costCount },
                goods: updated,
                nextRefreshTime: wholeNumber(reply.rotation?.next_refresh_time) ?? shop.nextRefreshTime,
            };
        } catch (error) {
            const serverCode = extractServerCode(error);
            if (serverCode) throw shopError('RARE_SHOP_REJECTED', `游戏拒绝购买（错误码 ${serverCode}）`, { serverCode });
            if (!responded && (error?.approved === false || error?.outcomeUnknown === false || ['ENCODE_TIMEOUT', 'GATEWAY_BUSY'].includes(error?.code))) {
                throw shopError('RARE_SHOP_NOT_SENT', '购买请求未发送，请刷新货架后再操作');
            }
            throw shopError('RARE_SHOP_OUTCOME_UNKNOWN', '购买结果未能确认，请先核对游戏背包与余额，勿重复提交', { outcomeUnknown: true });
        }
    }

    return { getRareShop, purchaseRareShop };
}

const service = createRareShopService();
module.exports = { ...service, createRareShopService, validatePurchaseInput };
