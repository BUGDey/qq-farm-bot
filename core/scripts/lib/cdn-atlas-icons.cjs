const path = require('node:path');
const { createRequire } = require('node:module');
const { assetUrl } = require('../../src/services/cdn-resource-finder');
const { downloadBounded } = require('../../src/utils/download-bounded');

function loadCanvas() {
    const modules = process.env.RANCH_RENDER_NODE_MODULES;
    const resolve = modules ? createRequire(path.join(path.resolve(modules), '..', 'package.json')) : require;
    try {
        return resolve('@napi-rs/canvas');
    } catch (error) {
        if (error.code !== 'MODULE_NOT_FOUND') throw error;
        return null;
    }
}

function createAtlasFinder(settings, configs, canvas = loadCanvas()) {
    const frames = new Map();
    let indexPromise;
    let lastAtlas;

    async function indexFrames() {
        for (const [bundle, config] of configs) {
            const uuidIndex = new Map((config.uuids || []).map((uuid, index) => [uuid.split('@')[0], index]));
            const items = Object.keys(config.packs || {});
            let cursor = 0;
            async function worker() {
                for (;;) {
                    const pack = items[cursor++];
                    if (!pack) return;
                    const packIndex = uuidIndex.get(pack);
                    const indexUrl = assetUrl(settings, bundle, config, packIndex, 'import');
                    if (!indexUrl) continue;
                    let payload;
                    try {
                        payload = JSON.parse(await downloadBounded(indexUrl, 16 * 1024 * 1024));
                    } catch {
                        continue;
                    }
                    const texture = payload?.[1]?.[0];
                    const textureUrl = typeof texture === 'string'
                        ? assetUrl(settings, bundle, config, uuidIndex.get(texture.split('@')[0]))
                        : '';
                    if (!textureUrl || !Array.isArray(payload?.[5])) continue;
                    for (const entry of payload[5]) {
                        const frame = entry?.[0]?.[0];
                        if (!frame?.name || !frame.rect) continue;
                        const candidates = frames.get(frame.name) || [];
                        candidates.push({ ...frame, textureUrl, bundle, indexUrl });
                        frames.set(frame.name, candidates);
                    }
                }
            }
            await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
        }
    }

    return async (names, preferredBundle) => {
        if (!canvas) return null;
        indexPromise ||= indexFrames();
        await indexPromise;
        for (const name of names) {
            const matches = frames.get(path.posix.basename(name.replace(/\/(?:spriteFrame|texture)$/, ''))) || [];
            const preferred = matches.filter(match => match.bundle === preferredBundle);
            const candidates = preferred.length ? preferred : matches;
            if (candidates.length !== 1) continue;
            const frame = candidates[0];
            const { x, y, width, height } = Array.isArray(frame.rect)
                ? { x: frame.rect[0], y: frame.rect[1], width: frame.rect[2], height: frame.rect[3] } : frame.rect;
            if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0
                || width < 1 || width > 4096 || height < 1 || height > 4096) continue;
            if (lastAtlas?.url !== frame.textureUrl) {
                lastAtlas = { url: frame.textureUrl, image: downloadBounded(frame.textureUrl, 32 * 1024 * 1024).then(data => canvas.loadImage(data)) };
            }
            const atlas = await lastAtlas.image;
            const regionWidth = frame.rotated ? height : width;
            const regionHeight = frame.rotated ? width : height;
            if (x + regionWidth > atlas.width || y + regionHeight > atlas.height) continue;
            const output = canvas.createCanvas(width, height);
            const context = output.getContext('2d');
            if (frame.rotated) {
                context.translate(width, 0);
                context.rotate(Math.PI / 2);
            }
            context.drawImage(atlas, x, y, regionWidth, regionHeight, 0, 0, regionWidth, regionHeight);
            return { data: output.toBuffer('image/png'), url: frame.textureUrl, indexUrl: frame.indexUrl, rect: frame.rect, rotated: !!frame.rotated };
        }
        return null;
    };
}

module.exports = { createAtlasFinder };
