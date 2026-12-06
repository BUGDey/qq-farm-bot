'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

// Keep resource-pointer and generated bundle writes entirely outside account data.
test('older CDN tables retain their rows and supplement only the reviewed new IDs and local images', async t => {
    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'farm-reference-supplement-'));
    const previousDataDir = process.env.FARM_DATA_DIR;
    process.env.FARM_DATA_DIR = path.join(temporary, 'data');
    t.after(async () => {
        if (previousDataDir === undefined) delete process.env.FARM_DATA_DIR;
        else process.env.FARM_DATA_DIR = previousDataDir;
        await fs.rm(temporary, { recursive: true, force: true });
    });
    const supplements = require('../src/gameConfig/ReferenceConfigSupplement.json');
    const builtinPlants = require('../src/gameConfig/Plant.json');
    const builtinItems = require('../src/gameConfig/ItemInfo.json');
    const builtinImages = require('../src/gameConfig/ItemImages.json');
    const resources = require('../src/config/game-resources');
    const { installDirectory, rollbackResources } = require('../src/config/install-game-resources');
    const game = require('../src/config/gameConfig');
    const plantIds = supplements['Plant.json'];
    const itemIds = supplements['ItemInfo.json'];
    const activePlant = { ...builtinPlants.find(row => row.id === plantIds[0]), name: 'CDN authoritative plant' };
    const activeItem = { ...builtinItems.find(row => row.id === itemIds[0]), name: 'CDN authoritative item' };
    const omittedPlant = builtinPlants.find(row => !plantIds.includes(row.id));
    const omittedItem = builtinItems.find(row => !itemIds.includes(row.id));
    const fixture = path.join(temporary, 'bundle');
    await fs.mkdir(path.join(fixture, 'seed_images_named'), { recursive: true });
    const imageName = decodeURIComponent(builtinImages[itemIds[0]].slice('/game-config/'.length));
    const image = await fs.readFile(path.join(__dirname, '../src/gameConfig', imageName));
    await fs.writeFile(path.join(fixture, 'seed_images_named/fixture.png'), image);
    await fs.mkdir(path.join(fixture, 'plant_images/fixture'), { recursive: true });
    await fs.writeFile(path.join(fixture, 'plant_images/fixture/6.png'), image);
    await fs.writeFile(path.join(fixture, 'plant_images/manifest.json'), JSON.stringify({
        Crop_441: { 6: 'plant_images/fixture/6.png' },
    }));
    await fs.writeFile(path.join(fixture, 'Plant.json'), JSON.stringify([activePlant]));
    await fs.writeFile(path.join(fixture, 'ItemInfo.json'), JSON.stringify([activeItem]));
    await fs.writeFile(path.join(fixture, 'ItemImages.json'), JSON.stringify({
        [activeItem.id]: '/game-config/seed_images_named/fixture.png',
    }));
    const version = await installDirectory(fixture);
    assert.equal(resources.getActiveVersion(), version);
    const plants = resources.readResourceJson('Plant.json');
    const items = resources.readResourceJson('ItemInfo.json');
    assert.equal(plants.length, plantIds.length);
    assert.equal(items.length, itemIds.length);
    assert.equal(plants.find(row => row.id === activePlant.id).name, activePlant.name);
    assert.equal(items.find(row => row.id === activeItem.id).name, activeItem.name);
    assert.equal(plants.some(row => row.id === omittedPlant.id), false, 'unreviewed retired rows stay absent');
    assert.equal(items.some(row => row.id === omittedItem.id), false, 'only incremental IDs may fill gaps');
    assert.equal(game.getPlantById(plantIds[1]).name, builtinPlants.find(row => row.id === plantIds[1]).name);
    assert.equal(game.getItemById(activeItem.id).name, activeItem.name);
    assert.equal(game.getItemById(itemIds[1]).name, builtinItems.find(row => row.id === itemIds[1]).name);
    assert.equal(game.getItemImageById(activeItem.id), `/game-config/v/${version}/seed_images_named/fixture.png`);
    assert.equal(game.getItemImageById(itemIds[1]), builtinImages[itemIds[1]]);
    assert.ok(resources.imageFile(decodeURIComponent(builtinImages[itemIds[1]].slice('/game-config/'.length)), resources.BUILTIN));
    assert.equal(resources.readResourceJson('Plant.json'), plants, 'same resource version retains a stable cached object');
    const activePhase = `/game-config/v/${version}/plant_images/fixture/6.png`;
    const fallbackPhase = '/game-config/plant_images/Crop_441/5.png';
    const fallbackAsset = '/game-config/plant_images/Crop_533/6.png';
    for (let i = 0; i < 2; i++) {
        assert.equal(game.getPlantImageByPhase(1020441, 6), activePhase, 'CDN phase overrides builtin');
        assert.equal(game.getPlantImageByPhase(1020441, 5), fallbackPhase, 'missing phase falls back to builtin');
        assert.equal(game.getPlantImageByPhase(1020533, 6), fallbackAsset, 'missing asset falls back to builtin');
    }
    assert.ok(resources.imageFile('plant_images/Crop_441/5.png', resources.BUILTIN));
    assert.ok(resources.imageFile('plant_images/Crop_533/6.png', resources.BUILTIN));
    const provider = path.join(temporary, 'provider');
    const providerManifest = path.join(provider, 'assets/plant_images/manifest.json');
    await fs.mkdir(path.dirname(providerManifest), { recursive: true });
    await fs.writeFile(providerManifest, JSON.stringify({ Crop_441: { 6: 'unused-provider.png' } }));
    game.registerExternalGameConfigProvider(provider, '/provider');
    try {
        assert.equal(game.getPlantImageByPhase(1020441, 6), activePhase, 'provider cannot override active CDN');
        const changed = new Date(Date.now() + 2000);
        await fs.utimes(providerManifest, changed, changed);
        assert.equal(game.getPlantImageByPhase(1020441, 6), activePhase, 'provider reload retains active CDN phases');
        assert.equal(game.getPlantImageByPhase(1020441, 5), fallbackPhase, 'provider reload retains builtin fallback phases');
        assert.equal(game.getPlantImageByPhase(1020533, 6), fallbackAsset, 'provider reload retains other builtin assets');
    } finally {
        game.unregisterExternalGameConfigProvider(provider);
    }
    await rollbackResources();
    assert.equal(resources.getActiveVersion(), resources.BUILTIN);
    assert.equal(game.getItemById(activeItem.id).name, builtinItems.find(row => row.id === activeItem.id).name);
    assert.equal(game.getPlantImageByPhase(1020441, 6), '/game-config/plant_images/Crop_441/6.png');
});
