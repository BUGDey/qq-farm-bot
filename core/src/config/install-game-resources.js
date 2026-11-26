const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { resourceRoot, versionRoot, CONFIG_FILES, isImagePath, imageFile, readActiveVersion, readResourcePointer, BUILTIN } = require('./game-resources');

const MAX_FILES = 20000;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

function requireRows(rows, key, name) {
    if (!Array.isArray(rows) || rows.length === 0 || rows.some(row => !row || !Number.isSafeInteger(Number(row[key])) || Number(row[key]) <= 0)) {
        throw new Error(`配置结构无效: ${name}/${key}`);
    }
}

function validateConfig(name, value) {
    if (!value || typeof value !== 'object') throw new Error(`配置结构无效: ${name}`);
    if (['Plant.json', 'ItemInfo.json', 'MutantEffect.json'].includes(name)) requireRows(value, 'id', name);
    if (['BigFarmLevel.json', 'RanchLevel.json', 'RoleLevel.json'].includes(name)) {
        requireRows(value, 'level', name);
        if (value.some(row => !/^\d+$/.test(String(row.exp)))) throw new Error(`无效的等级经验值: ${name}`);
    }
    if (name === 'RanchConfig.json') {
        for (const [table, key] of Object.entries({ MCAnimalConfig: 'id', MCItemInfo: 'id', MCFacilityConfig: 'facility_id', MCCanConfig: 'id' })) {
            requireRows(value[table], key, table);
        }
    }
    if (name === 'RanchShopConfig.json') {
        requireRows(value.MCShop, 'id', 'MCShop');
        requireRows(value.MCGoods, 'id', 'MCGoods');
    }
    if (['RanchAnimalIcons.json', 'RanchItemIcons.json', 'ItemImages.json', 'plant_images/manifest.json', 'ranch_visuals/manifest.json'].includes(name)
        && Array.isArray(value)) throw new Error(`图片映射结构无效: ${name}`);
    if (name === 'ranch_visuals/manifest.json' && (!value.animals || !value.facilities)) {
        throw new Error(`配置结构无效: ${name}`);
    }
}

function validateImage(name, data) {
    const ext = path.extname(name).toLowerCase();
    const signatures = {
        '.png': '89504e470d0a1a0a',
        '.jpg': 'ffd8ff',
        '.jpeg': 'ffd8ff',
        '.gif': '47494638',
        '.webp': '52494646',
    };
    if (!data.subarray(0, 8).toString('hex').startsWith(signatures[ext])
        || (ext === '.webp' && data.toString('ascii', 8, 12) !== 'WEBP')) {
        throw new Error(`图片格式不匹配: ${name}`);
    }
}

async function writeActive(root, current, previous) {
    const pending = path.join(root, `active-${randomUUID()}.tmp`);
    try {
        await fs.writeFile(pending, JSON.stringify({ current, previous }), { flag: 'wx' });
        await fs.rename(pending, path.join(root, 'active.json'));
    } finally {
        await fs.rm(pending, { force: true });
    }
}

async function withUpdateLock(action) {
    const root = resourceRoot();
    await fs.mkdir(root, { recursive: true });
    const lock = path.join(root, 'install.lock');
    const handle = await fs.open(lock, 'wx');
    try {
        return await action(root);
    } finally {
        await handle.close();
        await fs.unlink(lock);
    }
}

async function installDirectory(source) {
    return withUpdateLock(async root => {
        const staging = await fs.mkdtemp(path.join(root, 'staging-'));
        const files = [];
        const imageReferences = new Set();
        const fileNames = new Set();
        let totalBytes = 0;

        async function copyDirectory(relative = '') {
            const entries = await fs.readdir(path.join(source, relative), { withFileTypes: true });
            entries.sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name));
            for (const entry of entries) {
                const name = relative ? `${relative}/${entry.name}` : entry.name;
                if (entry.isDirectory() && name.split('/').length < 12) {
                    await copyDirectory(name);
                    continue;
                }
                if (!entry.isFile() || (!CONFIG_FILES.has(name) && !isImagePath(name))) {
                    throw new Error(`不支持的资源路径: ${name}`);
                }
                const normalized = name.toLowerCase();
                if (fileNames.has(normalized)) throw new Error(`资源路径大小写冲突: ${name}`);
                fileNames.add(normalized);
                const input = path.join(source, name);
                const { size } = await fs.stat(input);
                if (size > MAX_FILE_BYTES || totalBytes + size > MAX_TOTAL_BYTES || files.length >= MAX_FILES) {
                    throw new Error('资源包超出大小或文件数量限制');
                }
                const data = await fs.readFile(input);
                if (data.length !== size) throw new Error(`资源文件在导入期间变化: ${name}`);
                if (CONFIG_FILES.has(name)) {
                    const value = JSON.parse(data.toString('utf8'));
                    validateConfig(name, value);
                    if (/Icons\.json$|Images\.json$|manifest\.json$/.test(name)) {
                        const visit = entry => {
                            if (typeof entry === 'string' && entry.startsWith('/game-config/')) {
                                const reference = decodeURIComponent(entry.slice('/game-config/'.length)).split('?')[0];
                                if (!isImagePath(reference)) throw new Error(`无效的图片映射: ${entry}`);
                                imageReferences.add(reference);
                            } else if (typeof entry === 'string' && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(entry)) {
                                throw new Error(`图片映射必须使用本地资源: ${entry}`);
                            } else if (entry && typeof entry === 'object') Object.values(entry).forEach(visit);
                        };
                        visit(value);
                    }
                } else validateImage(name, data);
                const output = path.join(staging, name);
                await fs.mkdir(path.dirname(output), { recursive: true });
                await fs.writeFile(output, data, { flag: 'wx' });
                totalBytes += size;
                files.push({ path: name, size, sha256: createHash('sha256').update(data).digest('hex') });
            }
        }

        try {
            await copyDirectory();
            if (files.length === 0) throw new Error('资源目录为空');
            const includedImages = new Set(files.filter(file => isImagePath(file.path)).map(file => file.path));
            for (const reference of imageReferences) {
                if (includedImages.has(reference)) continue;
                const builtin = imageFile(reference, BUILTIN);
                if (!builtin) throw new Error(`映射图片不存在: ${reference}`);
                await fs.access(builtin).catch(() => { throw new Error(`映射图片不存在: ${reference}`); });
            }
            const manifest = JSON.stringify({ schemaVersion: 1, files });
            const version = createHash('sha256').update(manifest).digest('hex');
            const previous = readActiveVersion();
            if (version === previous) return version;
            await fs.writeFile(path.join(staging, 'manifest.json'), manifest);
            await fs.mkdir(path.join(root, 'versions'), { recursive: true });
            const target = versionRoot(version);
            try {
                await fs.rename(staging, target);
            } catch (error) {
                if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
                if (await fs.readFile(path.join(target, 'manifest.json'), 'utf8') !== manifest) throw error;
            }
            await writeActive(root, version, previous);
            return version;
        } finally {
            await fs.rm(staging, { recursive: true, force: true });
        }
    });
}

async function rollbackResources() {
    return withUpdateLock(async root => {
        const { previous } = JSON.parse(await fs.readFile(path.join(root, 'active.json'), 'utf8'));
        if (previous !== BUILTIN) await fs.access(path.join(versionRoot(previous), 'manifest.json'));
        const current = readActiveVersion();
        await writeActive(root, previous, current);
        return previous;
    });
}

module.exports = { installDirectory, rollbackResources };
