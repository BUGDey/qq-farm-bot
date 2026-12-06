const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const path = require('node:path');
const { getDataDir, getResourcePath } = require('./runtime-paths');
const referenceSupplementIds = require('../gameConfig/ReferenceConfigSupplement.json');

const BUILTIN = 'builtin';
const VERSION_PATTERN = /^[a-f0-9]{64}$/;
const CONFIG_FILES = new Set([
    'Plant.json', 'ItemInfo.json', 'MutantEffect.json', 'RoleLevel.json',
    'RanchConfig.json', 'RanchShopConfig.json', 'BigFarmLevel.json', 'RanchLevel.json',
    'CdnVersions.json', 'RanchAnimalIcons.json', 'RanchItemIcons.json', 'ItemImages.json',
    'plant_images/manifest.json', 'ranch_visuals/manifest.json',
]);
const IMAGE_PATH = /^(seed_images_named|plant_images|ranch_visuals|ranch-icons|effect_images)\/(?:[^/]+\/)*[^/]+\.(?:png|jpe?g|webp|gif)$/i;
const builtinRoot = getResourcePath('gameConfig');
const webRoot = path.join(__dirname, '../../../web/dist/game-config');
const webPublic = path.join(__dirname, '../../../web/public/game-config');
const jsonCache = new Map();
const checkedManifests = new Map();
const operationVersion = new AsyncLocalStorage();

function resourceRoot() {
    return path.join(getDataDir(), 'game-resources');
}

function versionRoot(version) {
    if (!VERSION_PATTERN.test(version)) throw new Error('无效的资源版本');
    return path.join(resourceRoot(), 'versions', version);
}

function getActiveVersion() {
    return operationVersion.getStore() ?? readActiveVersion();
}

function withResourceVersion(action, { fresh = false } = {}) {
    // Timers outlive the operation that created them. A new tick must observe
    // the current pointer, while nested reads keep their transaction snapshot.
    return operationVersion.run(fresh ? readActiveVersion() : getActiveVersion(), action);
}

function readResourcePointer() {
    return JSON.parse(fs.readFileSync(path.join(resourceRoot(), 'active.json'), 'utf8'));
}

function versionAvailable(version) {
    if (!VERSION_PATTERN.test(version)) return false;
    const manifest = path.join(versionRoot(version), 'manifest.json');
    try {
        const { mtimeMs, size } = fs.statSync(manifest);
        const key = `${mtimeMs}:${size}`;
        const checked = checkedManifests.get(manifest);
        if (checked?.key === key) return checked.valid;
        const bytes = fs.readFileSync(manifest);
        const valid = createHash('sha256').update(bytes).digest('hex') === version;
        checkedManifests.set(manifest, { key, valid });
        return valid;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return false;
    }
}

function readActiveVersion() {
    try {
        const { current, previous } = readResourcePointer();
        for (const version of [current, previous]) {
            if (version === BUILTIN) return BUILTIN;
            if (versionAvailable(version)) {
                return version;
            }
        }
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn('[资源] 读取版本失败:', error.message);
    }
    return BUILTIN;
}

function isImagePath(name) {
    return IMAGE_PATH.test(name) && !name.split('/').some(part => part === '.' || part === '..')
        && !/[\:<>|"*?\x00-\x1f]/.test(name)
        && !name.split('/').some(part => /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function resourceFile(name, version = getActiveVersion()) {
    if (version !== BUILTIN) {
        const candidate = path.join(versionRoot(version), name);
        if (fs.existsSync(candidate)) return candidate;
    }
    return path.join(builtinRoot, name);
}

function resourceNames(name, version) {
    const paths = new Set([resourceFile(name, version), path.join(builtinRoot, name)]);
    return [...new Set([...paths].flatMap(dir => fs.existsSync(dir) ? fs.readdirSync(dir) : []))];
}

function imageFile(name, version) {
    if (!isImagePath(name)) return null;
    if (version !== BUILTIN) {
        if (!versionAvailable(version)) return null;
        const file = path.join(versionRoot(version), name);
        return fs.existsSync(file) ? file : null;
    }
    const file = resourceFile(name, version);
    if (fs.existsSync(file)) return file;
    const built = path.join(webRoot, name);
    return fs.existsSync(built) ? built : path.join(webPublic, name);
}

function imageUrl(url, version = getActiveVersion()) {
    const prefix = '/game-config/';
    if (version === BUILTIN || typeof url !== 'string' || !url.startsWith(prefix)) return url;
    const relative = url.slice(prefix.length);
    let name;
    try { name = decodeURIComponent(relative); } catch { return url; }
    if (!isImagePath(name) || !fs.existsSync(path.join(versionRoot(version), name))) return url;
    return `${prefix}v/${version}/${relative}`;
}

function readResourceJson(name, version = getActiveVersion()) {
    if (!CONFIG_FILES.has(name)) throw new Error('未知资源配置');
    const file = resourceFile(name, version);
    const cached = jsonCache.get(name);
    if (cached?.file === file) return cached.value;
    let value = ['ItemImages.json', 'CdnVersions.json'].includes(name) && !fs.existsSync(file) ? {} : JSON.parse(fs.readFileSync(file, 'utf8'));
    const builtinFile = path.join(builtinRoot, name);
    if (file !== builtinFile && (name === 'ItemImages.json' || referenceSupplementIds[name])) {
        const builtin = JSON.parse(fs.readFileSync(builtinFile, 'utf8'));
        if (name === 'ItemImages.json') {
            // CDN mappings win; local images remain available when an older bundle omits them.
            value = { ...builtin, ...value };
        } else if (Array.isArray(value) && Array.isArray(builtin)) {
            // Only the reviewed incremental IDs are supplemented. Do not revive retired rows.
            const allowed = new Set(referenceSupplementIds[name].map(Number));
            const present = new Set(value.map(row => Number(row?.id)));
            value = value.concat(builtin.filter(row => allowed.has(Number(row?.id)) && !present.has(Number(row?.id))));
        }
    }
    jsonCache.set(name, { file, value });
    return value;
}

function resourceIndex(name, build) {
    let source;
    let index;
    return () => {
        const nextSource = readResourceJson(name);
        if (nextSource !== source) {
            index = build(nextSource);
            source = nextSource;
        }
        return index;
    };
}

let builtinInventory;

function resourceInventory(files = []) {
    if (!builtinInventory) {
        builtinInventory = new Map();
        function scan(root, relative = '') {
            const directory = path.join(root, relative);
            if (!fs.existsSync(directory)) return;
            for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
                const name = relative ? `${relative}/${entry.name}` : entry.name;
                if (entry.isDirectory()) scan(root, name);
                else if (entry.isFile() && (CONFIG_FILES.has(name) || isImagePath(name))) {
                    builtinInventory.set(name, fs.statSync(path.join(root, name)).size);
                }
            }
        }
        scan(webPublic);
        scan(webRoot);
        scan(builtinRoot);
    }
    const effective = new Map(builtinInventory);
    for (const file of files) effective.set(file.path, file.size);
    let images = 0;
    let bytes = 0;
    for (const [name, size] of effective) {
        if (isImagePath(name)) images++;
        bytes += size;
    }
    return { files: effective.size, images, configs: effective.size - images, bytes };
}

module.exports = {
    BUILTIN, VERSION_PATTERN, CONFIG_FILES, resourceRoot, versionRoot, getActiveVersion, readActiveVersion, readResourcePointer,
    isImagePath, resourceFile, resourceNames, imageFile, imageUrl, resourceInventory, readResourceJson, resourceIndex, withResourceVersion,
};

function resourceObject(name) {
    return new Proxy({}, { get: (_, key) => readResourceJson(name)[key] });
}
function resourceMap(name, build) {
    const read = resourceIndex(name, build);
    return new Proxy(new Map(), { get: (_, key) => {
        const map = read();
        const value = map[key];
        return typeof value === 'function' ? value.bind(map) : value;
    } });
}
module.exports.resourceObject = resourceObject;
module.exports.resourceMap = resourceMap;

// Local cardinalities only: diagnostics must not load resources or reveal paths.
module.exports.getResourceCacheDiagnostics = () => ({
    configs: jsonCache.size,
    checkedManifests: checkedManifests.size,
    builtinInventoryEntries: builtinInventory?.size || 0,
    cachedRows: [...jsonCache].map(([name, entry]) => ({
        name, rows: Array.isArray(entry.value) ? entry.value.length : Object.keys(entry.value || {}).length,
    })),
});
