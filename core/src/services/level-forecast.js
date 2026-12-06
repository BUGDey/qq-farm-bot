'use strict';

// Transport/gateway processes only need invalidation; load the game catalog when a worker actually forecasts a crop.
const getPlantById = id => require('../config/gameConfig').getPlantById(id);
const { getServerTimeSec } = require('../utils/utils');

const SNAPSHOT_MAX_AGE_SEC = 180;
const HISTORY_MIN_SECONDS = 60;
const number = value => value == null || value === '' ? NaN : Number(value?.toString?.() ?? value);
const nonnegative = value => Number.isFinite(number(value)) ? Math.max(0, number(value)) : 0;
const seconds = value => number(value) > 1e12 ? Math.floor(number(value) / 1000) : number(value);

/** Only the current season has a server-supplied schedule. Count a 2x2 footprint once. */
function buildHarvestEvents(lands, nowSec, getPlant = getPlantById) {
    const list = Array.isArray(lands) ? lands : [];
    const slaves = new Set(list.flatMap(land => (land?.slave_land_ids || []).map(number)));
    const seen = new Set();
    const events = [];
    for (const land of list) {
        const id = number(land?.id);
        const master = number(land?.master_land_id);
        if (!(id > 0) || seen.has(id) || !land.unlocked || slaves.has(id) || (master > 0 && master !== id)) continue;
        seen.add(id);
        const plant = land.plant;
        const phases = Array.isArray(plant?.phases) ? plant.phases : [];
        // The protocol sends a suffix starting with the current phase; never resurrect a dead crop by its clock.
        if (!phases.length || [0, 7].includes(number(phases[0].phase))) continue;
        const config = getPlant(number(plant.id));
        const configuredPhases = String(config?.grow_phases || '').split(';').filter(Boolean);
        const finalName = configuredPhases.at(-1)?.split(':')[0];
        const finalPhase = phases.at(-1);
        const mature = phases.find(phase => [6, 19].includes(number(phase.phase)) || number(phase.phase_id) === 19)
            || (['成熟', '盛开'].includes(finalName) && phases.length <= configuredPhases.length
                && number(finalPhase?.phase) === 2 ? finalPhase : null);
        const at = seconds(mature?.begin_time);
        // Missing server bonuses are unknown, not guesses based on the colour of the soil.
        const bonus = number(land.buff?.plant_exp_bonus);
        const baseExp = number(config?.exp);
        if (!(at > 0) || !Number.isFinite(bonus) || bonus < 0 || !(baseExp > 0)) continue;
        const exp = Math.floor(baseExp * (1 + bonus / 10000));
        if (!Number.isSafeInteger(exp) || exp <= 0) continue;
        events.push({ landId: id, at: Math.max(nowSec, at), exp });
    }
    return events.sort((a, b) => a.at - b.at || a.landId - b.landId);
}

function calculateLevelForecast({ lands, nowSec, remainingExp, historyRate, connected, autoHarvest, quiet = false, getPlant }) {
    const remaining = Number.isFinite(number(remainingExp)) ? Math.max(0, number(remainingExp)) : null;
    const base = {
        generatedAt: nowSec * 1000, remainingExp: remaining, scheduledExp: 0, plotCount: 0, readyExp: 0,
        estimatedAt: null, source: 'unavailable', automatic: !!autoHarvest && !quiet,
    };
    if (!connected || remaining === null || remaining <= 0) return base;
    const events = buildHarvestEvents(lands, nowSec, getPlant);
    base.scheduledExp = events.reduce((sum, event) => sum + event.exp, 0);
    base.plotCount = events.length;
    base.readyExp = events.filter(event => event.at <= nowSec).reduce((sum, event) => sum + event.exp, 0);
    let total = 0;
    for (const event of events) {
        total += event.exp;
        if (total >= remaining) {
            return { ...base, source: event.at <= nowSec ? 'ready' : 'planted', estimatedAt: event.at * 1000 };
        }
    }
    const rate = nonnegative(historyRate);
    if (rate <= 0 || !base.automatic) return base;
    // Extend only the remaining gap AFTER the final known harvest, so historical farm gains are not double counted.
    const startAt = events.length ? events.at(-1).at : nowSec;
    const estimatedAt = (startAt + Math.ceil((remaining - total) / rate * 3600)) * 1000;
    return Number.isSafeInteger(estimatedAt)
        ? { ...base, source: events.length ? 'mixed' : 'history', estimatedAt }
        : base;
}

/** Read-only observer; no timers, persisted state, RPCs or account scheduling decisions. */
function createLandForecast({ getPlant = getPlantById, clock = getServerTimeSec } = {}) {
    let revision = 0;
    let snapshot = null;
    let pendingMutations = 0;
    function invalidateLandForecast() { snapshot = null; revision += 1; }
    function getLandForecastRevision() { return revision; }
    function beginLandForecastMutation() {
        pendingMutations += 1;
        invalidateLandForecast();
        let finished = false;
        return () => {
            if (finished) return;
            finished = true;
            pendingMutations -= 1;
            invalidateLandForecast();
        };
    }
    function rememberLandForecast(lands, user, expectedRevision) {
        if (pendingMutations || revision !== expectedRevision || !Array.isArray(lands) || !(number(user?.gid) > 0)
            || !Number.isFinite(number(user?.exp))) return;
        // Copy only primitive inputs: protobuf Long values lose their methods under structuredClone.
        const copiedLands = lands.map(land => ({
            id: number(land?.id), unlocked: !!land?.unlocked, master_land_id: number(land?.master_land_id),
            slave_land_ids: (land?.slave_land_ids || []).map(number),
            buff: { plant_exp_bonus: number(land?.buff?.plant_exp_bonus) },
            plant: land?.plant ? {
                id: number(land.plant.id),
                phases: (land.plant.phases || []).map(phase => ({
                    phase: number(phase.phase), phase_id: number(phase.phase_id), begin_time: seconds(phase.begin_time),
                })),
            } : null,
        }));
        snapshot = { lands: copiedLands, gid: number(user.gid), exp: number(user.exp), at: clock() };
    }
    function getLevelForecast(user, progress, stats, automation) {
        const nowSec = clock();
        const valid = snapshot && !pendingMutations && snapshot.gid === number(user?.gid)
            && snapshot.exp === number(user?.exp) && nowSec >= snapshot.at && nowSec - snapshot.at <= SNAPSHOT_MAX_AGE_SEC;
        const sessionSeconds = nonnegative(stats?.uptime);
        const needed = number(progress?.needed);
        const current = number(progress?.current);
        return calculateLevelForecast({
            lands: valid ? snapshot.lands : [], nowSec,
            remainingExp: needed > 0 && current >= 0 && Number.isFinite(current) ? Math.max(0, needed - current) : null,
            historyRate: sessionSeconds >= HISTORY_MIN_SECONDS ? nonnegative(stats?.sessionExpGained) / sessionSeconds * 3600 : 0,
            connected: !!stats?.connection?.connected, autoHarvest: !!automation?.farm, getPlant,
        });
    }
    return { invalidateLandForecast, getLandForecastRevision, beginLandForecastMutation, rememberLandForecast, getLevelForecast };
}

function affectsLandForecast(service, method) {
    return (service === 'gamepb.plantpb.PlantService' && !['AllLands', 'CheckCanOperate'].includes(method))
        || (service === 'gamepb.itempb.ItemService' && ['Use', 'BatchUse'].includes(method));
}

module.exports = { buildHarvestEvents, calculateLevelForecast, createLandForecast, affectsLandForecast, ...createLandForecast() };
