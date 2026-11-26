const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { bundleConfigUrl } = require('../services/cdn-resource-finder');
const { generateResources, readCdnSettings } = require('../../scripts/generate-game-resources');
const { downloadBounded } = require('../utils/download-bounded');
const { BUILTIN, versionRoot, resourceRoot, readActiveVersion, readResourceJson } = require('./game-resources');
const { installDirectory } = require('./install-game-resources');

const fallback = {
    assets: {
        server: 'https://cdn-resource.nqf.qq.com/release/',
        bundleVers: { mainscene: '240ad', plant: 'c75e6', mcRes: '0e338', animal: '2fcaa', extraRes: '7e721', commonRes: 'a8c97', delayRes: '89365' },
        remoteBundles: ['mainscene', 'plant', 'mcRes', 'animal', 'extraRes', 'commonRes', 'delayRes'],
    },
};
const coreBundles = ['mainscene', 'plant', 'mcRes', 'animal'];

async function resolveSource() {
    const { settings } = await readCdnSettings(process.env.FARM_RESOURCE_SETTINGS_FILE, fallback);
    if (new URL(settings.assets.server).origin !== 'https://cdn-resource.nqf.qq.com') throw new Error('官方 CDN 地址无效');
    const bundles = Object.fromEntries(fallback.assets.remoteBundles.map(name => [name, settings.assets.bundleVers[name]]));
    for (const name of coreBundles) {
        if (!/^[\w-]+$/.test(bundles[name] || '')) throw new Error(`缺少官方 CDN bundle 版本: ${name}`);
    }
    const source = createHash('sha256').update(JSON.stringify(bundles)).digest('hex');
    const current = readResourceJson('CdnVersions.json', readActiveVersion());
    return { settings, bundles, source, available: source !== current.source };
}

async function checkOfficialResources() {
    const { settings, bundles, source, available } = await resolveSource();
    await Promise.all(coreBundles.map(async bundle => {
        const data = await downloadBounded(bundleConfigUrl(settings, bundle), 16 * 1024 * 1024);
        if (!JSON.parse(data).paths) throw new Error(`无法识别官方 CDN 清单: ${bundle}`);
    }));
    return { version: source, bundles: Object.fromEntries(coreBundles.map(name => [name, bundles[name]])), available };
}

async function updateOfficialResources() {
    const { settings, bundles, source, available } = await resolveSource();
    if (!available) return readActiveVersion();
    const root = resourceRoot();
    await fs.mkdir(root, { recursive: true });
    const temporary = await fs.mkdtemp(path.join(root, 'cdn-'));
    try {
        const output = path.join(temporary, 'resources');
        await generateResources({ output, settings });
        // Preserve locally extracted stages when the runtime has only CDN icon/table tooling.
        const current = readActiveVersion();
        if (current !== BUILTIN) {
            for (const directory of ['plant_images', 'ranch_visuals']) {
                const stages = path.join(versionRoot(current), directory);
                try { await fs.cp(stages, path.join(output, directory), { recursive: true }); }
                catch (error) { if (error.code !== 'ENOENT') throw error; }
            }
        }
        await fs.writeFile(path.join(output, 'CdnVersions.json'), JSON.stringify({ source, bundles }));
        return await installDirectory(output);
    } finally {
        await fs.rm(temporary, { recursive: true, force: true });
    }
}

module.exports = { checkOfficialResources, updateOfficialResources };
