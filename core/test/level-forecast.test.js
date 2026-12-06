'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Long = require('long');
const { buildHarvestEvents, calculateLevelForecast, createLandForecast, affectsLandForecast } = require('../src/services/level-forecast');
const getPlant = id => id === 201 ? { exp: 100, grow_phases: '种子:10;生长:20;成熟:0' }
    : id === 202 ? { exp: 80, grow_phases: '种子:10;生长:20;盛开:0' } : null;
const now = 1_800_000_000;
function land(id = 1, at = now + 120, overrides = {}) {
    return { id, unlocked: true, buff: { plant_exp_bonus: 5000 },
        plant: { id: 201, phases: [{ phase: 2, begin_time: now - 10 }, { phase: 6, begin_time: at }] }, ...overrides };
}
function calculate(overrides = {}) {
    return calculateLevelForecast({ lands: [land()], nowSec: now, remainingExp: 120, historyRate: 360,
        connected: true, autoHarvest: true, getPlant, ...overrides });
}

test('unknown level requirements remain unknown instead of claiming zero experience is needed', () => {
    const observer = createLandForecast({ getPlant, clock: () => now });
    for (const progress of [null, {}, { current: 0, needed: 0 }, { current: -1, needed: 100 }]) {
        const result = observer.getLevelForecast({ gid: 1, exp: 0 }, progress,
            { connection: { connected: true }, uptime: 120, sessionExpGained: 100 }, { farm: true });
        assert.equal(result.remainingExp, null);
        assert.equal(result.source, 'unavailable');
        assert.equal(result.estimatedAt, null);
    }
    for (const remainingExp of [null, undefined, '', NaN]) {
        assert.equal(calculate({ remainingExp }).remainingExp, null);
    }
});

test('current-season forecast uses server time and land bonus, never the configured duration or future seasons', () => {
    const result = calculate();
    assert.equal(result.source, 'planted');
    assert.equal(result.scheduledExp, 150);
    assert.equal(result.plotCount, 1);
    assert.equal(result.estimatedAt, (now + 120) * 1000);
    assert.equal(calculate({ remainingExp: 400, historyRate: 0 }).estimatedAt, null);
});

test('2x2 crops, duplicate lands, slaves and locked plots never multiply harvest experience', () => {
    const big = land(1, now + 120, { slave_land_ids: [2, 3, 4] });
    const rows = [land(2), big, land(3), land(4, now + 90, { master_land_id: 1 }), big, land(5, now, { unlocked: false })];
    assert.deepEqual(buildHarvestEvents(rows, now, getPlant), [{ landId: 1, at: now + 120, exp: 150 }]);
});

test('dead, unknown, missing bonus and missing timing data stay unknown even after their old maturity time', () => {
    const rows = [
        land(1, now - 60, { plant: { id: 201, phases: [{ phase: 7, begin_time: now - 100 }, { phase: 6, begin_time: now - 60 }] } }),
        land(2, now, { buff: null }), land(3, now, { buff: {} }),
        land(4, now, { plant: { id: 999, phases: [{ phase: 6, begin_time: now }] } }),
        land(5, now, { plant: { id: 201, phases: [{ phase: 2, begin_time: 0 }, { phase: 6 }] } }),
        land(6, now, { plant: { id: 201, phases: [{ phase: 0, begin_time: now }] } }),
    ];
    assert.deepEqual(buildHarvestEvents(rows, now, getPlant), []);
});

test('maturity phase record 19 and a flowering final configured suffix are supported', () => {
    for (const phases of [
        [{ phase: 2, phase_id: 19, begin_time: now + 30 }],
        [{ phase: 19, begin_time: now + 30 }],
        [{ phase: 2, begin_time: now - 10 }, { phase: 2, begin_time: now + 30 }],
    ]) {
        const row = land(1, now, { plant: { id: 202, phases } });
        assert.deepEqual(buildHarvestEvents([row], now, getPlant), [{ landId: 1, at: now + 30, exp: 120 }]);
    }
});

test('Long values and millisecond maturity times are normalized without changing input', () => {
    const row = land(Long.fromNumber(1), (now + 120) * 1000, { buff: { plant_exp_bonus: Long.fromNumber(5000) } });
    row.plant.id = Long.fromNumber(201);
    assert.deepEqual(buildHarvestEvents([row], now, getPlant), [{ landId: 1, at: now + 120, exp: 150 }]);
    assert.equal(Long.isLong(row.id), true);
});

test('historical experience extends only the remaining gap after the last scheduled harvest', () => {
    const result = calculate({ lands: [land(1), land(2, now + 240)], remainingExp: 480 });
    assert.equal(result.source, 'mixed');
    assert.equal(result.scheduledExp, 300);
    assert.equal(result.estimatedAt, (now + 240 + 1800) * 1000);
    const history = calculate({ lands: [], remainingExp: 360 });
    assert.equal(history.source, 'history');
    assert.equal(history.estimatedAt, (now + 3600) * 1000);
});

test('manual harvesting may project current crops, but disabled automation or quiet time never extrapolates history', () => {
    assert.equal(calculate({ autoHarvest: false }).source, 'planted');
    assert.equal(calculate({ autoHarvest: false }).automatic, false);
    assert.equal(calculate({ autoHarvest: false, remainingExp: 200 }).estimatedAt, null);
    assert.equal(calculate({ quiet: true, remainingExp: 200 }).estimatedAt, null);
    assert.equal(calculate({ lands: [land(1, now - 1)] }).source, 'ready');
    assert.equal(calculate({ connected: false }).estimatedAt, null);
    assert.equal(calculate({ connected: false }).scheduledExp, 0);
});

function observerFixture() {
    let time = now;
    const observer = createLandForecast({ getPlant, clock: () => time });
    const user = { gid: 10, exp: 1000 };
    const progress = { current: 80, needed: 200 };
    const stats = { connection: { connected: true }, uptime: 59, sessionExpGained: 100 };
    const forecast = () => observer.getLevelForecast(user, progress, stats, { farm: true });
    const remember = (rows = [land()], revision = observer.getLandForecastRevision()) => observer.rememberLandForecast(rows, user, revision);
    return { observer, user, progress, stats, forecast, remember, advance: seconds => { time += seconds; } };
}

test('land snapshots expire after 180 seconds and cannot cross user, experience or clock boundaries', () => {
    for (const change of [h => { h.user.gid += 1; }, h => { h.user.exp += 1; }, h => h.advance(181), h => h.advance(-1)]) {
        const h = observerFixture();
        h.remember();
        assert.equal(h.forecast().source, 'planted');
        change(h);
        assert.equal(h.forecast().source, 'unavailable');
    }
    const h = observerFixture();
    h.remember();
    h.advance(180);
    assert.equal(h.forecast().source, 'ready');
});

test('mutation generations reject late reads and all snapshots observed while a write is in flight', () => {
    const h = observerFixture();
    const before = h.observer.getLandForecastRevision();
    const endFirst = h.observer.beginLandForecastMutation();
    const endSecond = h.observer.beginLandForecastMutation();
    h.remember();
    assert.equal(h.forecast().source, 'unavailable');
    endFirst();
    endFirst();
    h.remember();
    assert.equal(h.forecast().source, 'unavailable');
    endSecond();
    h.remember([land()], before);
    assert.equal(h.forecast().source, 'unavailable');
    h.remember();
    assert.equal(h.forecast().source, 'planted');
    h.observer.invalidateLandForecast();
    assert.equal(h.forecast().source, 'unavailable');
});

test('snapshot retains primitive Long inputs and cannot be mutated by a consumer of the original reply', () => {
    const h = observerFixture();
    const row = land(Long.fromNumber(1));
    row.plant.id = Long.fromNumber(201);
    row.plant.phases[1].begin_time = Long.fromNumber(now + 120);
    h.remember([row]);
    row.plant.phases.length = 0;
    row.buff.plant_exp_bonus = 0;
    assert.equal(h.forecast().scheduledExp, 150);
    assert.equal(h.forecast().source, 'planted');
});

test('historical fallback requires at least 60 seconds from this worker session and positive gains', () => {
    const h = observerFixture();
    assert.equal(h.forecast().source, 'unavailable');
    h.stats.uptime = 60;
    assert.equal(h.forecast().source, 'history');
    h.stats.sessionExpGained = -1;
    assert.equal(h.forecast().source, 'unavailable');
    h.stats.sessionExpGained = 100;
    h.stats.connection.connected = false;
    assert.equal(h.forecast().source, 'unavailable');
});

test('only farm mutations invalidate land observations; ordinary reads and ranch commerce are excluded', () => {
    assert.equal(affectsLandForecast('gamepb.plantpb.PlantService', 'Harvest'), true);
    assert.equal(affectsLandForecast('gamepb.plantpb.PlantService', 'AllLands'), false);
    assert.equal(affectsLandForecast('gamepb.plantpb.PlantService', 'CheckCanOperate'), false);
    assert.equal(affectsLandForecast('gamepb.itempb.ItemService', 'Use'), true);
    assert.equal(affectsLandForecast('gamepb.itempb.ItemService', 'BatchUse'), true);
    assert.equal(affectsLandForecast('gamepb.itempb.ItemService', 'Bag'), false);
    assert.equal(affectsLandForecast('gamepb.ranchpb.RanchService', 'Purchase'), false);
});
