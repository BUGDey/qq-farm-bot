'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const filename = require.resolve('../src/services/farm-api');
const localRequire = createRequire(filename);
const { types, loadProto } = require('../src/utils/proto');
const protoReady = loadProto();
const { createLandForecast } = require('../src/services/level-forecast');
const now = 1_800_000_000;
const rows = [{ id: 1, unlocked: true, buff: { plant_exp_bonus: 0 },
    plant: { id: 201, phases: [{ phase: 2, begin_time: now }, { phase: 6, begin_time: now + 120 }] } }];
function fixture() {
    const user = { gid: 10, exp: 0 };
    const requests = [];
    const observer = createLandForecast({ clock: () => now, getPlant: () => ({ exp: 100 }) });
    const network = { getUserState: () => user, sendMsgAsync: (service, method, payload) => new Promise((resolve, reject) => {
        requests.push({ service, method, payload, resolve, reject });
    }) };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, require(id) {
        if (id === '../utils/network') return network;
        if (id === './level-forecast') return observer;
        return localRequire(id);
    } }, { filename });
    const forecast = () => observer.getLevelForecast(user, { current: 0, needed: 100 },
        { connection: { connected: true }, uptime: 0 }, { farm: true });
    const reply = (index = 0) => requests[index].resolve({ body: types.AllLandsReply.encode(types.AllLandsReply.create({ lands: rows })).finish() });
    return { api: module.exports, user, observer, requests, forecast, reply };
}

test('existing AllLands reads seed the forecast without an extra request and preserve the decoded reply', async () => {
    await protoReady;
    const h = fixture();
    const reading = h.api.getAllLands();
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].service, 'gamepb.plantpb.PlantService');
    assert.equal(h.requests[0].method, 'AllLands');
    h.reply();
    const reply = await reading;
    assert.equal(reply.lands.length, 1);
    assert.equal(Number(reply.lands[0].plant.id), 201);
    assert.equal(h.forecast().source, 'planted');
    assert.equal(h.forecast().estimatedAt, (now + 120) * 1000);
    assert.equal(h.requests.length, 1);
    reply.lands.length = 0;
    assert.equal(h.forecast().scheduledExp, 100);
});

for (const [label, change] of [
    ['user identity', h => { h.user.gid += 1; }],
    ['experience', h => { h.user.exp += 1; }],
    ['land generation', h => { h.observer.invalidateLandForecast(); }],
]) {
    test(`late AllLands reply cannot populate a forecast after ${label} changes`, async () => {
        await protoReady;
        const h = fixture();
        const reading = h.api.getAllLands();
        change(h);
        h.reply();
        assert.equal((await reading).lands.length, 1, 'the original caller still receives its decoded reply');
        assert.equal(h.forecast().source, 'unavailable');
    });
}

test('an AllLands query failing preserves its error and does not invent harvest data', async () => {
    await protoReady;
    const h = fixture();
    const reading = h.api.getAllLands();
    const error = Object.assign(new Error('fixture land timeout'), { code: 'REQUEST_TIMEOUT' });
    h.requests[0].reject(error);
    await assert.rejects(reading, result => result === error);
    assert.equal(h.forecast().source, 'unavailable');
});

test('transport-only invalidation never loads the game catalog', () => {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(require.resolve('../src/services/level-forecast'), 'utf8'), {
        module, exports: module.exports, require(id) {
            assert.equal(id, '../utils/utils', 'catalog loading is not needed until a crop is forecast');
            return { getServerTimeSec: () => now };
        },
    });
    module.exports.invalidateLandForecast();
    const finish = module.exports.beginLandForecastMutation();
    finish();
    assert.equal(module.exports.affectsLandForecast('gamepb.plantpb.PlantService', 'Harvest'), true);
});
