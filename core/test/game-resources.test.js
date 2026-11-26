const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

test('目录安装同时切换配置和图片，Worker 感知更新，失败时保留旧版本', async t => {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'farm-resources-'));
    const originalDataDir = process.env.FARM_DATA_DIR;
    process.env.FARM_DATA_DIR = path.join(temporary, 'data');
    t.after(async () => {
        if (originalDataDir === undefined) delete process.env.FARM_DATA_DIR;
        else process.env.FARM_DATA_DIR = originalDataDir;
        await fs.rm(temporary, { recursive: true, force: true });
    });
    const { installDirectory, rollbackResources } = require('../src/config/install-game-resources');
    const { getActiveVersion, imageFile, withResourceVersion } = require('../src/config/game-resources');
    const { getPlantById, getItemImageById } = require('../src/config/gameConfig');
    const { getAnimalVisual } = require('../src/services/ranch-visuals');
    const source = path.join(temporary, 'source');
    const icons = path.join(source, 'seed_images_named');
    const visuals = path.join(source, 'ranch_visuals');
    await fs.mkdir(icons, { recursive: true });
    await fs.mkdir(visuals);
    const plant = { id: 1999999, seed_id: 39999, fruit_id: 49999, name: '热更新植物' };
    const image = await fs.readFile(path.join(__dirname, '../src/gameConfig/ranch_visuals/animals/60001/1.png'));
    await fs.writeFile(path.join(source, 'Plant.json'), JSON.stringify([plant]));
    await fs.writeFile(path.join(icons, '39999_测试.png'), image);
    await fs.writeFile(path.join(icons, '39999_legacy.png'), image);
    await fs.writeFile(path.join(source, 'ItemImages.json'), JSON.stringify({
        39999: '/game-config/seed_images_named/39999_%E6%B5%8B%E8%AF%95.png',
    }));
    await fs.writeFile(path.join(visuals, 'test.png'), image);
    await fs.writeFile(path.join(visuals, 'manifest.json'), JSON.stringify({
        animals: { 60001: { poses: { 1: '/game-config/ranch_visuals/test.png' } } },
        facilities: {},
    }));

    const worker = new Worker(`
        const { parentPort } = require('node:worker_threads');
        const { getPlantById } = require(${JSON.stringify(require.resolve('../src/config/gameConfig'))});
        parentPort.on('message', id => parentPort.postMessage(getPlantById(id)?.name ?? null));
    `, { eval: true });
    t.after(() => worker.terminate());
    function readWorkerPlant() {
        return new Promise(resolve => {
            worker.once('message', resolve);
            worker.postMessage(plant.id);
        });
    }

    assert.equal(await readWorkerPlant(), null);
    const version = await withResourceVersion(async () => {
        const installed = await installDirectory(source);
        assert.equal(getActiveVersion(), 'builtin');
        assert.equal(getPlantById(plant.id), undefined);
        return installed;
    });
    assert.equal(getActiveVersion(), version);
    assert.equal(getPlantById(plant.id).name, plant.name);
    assert.equal(await readWorkerPlant(), plant.name);
    assert.equal(getItemImageById(plant.seed_id), `/game-config/v/${version}/seed_images_named/39999_${encodeURIComponent('测试')}.png`);
    assert.equal(getAnimalVisual(60001, 1).image, `/game-config/v/${version}/ranch_visuals/test.png`);
    const installedImage = imageFile('ranch_visuals/test.png', version);
    assert.deepEqual(await fs.readFile(installedImage), image);
    assert.equal(imageFile('ranch_visuals/../test.png', version), null);

    await fs.writeFile(path.join(visuals, 'test.png'), 'invalid');
    await assert.rejects(installDirectory(source), /图片格式不匹配/);
    assert.equal(getActiveVersion(), version);
    assert.equal(await rollbackResources(), 'builtin');
    assert.equal(getPlantById(plant.id), undefined);
    assert.equal(await readWorkerPlant(), null);
    assert.deepEqual(await fs.readFile(installedImage), image);
});

test('配置映射引用缺失时拒绝安装', async t => {
    const { installDirectory } = require('../src/config/install-game-resources');
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'farm-invalid-map-'));
    const originalDataDir = process.env.FARM_DATA_DIR;
    process.env.FARM_DATA_DIR = path.join(temporary, 'data');
    t.after(async () => {
        if (originalDataDir === undefined) delete process.env.FARM_DATA_DIR;
        else process.env.FARM_DATA_DIR = originalDataDir;
        await fs.rm(temporary, { recursive: true, force: true });
    });
    const source = path.join(temporary, 'source');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'ItemImages.json'), JSON.stringify({ 1: '/game-config/seed_images_named/nonexistent.png' }));
    await assert.rejects(installDirectory(source), /映射图片不存在/);
});

test('后台接口定时检查 CDN，管理员可手动安装和回滚', async t => {
    const express = require('express');
    const { once } = require('node:events');
    const { registerAdminGameResourceRoutes } = require('../src/controllers/admin-game-resource-routes');
    const { installDirectory } = require('../src/config/install-game-resources');
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'farm-admin-resources-'));
    const environment = { ...process.env };
    t.after(async () => {
        for (const key of ['FARM_DATA_DIR', 'FARM_RESOURCE_AUTO_UPDATE']) {
            if (environment[key] === undefined) delete process.env[key];
            else process.env[key] = environment[key];
        }
        await fs.rm(temporary, { recursive: true, force: true });
    });
    const app = express();
    app.use(express.json({ limit: '256kb' }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const root = `http://127.0.0.1:${server.address().port}`;
    process.env.FARM_DATA_DIR = path.join(temporary, 'data');
    process.env.FARM_RESOURCE_AUTO_UPDATE = '1';
    const source = path.join(temporary, 'source');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'ItemInfo.json'), JSON.stringify([{ id: 88888, name: '后台资源' }]));
    const version = 'fixture';
    const bundles = { mainscene: 'example' };
    const stopPolling = registerAdminGameResourceRoutes({
        app,
        requireAdminRole: (req, res, next) => req.get('x-test-admin') ? next() : res.sendStatus(403),
        logger: { warn() {} },
        checkSource: async () => ({ version, bundles, available: true }),
        updateSource: () => installDirectory(source),
    });
    t.after(stopPolling);
    const resourceApi = `${root}/api/game-resources`;
    const headers = { 'x-test-admin': 'true' };
    assert.equal((await fetch(`${resourceApi}/status`)).status, 403);
    const getStatus = () => fetch(`${resourceApi}/status`, { headers }).then(res => res.json()).then(result => result.data);
    const setAutoCheck = enabled => fetch(`${resourceApi}/auto-check`, {
        method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ enabled }),
    }).then(res => res.json()).then(result => result.data);
    const builtin = await getStatus();
    assert.ok(builtin.inventory.images > 0);
    assert.equal(builtin.inventory.files, builtin.inventory.images + builtin.inventory.configs);
    assert.equal((await setAutoCheck(false)).nextCheckAt, null);
    const enabled = await setAutoCheck(true);
    assert.ok(enabled.nextCheckAt);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(process.env.FARM_DATA_DIR, 'game-resources/settings.json'), 'utf8')), { autoCheck: true });
    const { setTimeout: wait } = require('node:timers/promises');
    let checked;
    for (let i = 0; i < 30 && !checked?.preview; i++) {
        await wait(70);
        checked = await getStatus();
    }
    assert.equal(checked.preview?.version, version);
    assert.equal(checked.resourceVersion, 'builtin');
    assert.equal((await setAutoCheck(false)).autoCheckEnabled, false);
    const preview = await fetch(`${resourceApi}/check`, { method: 'POST', headers }).then(res => res.json());
    assert.deepEqual(preview.data, { version, bundles, available: true });
    const result = await fetch(`${resourceApi}/update`, { method: 'POST', headers }).then(res => res.json());
    assert.match(result.data, /^[a-f0-9]{64}$/);
    const status = await getStatus();
    assert.equal(status.resourceVersion, result.data);
    assert.equal(status.preview.available, false);
    assert.equal(status.canRollback, true);
    const rollback = await fetch(`${resourceApi}/rollback`, { method: 'POST', headers }).then(res => res.json());
    assert.equal(rollback.data, 'builtin');
});

test('图集索引解析官方对象格式的旋转帧', async t => {
    const { once } = require('node:events');
    const { createServer } = require('node:http');
    const { createAtlasFinder } = require('../scripts/lib/cdn-atlas-icons.cjs');
    const texture = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const pack = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const calls = [];
    const fixture = [0, [`${texture}@native`], 0, 0, 0, [[[{
        name: 'fixture', rect: { x: 2, y: 3, width: 4, height: 5 }, rotated: true,
    }]]]];
    const server = createServer((req, res) => {
        if (req.url.endsWith('.json')) res.end(JSON.stringify(fixture));
        else res.end('atlas');
    }).listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const settings = { assets: { server: `http://127.0.0.1:${server.address().port}` } };
    const configs = new Map([['mainscene', {
        uuids: [texture, pack], packs: { [pack]: [0] }, versions: { import: [1, 'imp'], native: [0, 'nat'] },
    }]]);
    const canvas = {
        async loadImage(data) {
            assert.equal(data.toString(), 'atlas');
            return { width: 10, height: 10 };
        },
        createCanvas(width, height) {
            assert.deepEqual([width, height], [4, 5]);
            return {
                toBuffer: () => Buffer.from('cropped'),
                getContext: () => ({
                    translate: (...args) => calls.push(args),
                    rotate: (...args) => calls.push(args),
                    drawImage: (image, ...args) => calls.push(args),
                }),
            };
        },
    };
    const result = await createAtlasFinder(settings, configs, canvas)(['gui/fixture/spriteFrame'], 'mainscene');
    assert.equal(result.data.toString(), 'cropped');
    assert.deepEqual(calls, [[4, 0], [Math.PI / 2], [2, 3, 5, 4, 0, 0, 5, 4]]);
});
