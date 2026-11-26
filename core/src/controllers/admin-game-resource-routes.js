const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { BUILTIN, readActiveVersion, readResourcePointer, versionRoot, resourceRoot, resourceInventory } = require('../config/game-resources');
const { rollbackResources } = require('../config/install-game-resources');
const { checkOfficialResources, updateOfficialResources } = require('../config/official-cdn-resources');

function registerAdminGameResourceRoutes({ app, requireAdminRole, logger, checkSource = checkOfficialResources, updateSource = updateOfficialResources }) {
    const root = '/api/game-resources';
    let running = false;
    let lastAttempt = null;
    let failures = 0;
    let preview = null;
    let nextCheckAt = null;
    let timer;
    let generation = 0;
    let autoCheckEnabled = false;
    const interval = Math.min(2147473647, Math.max(60000, Number(process.env.FARM_RESOURCE_INTERVAL_MS) || 21600000));
    const hostAllowsAutoCheck = process.env.FARM_RESOURCE_AUTO_UPDATE !== '0';
    const settingsPath = path.join(resourceRoot(), 'settings.json');

    function stop() {
        generation++;
        clearTimeout(timer);
        nextCheckAt = null;
    }

    function schedule(delay) {
        stop();
        if (!autoCheckEnabled) return;
        const current = generation;
        nextCheckAt = new Date(Date.now() + delay).toISOString();
        timer = setTimeout(async () => {
            if (running) {
                schedule(60000);
                return;
            }
            try {
                await run(check);
                failures = 0;
            } catch (error) {
                failures++;
                logger.warn('scheduled game resource check failed', { error: error.message });
            }
            const next = failures ? Math.min(interval, 60000 * 2 ** Math.min(failures - 1, 8)) : interval;
            if (generation === current) schedule(next);
        }, delay);
        timer.unref();
    }

    async function saveAutoCheck(req) {
        if (!hostAllowsAutoCheck) throw new Error('当前部署无法启用自动检查');
        const enabled = req.body?.enabled;
        if (typeof enabled !== 'boolean') throw new Error('自动检查状态无效');
        await fs.mkdir(resourceRoot(), { recursive: true });
        const temporary = `${settingsPath}.${randomUUID()}.tmp`;
        try {
            await fs.writeFile(temporary, JSON.stringify({ autoCheck: enabled }));
            await fs.rename(temporary, settingsPath);
        } finally {
            await fs.rm(temporary, { force: true });
        }
        autoCheckEnabled = enabled;
        failures = 0;
        schedule(1000);
        return status();
    }

    let settingsChanging = false;

    async function run(action) {
        if (running) throw new Error('资源更新任务正在执行');
        running = true;
        try {
            const result = await action();
            lastAttempt = { time: new Date().toISOString(), error: null };
            return result;
        } catch (error) {
            lastAttempt = { time: new Date().toISOString(), error: error.message };
            throw error;
        } finally {
            running = false;
        }
    }

    const activeFiles = async version => version === BUILTIN
        ? [] : JSON.parse(await fs.readFile(path.join(versionRoot(version), 'manifest.json'), 'utf8')).files;
    const status = async () => {
        let canRollback = false;
        try { canRollback = Boolean(readResourcePointer().previous); } catch { /* No installed version. */ }
        const resourceVersion = readActiveVersion();
        return {
            resourceVersion, running, lastAttempt, canRollback, preview,
            inventory: resourceInventory(await activeFiles(resourceVersion)),
            autoCheckEnabled, canConfigureAutoCheck: hostAllowsAutoCheck, nextCheckAt,
        };
    };
    const handle = action => async (req, res) => {
        res.setTimeout(240000);
        try {
            const data = await action(req);
            if (!res.headersSent && !res.destroyed) res.json({ ok: true, data });
        } catch (error) {
            logger.warn('game resource operation failed', { error: error.message });
            if (res.headersSent || res.destroyed) return;
            res.status(400).json({ ok: false, error: error.message });
        }
    };
    app.get(`${root}/status`, requireAdminRole, handle(status));
    app.put(`${root}/auto-check`, requireAdminRole, handle(async req => {
        if (settingsChanging) throw new Error('自动检查设置正在保存');
        settingsChanging = true;
        try { return await saveAutoCheck(req); } finally { settingsChanging = false; }
    }));
    async function check() {
        preview = await checkSource();
        return preview;
    }
    app.post(`${root}/check`, requireAdminRole, handle(() => run(check)));
    app.post(`${root}/update`, requireAdminRole, handle(() => run(async () => {
        const version = await updateSource();
        if (preview) preview = { ...preview, available: false };
        return version;
    })));
    app.post(`${root}/rollback`, requireAdminRole, handle(() => run(async () => {
        const version = await rollbackResources();
        preview = null;
        return version;
    })));


    if (hostAllowsAutoCheck) {
        const current = generation;
        void fs.readFile(settingsPath, 'utf8').then(value => JSON.parse(value).autoCheck !== false, error => {
            if (error.code !== 'ENOENT') throw error;
            return true;
        }).then(enabled => {
            if (generation !== current || settingsChanging) return;
            autoCheckEnabled = enabled;
            schedule(90000);
        }).catch(error => logger.warn('game resource setting could not be read', { error: error.message }));
    }
    return stop;
}

module.exports = { registerAdminGameResourceRoutes };
