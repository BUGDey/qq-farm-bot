const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { findLatestSource } = require('../src/services/activity-update-scanner');
const { downloadBounded } = require('../src/utils/download-bounded');
const finder = require('../src/services/cdn-resource-finder');
const { createAtlasFinder } = require('./lib/cdn-atlas-icons.cjs');

const base = path.resolve(__dirname, '../src/gameConfig');
const farm = [
    ['RoleLevel', 'RoleLevel.json', 'level'],
    ['Plant', 'Plant.json', 'id'],
    ['ItemInfo', 'ItemInfo.json', 'id'],
    ['MutantEffect', 'MutantEffect.json', 'id'],
    ['BigFarmLevel', 'RanchLevel.json', 'level'],
];
const ranch = {
    MCAnimalConfig: 'id', MCItemInfo: 'id', MCFacilityConfig: 'facility_id',
    MCCanConfig: 'id', MCItemTab: 'id', MCRanchOperation: 'id', MCOrder: 'order_id',
    MCShop: 'id', MCGoods: 'id',
};
const normalize = value => value.replace(/[^a-z0-9]/gi, '').toLowerCase();
const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));

async function mapDownloads(rows, action) {
    let cursor = 0;
    async function worker() {
        while (cursor < rows.length) await action(rows[cursor++]);
    }
    await Promise.all(Array.from({ length: Math.min(8, rows.length) }, worker));
}

function tableRows(data, key) {
    if (!Array.isArray(data)) return null;
    if (data.length && data.every(row => row && Number.isSafeInteger(Number(row[key])) && Number(row[key]) > 0)) return data;
    for (const entry of data) {
        if (Array.isArray(entry)) {
            const rows = tableRows(entry, key);
            if (rows) return rows;
        } else if (typeof entry === 'string' && /^[A-Za-z0-9+/=]{40,}$/.test(entry)) {
            const bytes = Buffer.from(entry, 'base64');
            const configKey = Buffer.from(process.env.FARM_CDN_CONFIG_KEY || 'NQF_SHANGXIANDAMAI_#2026_SECURE');
            for (let i = 0; i < bytes.length; i++) bytes[i] ^= configKey[i % configKey.length];
            try {
                const rows = tableRows(JSON.parse(bytes.toString('utf8')), key);
                if (rows) return rows;
            } catch { /* Cocos includes unrelated serialized strings. */ }
        }
    }
    return null;
}

function mergeRows(existing, remote, key) {
    if (!remote) return existing;
    const rows = new Map(existing.map(row => [String(row[key]), row]));
    const keys = new Set();
    for (const row of remote) {
        const id = String(row[key]);
        if (keys.has(id)) throw new Error(`官方表包含重复主键 ${key}=${id}`);
        keys.add(id);
        const merged = { ...rows.get(id), ...row };
        if (key === 'id' && Number(rows.get(id)?.size) === 2 && row.size == null) merged.size = 2;
        rows.set(id, merged);
    }
    return [...rows.values()];
}

async function readCdnSettings(settingsFile, fallback) {
    const defaultRoot = process.platform === 'win32'
        ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'QQEX', 'miniapp', 'temps', 'miniapp_src')
        : path.join(os.homedir(), 'Library/Containers/com.tencent.qqexminiprogram/Data/Library/Application Support/QQEX/miniapp/temps/miniapp_src');
    if (!settingsFile) {
        const latest = findLatestSource(defaultRoot).latest;
        if (latest) settingsFile = finder.findSettingsFile(latest.directory);
        else if (fallback) return { settings: fallback };
        else throw new Error('未找到完整 QQ 农场源码，请传入 settings 文件');
    }
    return { settings: await readJson(settingsFile), settingsFile };
}

async function generateResources({ output, settingsFile, settings: suppliedSettings, plantPhases, ranchVisuals }) {
    const source = suppliedSettings ? { settings: suppliedSettings, settingsFile } : await readCdnSettings(settingsFile);
    const { settings } = source;
    settingsFile = source.settingsFile;
    const cdn = new URL(settings.assets.server);
    if (cdn.origin !== 'https://cdn-resource.nqf.qq.com') throw new Error('settings 的官方 CDN 地址无效');
    const configs = new Map();
    const bundleNames = new Set([...finder.remoteBundleNames(settings), 'mainscene', 'plant', 'mcRes', 'animal']);
    for (const bundle of bundleNames) {
        if (!/^[\w-]+$/.test(bundle) || !/^[\w-]+$/.test(settings.assets.bundleVers[bundle] || '')) continue;
        const url = finder.bundleConfigUrl(settings, bundle);
        configs.set(bundle, JSON.parse(await downloadBounded(url, 16 * 1024 * 1024)));
    }
    const report = { bundleVersions: settings.assets.bundleVers, tables: [], images: [], missing: [] };
    const imageIndex = new Map();
    for (const [bundle, config] of configs) {
        const imageAssets = Object.entries(config.paths || {}).filter(([, entry]) => config.types?.[entry[1]] === 'cc.ImageAsset');
        for (const [index, entry] of imageAssets) {
            const url = finder.assetUrl(settings, bundle, config, Number(index));
            if (url && !imageIndex.has(entry[0])) imageIndex.set(entry[0], url);
        }
    }

    const findAtlas = createAtlasFinder(settings, configs);

    async function readTable(name, key, bundles) {
        for (const bundle of bundles) {
            const config = configs.get(bundle);
            if (!config) continue;
            const entries = Object.entries(config.paths || {}).filter(([, entry]) => {
                const resource = String(entry?.[0] || '');
                return /^(?:config|mcconfig)\//.test(resource) && normalize(path.posix.basename(resource)) === normalize(name);
            });
            for (const [index] of entries) {
                const url = finder.assetUrl(settings, bundle, config, Number(index), 'import');
                if (!url) continue;
                let payload;
                try {
                    payload = JSON.parse(await downloadBounded(url, 32 * 1024 * 1024));
                } catch (error) {
                    report.missing.push(`${name} (${bundle}): ${error.message}`);
                    continue;
                }
                const rows = tableRows(payload, key);
                if (!rows) continue;
                report.tables.push({ name, bundle, url, rows: rows.length });
                return rows;
            }
        }
        report.missing.push(name);
        return null;
    }

    const outputParent = path.dirname(output);
    await fs.mkdir(outputParent, { recursive: true });
    const staging = await fs.mkdtemp(path.join(outputParent, '.game-resources-'));
    const save = async (name, data) => {
        const file = path.join(staging, name);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, data);
    };
    const saveJson = (name, data) => save(name, JSON.stringify(data, null, 2) + '\n');

    async function saveImage(name, candidates, preferredBundle) {
        const normalized = candidates.map(candidate => candidate.replace(/^db:\/\/assets\//, '').replace(/\/(?:spriteFrame|texture)$/, ''));
        const direct = normalized.map(candidate => imageIndex.get(candidate)).find(Boolean);
        let image;
        let problem;
        if (direct) {
            try {
                const data = await downloadBounded(direct, 32 * 1024 * 1024);
                if (data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') image = { data, url: direct };
            } catch (error) {
                problem = error.message;
            }
        }
        if (!image) {
            try {
                image = await findAtlas(normalized, preferredBundle);
            } catch (error) {
                problem = error.message;
            }
        }
        if (!image) {
            report.missing.push(problem ? `${name}: ${problem}` : name);
            return false;
        }
        const { data, ...source } = image;
        await save(name, data);
        report.images.push({ path: name, ...source, sha256: createHash('sha256').update(data).digest('hex') });
        return true;
    }

    try {
        const items = {};
        for (const [name, file, key] of farm) {
            const remote = await readTable(name, key, ['mainscene', 'mcRes']);
            if (['Plant', 'ItemInfo'].includes(name) && !remote) throw new Error(`缺少核心配置表 ${name}`);
            const rows = mergeRows(await readJson(path.join(base, file)), remote, key);
            if (name === 'MutantEffect') {
                for (const row of rows) {
                    if (typeof row.icon !== 'string' || !row.icon) continue;
                    const original = row.icon;
                    const short = path.posix.basename(original.replace(/\/spriteFrame$/, ''));
                    if (!/^[\w-]+$/.test(short)) continue;
                    row.icon = short;
                    await saveImage(`seed_images_named/mutant/${short}.png`, [original, `gui/texture/mutant/icon/${short}`], 'mainscene');
                }
            }
            if (name === 'ItemInfo') {
                await mapDownloads(remote, async row => {
                    const candidates = finder.assetCandidates(row);
                    if (!candidates.length) return;
                    const file = `seed_images_named/${row.id}_cdn.png`;
                    if (await saveImage(file, candidates, 'mainscene')) items[row.id] = `/game-config/${file}`;
                });
            }
            await saveJson(file, rows);
        }
        const configsByFile = new Map();
        for (const [name, key] of Object.entries(ranch)) {
            const file = ['MCShop', 'MCGoods'].includes(name) ? 'RanchShopConfig.json' : 'RanchConfig.json';
            if (!configsByFile.has(file)) configsByFile.set(file, await readJson(path.join(base, file)));
            const value = configsByFile.get(file);
            const remote = await readTable(name, key, ['mcRes', 'mainscene']);
            if (name === 'MCAnimalConfig' && !remote) throw new Error('缺少核心配置表 MCAnimalConfig');
            value[name] = mergeRows(value[name] || [], remote, key);
        }
        for (const [file, value] of configsByFile) await saveJson(file, value);

        const animals = await readJson(path.join(base, 'RanchAnimalIcons.json'));
        const ranchItems = await readJson(path.join(base, 'RanchItemIcons.json'));
        for (const animal of configsByFile.get('RanchConfig.json').MCAnimalConfig) {
            for (const stage of [1, 4]) {
                const asset = `${animal.cub_item_id}_${stage}`;
                const file = `ranch-icons/animals/${asset}.png`;
                if (await saveImage(file, [`texture/${asset}`], 'animal')) {
                    const url = `/game-config/${file}`;
                    (animals[animal.id] ||= {})[stage] = url;
                    if (stage === 1) ranchItems[animal.cub_item_id] = url;
                }
            }
        }
        await mapDownloads(configsByFile.get('RanchConfig.json').MCItemInfo, async row => {
            const candidates = finder.assetCandidates(row);
            if (!candidates.length) return;
            const file = `ranch-icons/items/${row.id}.png`;
            if (await saveImage(file, candidates, 'mcRes')) ranchItems[row.id] = `/game-config/${file}`;
        });
        await saveJson('ItemImages.json', items);
        await saveJson('RanchAnimalIcons.json', animals);
        await saveJson('RanchItemIcons.json', ranchItems);
        if (plantPhases) {
            const evidence = path.join(staging, 'plant-phase-report.json');
            execFileSync(process.execPath, [path.join(__dirname, 'extract-plant-phase-images.js'), '--all', '--download-missing',
                '--plant-config', path.join(staging, 'Plant.json'), '--plant-bundle-version', settings.assets.bundleVers.plant,
                '--mainscene-bundle-version', settings.assets.bundleVers.mainscene, '--report', evidence,
                '--output', path.join(staging, 'plant_images')], { stdio: 'inherit' });
            report.plantPhases = await readJson(evidence);
            await fs.unlink(evidence);
        }
        if (ranchVisuals) {
            execFileSync(process.execPath, [path.join(__dirname, 'extract-ranch-visuals.cjs')], {
                stdio: 'inherit',
                env: { ...process.env, RANCH_VISUAL_OUTPUT: path.join(staging, 'ranch_visuals'),
                    RANCH_CONFIG_FILE: path.join(staging, 'RanchConfig.json'), RANCH_SETTINGS_FILE: settingsFile },
            });
            const evidence = path.join(staging, 'ranch_visuals', 'sources.json');
            report.ranchVisuals = await readJson(evidence);
            await fs.unlink(evidence);
        }
        // An absent destination prevents accidental replacement of an earlier build.
        try {
            await fs.access(output);
            throw new Error(`输出目录已存在: ${output}`);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
        await fs.rename(staging, output);
        report.images.sort((a, b) => a.path.localeCompare(b.path));
        report.missing.sort();
        await fs.writeFile(`${output}.report.json`, JSON.stringify(report, null, 2) + '\n');
        return report;
    } finally {
        await fs.rm(staging, { recursive: true, force: true });
    }
}

if (require.main === module) {
    const [output, settingsFile, ...flags] = process.argv.slice(2);
    if (!output) {
        console.error('用法: node core/scripts/generate-game-resources.js <输出目录> [settings 文件] [--plant-phases] [--ranch-visuals]');
        process.exitCode = 1;
    } else {
        generateResources({ output: path.resolve(output), settingsFile: settingsFile && !settingsFile.startsWith('--') ? path.resolve(settingsFile) : undefined,
            plantPhases: [settingsFile, ...flags].includes('--plant-phases'), ranchVisuals: [settingsFile, ...flags].includes('--ranch-visuals') })
            .then(report => console.log(`配置表 ${report.tables.length}，映射图片 ${report.images.length}，待补 ${report.missing.length}`))
            .catch(error => { console.error(error.message); process.exitCode = 1; });
    }
}

module.exports = { generateResources, readCdnSettings, mergeRows, tableRows };
