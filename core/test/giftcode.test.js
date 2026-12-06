const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const protobuf = require('protobufjs');
const { createGiftCodeService, normalizeGiftCode, classifyGiftCodeError } = require('../src/services/giftcode');

const root = new protobuf.Root().loadSync(path.join(__dirname, '../src/proto/giftcode.proto'), { keepCase: true });
const types = { GiftCodeRedeemRequest: root.lookupType('gamepb.giftcode.GiftCodeRedeemRequest') };

for (const reply of [Buffer.alloc(0), { body: Buffer.from('0801', 'hex') }]) {
    test(`gift code preserves case, sends once, and does not guess rewards (${Buffer.isBuffer(reply) ? 'buffer' : 'wrapped'})`, async () => {
        const calls = [];
        const service = createGiftCodeService({ types, sendMsgAsync: async (...args) => { calls.push(args); return reply; } });
        const result = await service.redeemGiftCode('  AbC中文09  ');
        assert.equal(calls.length, 1);
        assert.equal(calls[0][0], 'gamepb.giftcode.GiftCodeService');
        assert.equal(calls[0][1], 'RedeemGiftCode');
        assert.equal(types.GiftCodeRedeemRequest.decode(calls[0][2]).code, 'AbC中文09');
        assert.equal(result.status, 'accepted');
        assert.equal(result.rewardsConfirmed, false);
        assert.deepEqual(result.items, []);
        assert.equal(Object.hasOwn(result, 'code'), false);
        assert.match(result.message, /核实|确认/);
    });
}

test('gift code validates before sending', async () => {
    let calls = 0;
    const service = createGiftCodeService({ types, sendMsgAsync: async () => { calls++; return Buffer.alloc(0); } });
    for (const value of ['', '   ', 'x'.repeat(65), null, 123, {}]) {
        await assert.rejects(() => service.redeemGiftCode(value), error => error.code === 'GIFT_CODE_INVALID');
    }
    assert.equal(calls, 0);
    assert.equal(normalizeGiftCode('x'.repeat(64)).length, 64);
});

test('gift code handles local plain gateway errors and rate limit without leaking code', async () => {
    for (const serverCode of [1048002, 1048006, 123456]) {
        let calls = 0;
        const service = createGiftCodeService({ types, sendMsgAsync: async () => {
            calls++;
            throw new Error(`RedeemGiftCode 错误: code=${serverCode} SECRET_USER_CODE`);
        } });
        await assert.rejects(() => service.redeemGiftCode('SECRET_USER_CODE'), error => {
            assert.equal(error.serverCode, serverCode);
            assert.equal(error.outcomeUnknown, false);
            assert.equal(error.rateLimited === true, serverCode === 1048006);
            assert.equal(error.message.includes('SECRET_USER_CODE'), false);
            return true;
        });
        assert.equal(calls, 1);
    }
});

test('gift code timeout and malformed transport response are unknown, never resent', async () => {
    for (const response of ['timeout', 'disconnected', 'missing']) {
        let calls = 0;
        const service = createGiftCodeService({ types, sendMsgAsync: async () => {
            calls++;
            if (response === 'missing') return {};
            throw Object.assign(new Error('secret echo'), { code: response === 'timeout' ? 'REQUEST_TIMEOUT' : 'CONNECTION_CLOSED' });
        } });
        await assert.rejects(() => service.redeemGiftCode('secret'), error => error.outcomeUnknown === true && error.code === 'GIFT_CODE_OUTCOME_UNKNOWN');
        assert.equal(calls, 1);
    }
});

test('gift code explicitly unsent host errors stay known failures', () => {
    assert.equal(classifyGiftCodeError({ approved: false, code: 'WORKER_RPC_TIMEOUT' }).outcomeUnknown, false);
    assert.equal(classifyGiftCodeError({ approved: true, code: 'WORKER_RPC_TIMEOUT' }).outcomeUnknown, true);
    assert.equal(classifyGiftCodeError({ code: 'ENCODE_TIMEOUT' }).outcomeUnknown, false);
});

test('gift code resolved metadata errors are not treated as accepted', async () => {
    const service = createGiftCodeService({ types, sendMsgAsync: async () => ({ body: Buffer.alloc(0), meta: { error_code: 1048006 } }) });
    await assert.rejects(() => service.redeemGiftCode('abc'), error => error.rateLimited === true);
});
