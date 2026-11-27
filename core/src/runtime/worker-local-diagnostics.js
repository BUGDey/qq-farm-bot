'use strict';

/** Compose local, read-only collectors without taking a business lock or dropping a whole sample. */
function collectWorkerDiagnostics({ memory, network, work, scene, schedulers, runtime, caches } = {}) {
    const componentErrors = [];
    const read = (component, fn) => {
        try {
            if (typeof fn !== 'function') throw new Error('unsupported');
            const result = fn();
            if (result === undefined || result === null) throw new Error('unsupported');
            return result;
        } catch {
            componentErrors.push({ component, code: 'LOCAL_COLLECTION_UNAVAILABLE' });
            return null;
        }
    };
    const result = {
        memory: read('memory', memory), network: read('network', network),
        work: read('work', work), scene: read('scene', scene),
        runtime: read('runtime', runtime), caches: read('caches', caches),
    };
    const registry = read('schedulers', schedulers);
    const rows = Array.isArray(registry?.schedulers) ? registry.schedulers : [];
    result.counts = {
        friendsListCache: result.caches?.friendList?.friends ?? null,
        schedulers: registry?.schedulerCount ?? null,
        scheduledTasks: registry ? rows.reduce((n, row) => n + (Number(row.taskCount) || 0), 0) : null,
        runningTasks: registry ? rows.reduce((n, row) => n + (Array.isArray(row.tasks)
            ? row.tasks.filter(task => task.running).length : 0), 0) : null,
    };
    result.partial = componentErrors.length > 0;
    result.componentErrors = componentErrors;
    return result;
}

module.exports = { collectWorkerDiagnostics };
