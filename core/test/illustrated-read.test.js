'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = path.resolve(__dirname, '../src/services/illustrated.js');
const source = fs.readFileSync(sourcePath, 'utf8');

function fixture() {
    const f = { calls: 0, logs: [], body: Buffer.alloc(0), decoded: { items: [] } };
    const codec = {
        create: value => value,
        encode: value => {
            if (f.encodeError) throw f.encodeError;
            f.input = value;
            return { finish: () => Buffer.alloc(0) };
        },
    };
    const modules = {
        '../utils/proto': { types: {
            GetIllustratedListV2Request: codec,
            GetIllustratedListV2Reply: { decode: () => {
                if (f.decodeError) throw f.decodeError;
                return f.decoded;
            } },
        } },
        '../utils/network': { sendMsgAsync: async (service, method) => {
            assert.equal(service, 'gamepb.illustratedpb.IllustratedService');
            assert.equal(method, 'GetIllustratedListV2');
            f.calls++;
            if (f.error) throw f.error;
            return { body: f.body };
        } },
        '../utils/utils': { toNum: Number },
        './logger': { createModuleLogger: () => ({
            info: () => {},
            error: (...args) => f.logs.push(args),
        }) },
    };
    const module = { exports: {} };
    vm.runInNewContext(source, {
        module, exports: module.exports, Buffer,
        require: id => {
            assert.ok(Object.hasOwn(modules, id), `Unexpected dependency: ${id}`);
            return modules[id];
        },
    }, { filename: sourcePath });
    f.service = module.exports;
    return f;
}

function varint(value) {
    let remaining = BigInt(value);
    const result = [];
    do {
        let byte = Number(remaining & 0x7fn);
        remaining >>= 7n;
        if (remaining) byte |= 0x80;
        result.push(byte);
    } while (remaining);
    return Buffer.from(result);
}
function field(id, value) {
    return Buffer.concat([varint(id << 3), varint(value)]);
}
function message(id, bytes) {
    return Buffer.concat([varint((id << 3) | 2), varint(bytes.length), bytes]);
}

test('illustrated read preserves a rejected RPC and recovers on a later read', async () => {
    const f = fixture();
    const error = Object.assign(new Error('offline fixture timeout'), { code: 'ENCODE_TIMEOUT' });
    f.error = error;
    await assert.rejects(f.service.getIllustratedListV2(), actual => actual === error);
    assert.equal(f.calls, 1);
    assert.ok(f.logs.some(([event]) => event === '获取图鉴列表失败'));
    f.error = null;
    const reply = await f.service.getIllustratedListV2();
    assert.equal(reply.items.length, 0);
    assert.equal(f.calls, 2);
});

test('illustrated read retains typed items, summary and original request arguments', async () => {
    const f = fixture();
    f.decoded = { items: [{ seed_id: 2001, unlocked: true }] };
    f.body = Buffer.concat([field(2, 9), field(3, 2)]);
    const reply = await f.service.getIllustratedListV2(true, 2);
    assert.equal(reply.items, f.decoded.items);
    assert.equal(reply.current_score, 9);
    assert.equal(reply.level, 2);
    assert.equal(f.input.refresh, true);
    assert.equal(f.input.illustrated_type, 2);
});

test('illustrated read keeps valid raw fallback when typed decoding fails', async () => {
    const f = fixture();
    f.decodeError = new Error('typed schema fixture mismatch');
    f.body = message(1, Buffer.concat([
        field(1, 204009), field(3, 1), field(7, 1),
        message(8, Buffer.concat([field(1, 4), field(2, 14), field(3, 60)])),
    ]));
    const reply = await f.service.getIllustratedListV2();
    assert.equal(reply.items.length, 1);
    assert.equal(reply.items[0].seed_id, 204009);
    assert.equal(reply.items[0].unlocked, true);
    assert.equal(reply.items[0].has_reward, true);
    assert.equal(reply.items[0].guarantee_info.current, 14);
    assert.equal(reply.items[0].guarantee_info.total, 60);
});

test('illustrated read accepts an empty successful response', async () => {
    const f = fixture();
    const reply = await f.service.getIllustratedListV2();
    assert.equal(reply.items.length, 0);
    assert.equal(reply.__raw.rawItemCount, 0);
    assert.equal(reply.current_score, 0);
    assert.equal(f.logs.length, 0);
});

test('illustrated read rejects a missing body instead of inventing an empty book', async () => {
    const f = fixture();
    f.body = undefined;
    f.decodeError = new Error('body missing');
    await assert.rejects(f.service.getIllustratedListV2(), error => error.name === 'TypeError');
    assert.equal(f.calls, 1);
});

test('illustrated request encoding errors never send an RPC', async () => {
    const f = fixture();
    const error = new Error('request encoding fixture failure');
    f.encodeError = error;
    await assert.rejects(f.service.getIllustratedListV2(), actual => actual === error);
    assert.equal(f.calls, 0);
});
