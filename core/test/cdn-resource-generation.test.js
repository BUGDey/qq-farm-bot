const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { generateResources, mergeRows, tableRows } = require('../scripts/generate-game-resources');

const png = Buffer.from('89504e470d0a1a0a', 'hex');
const settings = { assets: { server: 'https://cdn-resource.nqf.qq.com/release/',
    remoteBundles: ['mainscene', 'plant', 'mcRes', 'animal'],
    bundleVers: { mainscene: '240ad', plant: 'c75e6', mcRes: '0e338', animal: '2fcaa' } } };

test('CDN generation resolves official tables and local icons without network access', async t => {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'cdn-generation-'));
    t.after(() => fs.rm(temporary, { recursive: true, force: true }));
    const tables = {
        Plant: [{ id: 1999998, seed_id: 39998, fruit: { id: 49998 }, name: 'CDN fixture' }],
        ItemInfo: [{ id: 39998, name: 'fixture seed', type: 5, icon: 'fixture/icon' }],
        MCAnimalConfig: [{ id: 69998, cub_item_id: 89998, enable_flag: true }],
    };
    const names = Object.keys(tables);
    const config = { types: ['cc.JsonAsset', 'cc.ImageAsset'], uuids: [], paths: {}, versions: { import: [], native: [] } };
    names.forEach((name, index) => {
        config.uuids[index] = `${String(index + 1).repeat(8)}-aaaa-aaaa-aaaa-aaaaaaaaaaaa`;
        config.paths[index] = [`config/${name}`, 0];
        config.versions.import.push(index, 'table');
    });
    config.uuids[3] = '44444444-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    config.paths[3] = ['fixture/icon', 1];
    config.versions.native.push(3, 'image');
    const originalFetch = global.fetch;
    const urls = [];
    global.fetch = async url => {
        urls.push(String(url));
        assert.match(String(url), /^https:\/\/cdn-resource\.nqf\.qq\.com\//);
        if (String(url).includes('/config.')) return new Response(JSON.stringify(config));
        if (String(url).endsWith('.png')) return new Response(png);
        const index = names.findIndex((_, i) => String(url).includes(config.uuids[i]));
        assert.ok(index >= 0, `unexpected fixture URL ${url}`);
        return new Response(JSON.stringify([0, 0, 0, 0, 0, [[0, 0, tables[names[index]]]]]));
    };
    t.after(() => { global.fetch = originalFetch; });
    const output = path.join(temporary, 'resources');
    const report = await generateResources({ output, settings });
    assert.ok(report.tables.some(row => row.name === 'Plant'));
    assert.ok(urls.some(url => url.includes('config.240ad.json')));
    const images = JSON.parse(await fs.readFile(path.join(output, 'ItemImages.json'), 'utf8'));
    assert.equal(images[39998], '/game-config/seed_images_named/39998_cdn.png');
    assert.deepEqual(await fs.readFile(path.join(output, 'seed_images_named/39998_cdn.png')), png);
    const plants = JSON.parse(await fs.readFile(path.join(output, 'Plant.json'), 'utf8'));
    assert.equal(plants.find(row => row.id === 1999998).name, 'CDN fixture');
    await assert.rejects(generateResources({ output, settings }), /输出目录已存在/);

    const environment = { data: process.env.FARM_DATA_DIR, settings: process.env.FARM_RESOURCE_SETTINGS_FILE };
    process.env.FARM_DATA_DIR = path.join(temporary, 'data');
    process.env.FARM_RESOURCE_SETTINGS_FILE = path.join(temporary, 'settings.json');
    await fs.writeFile(process.env.FARM_RESOURCE_SETTINGS_FILE, JSON.stringify(settings));
    t.after(() => {
        for (const [key, value] of [['FARM_DATA_DIR', environment.data], ['FARM_RESOURCE_SETTINGS_FILE', environment.settings]]) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    const { checkOfficialResources, updateOfficialResources } = require('../src/config/official-cdn-resources');
    const { readActiveVersion, readResourceJson } = require('../src/config/game-resources');
    assert.equal((await checkOfficialResources()).available, true);
    const installed = await updateOfficialResources();
    assert.equal(readActiveVersion(), installed);
    assert.equal(readResourceJson('ItemImages.json')[39998], images[39998]);
    assert.equal((await checkOfficialResources()).available, false);
    const requestsBeforeNoop = urls.length;
    assert.equal(await updateOfficialResources(), installed);
    assert.equal(urls.length, requestsBeforeNoop);
});

test('table merge keeps local supplements and rejects duplicate remote keys', () => {
    assert.deepEqual(mergeRows([{ id: 1, size: 2, extra: true }], [{ id: 1, name: 'updated' }], 'id'),
        [{ id: 1, size: 2, extra: true, name: 'updated' }]);
    assert.throws(() => mergeRows([], [{ id: 1 }, { id: 1 }], 'id'), /重复主键/);
    const key = Buffer.from('NQF_SHANGXIANDAMAI_#2026_SECURE');
    const bytes = Buffer.from(JSON.stringify([{ id: 1234, name: 'encrypted fixture' }]));
    for (let index = 0; index < bytes.length; index++) bytes[index] ^= key[index % key.length];
    assert.equal(tableRows([bytes.toString('base64')], 'id')[0].id, 1234);
});
