const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Set both paths before loading the real scheduler/logger; never touch account data.
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-scheduler-snapshot-'));
const environment = { FARM_DATA_DIR: process.env.FARM_DATA_DIR, FARM_LOG_DIR: process.env.FARM_LOG_DIR };
process.env.FARM_DATA_DIR = path.join(temporary, 'data');
process.env.FARM_LOG_DIR = path.join(temporary, 'logs');

const { createScheduler } = require('../src/services/scheduler');
const { getActiveVersion, readResourceJson, withResourceVersion } = require('../src/config/game-resources');
const { installDirectory, rollbackResources } = require('../src/config/install-game-resources');
const sources = { first: path.join(temporary, 'first'), second: path.join(temporary, 'second') };
const fixtures = {
    first: [{ id: 987654321, name: 'snapshot-first' }],
    second: [{ id: 987654321, name: 'snapshot-second' }],
};

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    // Callback failures also reject signals the main test has not awaited yet.
    promise.catch(() => {});
    return { promise, resolve, reject };
}

test.before(async () => {
    for (const [name, source] of Object.entries(sources)) {
        await fs.promises.mkdir(source, { recursive: true });
        await fs.promises.writeFile(path.join(source, 'ItemInfo.json'), JSON.stringify(fixtures[name]));
    }
});

test.after(async () => {
    for (const [name, value] of Object.entries(environment)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    await fs.promises.rm(temporary, { recursive: true, force: true });
});

async function exerciseTimerSnapshots(t, kind) {
    const firstVersion = await installDirectory(sources.first);
    const versions = { first: firstVersion };
    const scheduler = createScheduler(`resource-snapshot-${kind}`);
    const started = Array.from({ length: 3 }, deferred);
    const release = Array.from({ length: 3 }, deferred);
    const completed = deferred();
    let currentCallback = Promise.resolve();
    let disposed = false;
    t.after(async () => {
        disposed = true;
        scheduler.dispose();
        release.forEach(signal => signal.resolve());
        await currentCallback;
    });

    const pointer = path.join(process.env.FARM_DATA_DIR, 'game-resources', 'active.json');
    const originalRead = fs.readFileSync;
    let pointerReads = 0;
    t.mock.method(fs, 'readFileSync', function (file, ...args) {
        if (String(file) === pointer) pointerReads++;
        return originalRead.call(this, file, ...args);
    });

    let round = 0;
    let roundStart = 0;
    let updateReads = 0;
    const measurements = [];
    const expected = ['second', 'first', 'second'];

    async function runRound() {
        const index = round++;
        try {
            assert.ok(index < expected.length, 'the timer must stop after the expected rounds');
            const name = expected[index];
            let resourceReads = 0;
            const sample = () => {
                let rows;
                for (let read = 0; read < 20; read++) {
                    assert.equal(getActiveVersion(), versions[name]);
                    const next = readResourceJson('ItemInfo.json');
                    resourceReads++;
                    // Resource reads also contain approved builtin supplements; compare the
                    // version-specific synthetic row while retaining whole-resource identity checks.
                    assert.deepEqual(next.filter(row => row.id === fixtures[name][0].id), fixtures[name]);
                    if (rows) assert.equal(next, rows);
                    rows = next;
                }
                return rows;
            };
            const beforeAwait = sample();
            started[index].resolve();
            await release[index].promise;
            assert.equal(sample(), beforeAwait, 'an active callback keeps its snapshot across await');
            await withResourceVersion(async () => {
                assert.equal(sample(), beforeAwait, 'a nested default snapshot reuses the callback version');
                await new Promise(resolve => setImmediate(resolve));
                assert.equal(sample(), beforeAwait, 'a nested async operation keeps the same resource object');
            });
            const reads = pointerReads - roundStart - updateReads;
            assert.equal(reads, 1, 'a fresh callback reads active.json once, regardless of repeated resource access');
            measurements.push({ version: name, pointerReads: reads, resourceReads });
            roundStart = pointerReads;
            updateReads = 0;
            if (index === expected.length - 1) {
                scheduler.clear('round');
                completed.resolve();
            } else if (kind === 'timeout' && !disposed) {
                // This timer is created inside the previous callback's old ALS context.
                scheduler.setTimeoutTask('round', 0, onTimer);
            }
        } catch (error) {
            scheduler.clear('round');
            started.forEach(signal => signal.reject(error));
            completed.reject(error);
        }
    }

    function onTimer() {
        currentCallback = runRound();
        return currentCallback;
    }

    await withResourceVersion(async () => {
        assert.equal(getActiveVersion(), firstVersion);
        versions.second = await installDirectory(sources.second);
        assert.notEqual(versions.second, firstVersion);
        assert.equal(getActiveVersion(), firstVersion, 'the creator still holds the old snapshot after installation');
        roundStart = pointerReads;
        if (kind === 'timeout') scheduler.setTimeoutTask('round', 0, onTimer);
        else scheduler.setIntervalTask('round', 1, onTimer);
    });

    // Only callback signals control the update points; no sleep/poll timing assumptions.
    for (let index = 0; index < expected.length; index++) {
        await started[index].promise;
        const beforeUpdate = pointerReads;
        if (index === 0) assert.equal(await rollbackResources(), firstVersion);
        if (index === 1) assert.equal(await installDirectory(sources.second), versions.second);
        updateReads += pointerReads - beforeUpdate;
        release[index].resolve();
    }
    await completed.promise;
    assert.deepEqual(measurements.map(row => row.version), expected);
    assert.deepEqual(measurements.map(row => row.pointerReads), [1, 1, 1]);
    assert.deepEqual(measurements.map(row => row.resourceReads), [80, 80, 80]);
    t.diagnostic(JSON.stringify({ timer: kind, rounds: measurements }));
}

test('timeout callbacks refresh inherited resource versions while nested async reads keep one snapshot', { timeout: 10000 }, async t => {
    await exerciseTimerSnapshots(t, 'timeout');
});

test('interval callbacks observe installs and rollbacks without rereading the active pointer within a round', { timeout: 10000 }, async t => {
    await exerciseTimerSnapshots(t, 'interval');
});
