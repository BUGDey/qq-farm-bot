const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { createHash } = require('node:crypto');

const settingsPath = require.resolve('../src/services/ranch-settings');
const source = fs.readFileSync(settingsPath, 'utf8');

function resources(base, label) {
    return {
        config: {
            MCItemInfo: [
                { id: base + 1, name: `${label} product`, type: 106, sells: '1007:1' },
                { id: base + 2, name: `${label} byproduct`, type: 107, sells: '1007:25' },
                { id: base + 3, type: 106, sells: '1007:1', sell_cond: 'locked' },
                { id: base + 4, type: 107, sells: '1007:1', cond_sells: 'locked' },
                { id: base + 5, type: 106, sells: '7002:1' },
                { id: base + 6, type: 105, sells: '1007:1' },
                { id: base + 7, type: 106, sells: '1007:0' },
                { id: base + 10, name: `${label} can` },
                { id: base + 20, name: `${label} cub` },
            ],
            MCCanConfig: [{ id: base + 10 }, { id: base + 11 }],
            MCAnimalConfig: [
                { cub_item_id: base + 20, enable_flag: true },
                { cub_item_id: base + 21, enable_flag: false },
                { cub_item_id: base + 22, enable_flag: 1 },
            ],
        },
        shop: {
            MCGoods: [
                { id: base + 30, item_id: base + 20, shop_id: 5, price_id: 1007 },
                { id: base + 31, item_id: base + 11, shop_id: 6, price_id: 1007 },
                { id: base + 32, item_id: base + 20, shop_id: 4, price_id: 1007 },
                { id: base + 33, item_id: base + 20, shop_id: 5, price_id: 7002 },
            ],
        },
    };
}

function expectedOptions(base, label) {
    return {
        sellItems: [{ id: String(base + 1), name: `${label} product` }, { id: String(base + 2), name: `${label} byproduct` }],
        canItems: [{ id: String(base + 10), name: `${label} can` }, { id: String(base + 11), name: `物品 ${base + 11}` }],
        cubItems: [{ id: String(base + 20), name: `${label} cub` }],
        buyGoods: [{ id: String(base + 30), name: `${label} cub` }, { id: String(base + 31), name: `商品 ${base + 31}` }],
    };
}

function assertPolicyChoices(policy, options) {
    for (const [key, option] of [['sellItemIds', 'sellItems'], ['canItemIds', 'canItems'], ['cubItemIds', 'cubItems']]) {
        assert.deepEqual(policy[key], options[option].map(row => row.id), key);
    }
}

function fixture() {
    const versions = { first: resources(1000, 'first'), second: resources(2000, 'second') };
    const counts = { pointerReads: 0, resourceReads: 0, namesBuilds: 0, sellScans: 0, canScans: 0, cubScans: 0, goodsScans: 0 };
    function track(rows, method, key) {
        Object.defineProperty(rows, method, { configurable: true, value(...args) {
            counts[key]++;
            return Array.prototype[method].apply(this, args);
        } });
    }
    function trackResources({ config, shop }) {
        track(config.MCItemInfo, 'map', 'namesBuilds');
        track(config.MCItemInfo, 'filter', 'sellScans');
        track(config.MCCanConfig, 'map', 'canScans');
        track(config.MCAnimalConfig, 'filter', 'cubScans');
        track(shop.MCGoods, 'filter', 'goodsScans');
    }
    Object.values(versions).forEach(trackResources);
    let active = 'first';
    let snapshot;
    let onRead;
    const readVersion = () => { counts.pointerReads++; return active; };
    const readResourceJson = name => {
        counts.resourceReads++;
        const current = versions[snapshot ?? readVersion()];
        const value = name === 'RanchConfig.json' ? current.config : current.shop;
        onRead?.(name);
        return value;
    };
    const api = {
        readResourceJson,
        withResourceVersion(action) {
            const previous = snapshot;
            snapshot = snapshot ?? readVersion();
            try { return action(); } finally { snapshot = previous; }
        },
        // Keep the old proxy behavior in the fixture so the regression measures its repeated reads too.
        resourceObject: name => new Proxy({}, { get: (_, key) => readResourceJson(name)[key] }),
        resourceMap(name, build) {
            let previous; let index;
            return new Proxy(new Map(), { get: (_, key) => {
                const current = readResourceJson(name);
                if (current !== previous) { index = build(current); previous = current; }
                return typeof index[key] === 'function' ? index[key].bind(index) : index[key];
            } });
        },
    };
    const isolated = new Module(settingsPath, module);
    isolated.require = name => {
        assert.equal(name, '../config/game-resources');
        return api;
    };
    isolated._compile(source, settingsPath);
    return {
        settings: isolated.exports, counts, versions,
        activate: name => { active = name; },
        onRead: callback => { onRead = callback; },
        replace(name, next) { trackResources(next); versions[name] = next; },
    };
}

test('simple normalization scans each resource table once and reads one version pointer per call', t => {
    const { settings, counts } = fixture();
    const start = performance.now();
    for (let i = 0; i < 100; i++) assertPolicyChoices(settings.normalizePolicy({ mode: 'simple' }, true), expectedOptions(1000, 'first'));
    t.diagnostic(JSON.stringify({ iterations: 100, ...counts, elapsedMs: performance.now() - start }));
    assert.equal(counts.namesBuilds, 1);
    for (const key of ['sellScans', 'canScans', 'cubScans', 'goodsScans']) assert.equal(counts[key], 1, key);
    assert.equal(counts.pointerReads, 100);
    assert.equal(counts.resourceReads, 200);
});

test('public option arrays and rows and normalized ID lists cannot mutate the cached policy choices', () => {
    const { settings, counts } = fixture();
    const expected = expectedOptions(1000, 'first');
    const exposed = settings.getPolicyOptions();
    for (const rows of Object.values(exposed)) {
        rows[0].id = '999';
        rows[0].name = 'changed outside';
        rows.push({ id: '998', name: 'injected outside' });
        rows.reverse();
    }
    const policy = settings.normalizePolicy({ mode: 'simple' }, true);
    assertPolicyChoices(policy, expected);
    for (const key of ['sellItemIds', 'canItemIds', 'cubItemIds']) {
        policy[key][0] = '999';
        policy[key].push('998');
    }
    assert.deepEqual(settings.getPolicyOptions(), expected);
    assertPolicyChoices(settings.normalizePolicy({ mode: 'simple' }, true), expected);
    assert.equal(counts.namesBuilds, 1);
});

test('version switch and rollback rebuild only the last resource pair instead of retaining version history', () => {
    const f = fixture();
    for (const [name, base, builds] of [['first', 1000, 1], ['second', 2000, 2], ['first', 1000, 3], ['second', 2000, 4]]) {
        f.activate(name);
        assert.deepEqual(f.settings.getPolicyOptions(), expectedOptions(base, name));
        assertPolicyChoices(f.settings.normalizePolicy({ mode: 'simple' }, true), expectedOptions(base, name));
        assert.equal(f.counts.namesBuilds, builds);
    }
});

test('replacing either resource object invalidates options even when the version name stays the same', () => {
    const f = fixture();
    f.settings.getPolicyOptions();
    const next = resources(3000, 'replacement');
    f.replace('first', { config: next.config, shop: f.versions.first.shop });
    const mixed = expectedOptions(3000, 'replacement');
    mixed.buyGoods = [{ id: '1030', name: '商品 1030' }, { id: '1031', name: '商品 1031' }];
    assert.deepEqual(f.settings.getPolicyOptions(), mixed);
    assertPolicyChoices(f.settings.normalizePolicy({ mode: 'simple' }, true), mixed);
    f.replace('first', { config: f.versions.first.config, shop: next.shop });
    assert.deepEqual(f.settings.getPolicyOptions(), expectedOptions(3000, 'replacement'));
    assert.equal(f.counts.namesBuilds, 3);
});

test('one option read uses a consistent resource version even if the active pointer switches between files', () => {
    const f = fixture();
    f.onRead(name => { if (name === 'RanchConfig.json') f.activate('second'); });
    assert.deepEqual(f.settings.getPolicyOptions(), expectedOptions(1000, 'first'));
    assert.deepEqual(f.settings.getPolicyOptions(), expectedOptions(2000, 'second'));
    assert.equal(f.counts.pointerReads, 2);
});

test('cache preserves safe selections, strict validation and resource-free legacy normalization', () => {
    const { settings, counts } = fixture();
    const legacy = settings.normalizePolicy({ sellItemIds: ['7'], canItemIds: ['8'], cubItemIds: ['9'] }, true);
    assert.deepEqual([legacy.sellItemIds, legacy.canItemIds, legacy.cubItemIds], [['7'], ['8'], ['9']]);
    assert.equal(counts.resourceReads, 0);
    for (const patch of [{ unknown: true }, { farmMin: 10, farmMax: 2 }, { sellItemIds: [7] }, { canStrategy: 'invented' }, { quietStart: '25:00' }, { buyRules: [{ goodsId: '1' }] }]) {
        assert.throws(() => settings.normalizePolicy({ mode: 'simple', ...patch }, true), /无效牧场策略/);
    }
    assert.equal(counts.resourceReads, 0);
    const policy = settings.normalizePolicy({ mode: 'simple', husbandryStrategy: 'task', canStrategy: 'smart_only', sellItemIds: ['9'] }, true);
    assertPolicyChoices(policy, expectedOptions(1000, 'first'));
    assert.equal(policy.husbandryStrategy, 'task');
    assert.equal(policy.canStrategy, 'smart_only');
    assert.equal(policy.sellKeepCount, 0);
    assert.equal(policy.sellMaxPerRun, 99999);
    assert.equal(policy.canReserveCount, 0);
    assert.deepEqual(policy.buyRules, []);
    assert.deepEqual(policy.exchangeRules, []);
});

test('real resource pointer changes and rollback refresh cached options with isolated public results', t => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-ranch-policy-resource-cache-'));
    const previous = process.env.FARM_DATA_DIR;
    process.env.FARM_DATA_DIR = temporary;
    t.after(() => {
        if (previous === undefined) delete process.env.FARM_DATA_DIR;
        else process.env.FARM_DATA_DIR = previous;
        fs.rmSync(temporary, { recursive: true, force: true });
    });
    const root = path.join(temporary, 'game-resources');
    function writeVersion(base, label) {
        const data = resources(base, label);
        const files = [['RanchConfig.json', data.config], ['RanchShopConfig.json', data.shop]].map(([name, value]) => ({ name, text: JSON.stringify(value) }));
        const manifest = JSON.stringify({ files: files.map(({ name, text }) => ({ path: name, size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') })) });
        const version = createHash('sha256').update(manifest).digest('hex');
        const directory = path.join(root, 'versions', version);
        fs.mkdirSync(directory, { recursive: true });
        for (const { name, text } of files) fs.writeFileSync(path.join(directory, name), text);
        fs.writeFileSync(path.join(directory, 'manifest.json'), manifest);
        return version;
    }
    const first = writeVersion(1000, 'first');
    const second = writeVersion(2000, 'second');
    const activate = (current, previous) => fs.writeFileSync(path.join(root, 'active.json'), JSON.stringify({ current, previous }));
    const settings = require('../src/services/ranch-settings');
    activate(first, 'builtin');
    const exposed = settings.getPolicyOptions();
    assert.deepEqual(exposed, expectedOptions(1000, 'first'));
    exposed.sellItems[0].id = '999';
    exposed.cubItems.length = 0;
    assertPolicyChoices(settings.normalizePolicy({ mode: 'simple' }, true), expectedOptions(1000, 'first'));
    activate(second, first);
    assertPolicyChoices(settings.normalizePolicy({ mode: 'simple' }, true), expectedOptions(2000, 'second'));
    assert.deepEqual(settings.getPolicyOptions(), expectedOptions(2000, 'second'));
    activate(first, second);
    assert.deepEqual(settings.getPolicyOptions(), expectedOptions(1000, 'first'));
    assertPolicyChoices(settings.normalizePolicy({ mode: 'simple' }, true), expectedOptions(1000, 'first'));
});
