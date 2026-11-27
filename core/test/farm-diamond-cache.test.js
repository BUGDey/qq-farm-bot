const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/services/farm-diamond-cache.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));

function fixture(files = new Map()) {
    let now = 100000;
    let directory = '/fixture/one';
    const counts = { reads: 0, writes: 0, attempts: 0 };
    let failNextWrite = false;
    const context = {
        module: { exports: {} },
        Date: { now: () => now },
        require(name) {
            if (name === '../config/runtime-paths') {
                return { getDataFile: file => `${directory}/${file}` };
            }
            if (name === './json-db') {
                return {
                    readJsonFile(file, fallback) {
                        counts.reads++;
                        return files.has(file) ? clone(files.get(file)) : fallback();
                    },
                    writeJsonFileAtomic(file, value) {
                        counts.attempts++;
                        if (failNextWrite) {
                            failNextWrite = false;
                            throw new Error('fixture write failed');
                        }
                        counts.writes++;
                        files.set(file, clone(value));
                    }
                };
            }
            throw new Error(`Unexpected fixture dependency: ${name}`);
        }
    };
    vm.runInNewContext(source, context, { filename: 'farm-diamond-cache.js' });
    return {
        cache: context.module.exports,
        files,
        counts,
        advance(ms) { now += ms; },
        setDirectory(value) { directory = value; },
        failWrite() { failNextWrite = true; }
    };
}

test('unchanged observations avoid JSON reads and writes while retaining the observation time', () => {
    const f = fixture();
    const first = f.cache.saveFarmDiamond('a', 0);
    assert.deepEqual({ ...first }, { diamond: 0, updatedAt: 100000 });
    for (let i = 1; i <= 40; i++) {
        f.advance(1000);
        const entry = f.cache.saveFarmDiamond('a', '0');
        assert.equal(entry.updatedAt, 100000 + i * 1000);
    }
    assert.deepEqual(f.counts, { reads: 1, writes: 1, attempts: 1 });
    assert.equal(f.files.get(f.cache.CACHE_FILE).a.updatedAt, 100000);
    assert.deepEqual({ ...f.cache.readFarmDiamond('a') }, { diamond: 0, updatedAt: 140000 });
    first.diamond = 999;
    assert.equal(f.cache.readFarmDiamond('a').diamond, 0);
});

test('unchanged balance persists at the sixty-second boundary and changed balance persists immediately', () => {
    const f = fixture();
    f.cache.saveFarmDiamond('a', 20);
    f.advance(59999);
    f.cache.saveFarmDiamond('a', 20);
    assert.equal(f.counts.writes, 1);
    f.advance(1);
    f.cache.saveFarmDiamond('a', 20);
    assert.deepEqual(f.counts, { reads: 2, writes: 2, attempts: 2 });
    assert.equal(f.files.get(f.cache.CACHE_FILE).a.updatedAt, 160000);
    f.advance(1);
    f.cache.saveFarmDiamond('a', 19);
    assert.equal(f.counts.writes, 3);
    assert.deepEqual(f.files.get(f.cache.CACHE_FILE).a, { diamond: 19, updatedAt: 160001 });
});

test('two workers reload the shared table before persisting their account', () => {
    const files = new Map();
    const a = fixture(files);
    const b = fixture(files);
    a.cache.saveFarmDiamond('a', 20);
    b.advance(500);
    b.cache.saveFarmDiamond('b', 80);
    a.advance(1000);
    a.cache.saveFarmDiamond('a', 21);
    assert.deepEqual(files.get(a.cache.CACHE_FILE), {
        a: { diamond: 21, updatedAt: 101000 },
        b: { diamond: 80, updatedAt: 100500 }
    });
    b.advance(1000);
    b.cache.saveFarmDiamond('b', 79);
    assert.equal(files.get(b.cache.CACHE_FILE).a.diamond, 21);
});

test('changing the data directory does not reuse observations or persistence throttling', () => {
    const f = fixture();
    const firstFile = f.cache.CACHE_FILE;
    f.cache.saveFarmDiamond('a', 20);
    f.advance(1000);
    f.setDirectory('/fixture/two');
    assert.notEqual(f.cache.CACHE_FILE, firstFile);
    assert.equal(f.cache.readFarmDiamond('a'), null);
    f.cache.saveFarmDiamond('a', 20);
    assert.equal(f.counts.writes, 2);
    assert.equal(f.files.get(firstFile).a.updatedAt, 100000);
    assert.equal(f.files.get(f.cache.CACHE_FILE).a.updatedAt, 101000);
    f.setDirectory('/fixture/one');
    assert.deepEqual({ ...f.cache.readFarmDiamond('a') }, { diamond: 20, updatedAt: 100000 });
});

test('failed initial, heartbeat, and changed-value writes remain eligible for retry', () => {
    const f = fixture();
    f.failWrite();
    assert.throws(() => f.cache.saveFarmDiamond('a', 20), /fixture write failed/);
    f.cache.saveFarmDiamond('a', 20);
    assert.deepEqual(f.counts, { reads: 2, writes: 1, attempts: 2 });
    f.advance(60000);
    f.failWrite();
    assert.throws(() => f.cache.saveFarmDiamond('a', 20), /fixture write failed/);
    f.cache.saveFarmDiamond('a', 20);
    assert.equal(f.counts.writes, 2);
    f.advance(1000);
    f.failWrite();
    assert.throws(() => f.cache.saveFarmDiamond('a', 21), /fixture write failed/);
    f.cache.saveFarmDiamond('a', 21);
    assert.equal(f.counts.writes, 3);
    assert.equal(f.counts.attempts, 6);
    assert.equal(f.files.get(f.cache.CACHE_FILE).a.diamond, 21);
});

test('reads choose newer persisted data over a local observation and keep newer local observations', () => {
    const f = fixture();
    f.cache.saveFarmDiamond('a', 20);
    f.advance(1000);
    f.cache.saveFarmDiamond('a', 20);
    assert.equal(f.cache.readFarmDiamond('a').updatedAt, 101000);
    f.files.set(f.cache.CACHE_FILE, { a: { diamond: 23, updatedAt: 102000 } });
    assert.deepEqual({ ...f.cache.readFarmDiamond('a') }, { diamond: 23, updatedAt: 102000 });
    f.advance(2000);
    f.cache.saveFarmDiamond('a', 23);
    assert.equal(f.counts.writes, 1);
    assert.equal(f.cache.readFarmDiamond('a').updatedAt, 103000);
    const restarted = fixture(f.files);
    assert.deepEqual({ ...restarted.cache.readFarmDiamond('a') }, { diamond: 23, updatedAt: 102000 });
});

test('invalid values never write and malformed persisted entries remain missing', () => {
    const f = fixture();
    for (const invalid of [-1, NaN, Infinity, 'invalid']) {
        assert.equal(f.cache.saveFarmDiamond('a', invalid), null);
    }
    assert.deepEqual(f.counts, { reads: 0, writes: 0, attempts: 0 });
    f.files.set(f.cache.CACHE_FILE, { a: { diamond: 'invalid', updatedAt: 100000 } });
    assert.equal(f.cache.readFarmDiamond('a'), null);
    f.files.set(f.cache.CACHE_FILE, []);
    assert.equal(f.cache.readFarmDiamond('a'), null);
    assert.equal(f.cache.readFarmDiamond('missing'), null);
});
