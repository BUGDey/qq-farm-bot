'use strict';

// This module deliberately has no collectors, imports, clock, timers or I/O.
const LIMITS = Object.freeze({ samples: 288, workersPerSample: 512, sessionsPerSample: 512,
    findings: 16, top: 8, heapSpaces: 32, active: 64 });
const THRESHOLDS = Object.freeze({ cpuPercentSingleCore: 80, sustainedCpuSamples: 2,
    sustainedCpuSpanMs: 60000, sustainedCpuWindowCoverage: 0.9,
    eventLoopP99Ms: 1000, pendingAgeMs: 30000, cgroupFraction: 0.9 });

function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function number(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : null; }
function integer(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }
function partial(value) { return object(value) && (value.partial === true || (Array.isArray(value.componentErrors) && value.componentErrors.length > 0)); }
function accountId(value, index) {
    return typeof value === 'string' && value.length <= 32 && /^(?:acct|a)\d+$/.test(value) ? value : `worker-index-${index + 1}`;
}
function sum(values) {
    if (values.some(value => value === null)) return null;
    const result = values.reduce((total, value) => total + value, 0);
    return number(result);
}
function delta(from, to) {
    return from === null || to === null ? { available: false, reason: 'metric_unavailable', from, to, deltaBytes: null }
        : { available: true, reason: null, from, to, deltaBytes: to - from };
}
function identity(memory) {
    if (!object(memory) || integer(memory.pid) === null || integer(memory.threadId) === null
        || typeof memory.instanceId !== 'string' || memory.instanceId.length > 100) return null;
    const match = /^(main|worker|host|gateway):(\d+):(\d+):(\d+)$/.exec(memory.instanceId);
    if (!match || Number(match[2]) !== memory.pid || Number(match[3]) !== memory.threadId
        || integer(Number(match[4])) === null) return null;
    return memory.instanceId;
}
function oldSpace(memory, key) {
    if (!Array.isArray(memory?.v8HeapSpaces) || memory.v8HeapSpaces.length > LIMITS.heapSpaces) return null;
    const rows = memory.v8HeapSpaces.filter(row => row?.name === 'old_space');
    return rows.length === 1 ? number(rows[0][key]) : null;
}
function cpu(memory) {
    const row = memory?.threadCpu;
    if (!object(row)) return { available: false, reason: 'missing' };
    if (row.supported !== true) return { available: false, reason: row.supported === false ? 'unsupported' : 'invalid' };
    if (row.reason != null) return { available: false, reason: 'invalid' };
    if (row.delta === null || row.windowMs === null || row.percentSingleCore === null) return { available: false, reason: 'warmup' };
    const userMicros = number(row.delta?.userMicros), systemMicros = number(row.delta?.systemMicros);
    const windowMs = number(row.windowMs), percentSingleCore = number(row.percentSingleCore);
    if (userMicros === null || systemMicros === null || windowMs === null || windowMs <= 0 || percentSingleCore === null
        || row.reason != null) return { available: false, reason: 'invalid' };
    return { available: true, reason: null, percentSingleCore, windowMs, userMicros, systemMicros };
}
function loop(memory) {
    const row = memory?.eventLoopDelay;
    if (!object(row)) return { available: false, reason: 'missing' };
    if (row.supported !== true) return { available: false, reason: row.supported === false ? 'unsupported' : 'invalid' };
    if (number(row.samples) === null || row.samples <= 0 || number(row.windowMs) === null || row.windowMs <= 0
        || number(row.p99Ms) === null || row.reason != null) return { available: false, reason: 'invalid_or_empty_window' };
    return { available: true, reason: null, samples: row.samples, windowMs: row.windowMs,
        p95Ms: number(row.p95Ms), p99Ms: row.p99Ms, maxMs: number(row.maxMs), resolutionMs: number(row.resolutionMs) };
}
function build(memory) {
    const row = memory?.diagnosticIdentity;
    const appVersion = typeof row?.appVersion === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[a-z0-9.-]{1,24})?$/i.test(row.appVersion) ? row.appVersion : null;
    const buildCommit = typeof row?.buildCommit === 'string' && /^[a-f\d]{7,64}$/i.test(row.buildCommit) ? row.buildCommit.toLowerCase() : null;
    const fingerprint = row?.sourceFingerprintStatus?.complete === true && typeof row.sourceFingerprint === 'string'
        && /^[a-f\d]{64}$/i.test(row.sourceFingerprint) ? row.sourceFingerprint.toLowerCase() : null;
    return { confirmed: Boolean(buildCommit || fingerprint), appVersion, buildCommit, sourceFingerprint: fingerprint };
}
function memoryComplete(memory) {
    return object(memory) && !partial(memory) && number(memory.heapUsed) !== null && number(memory.heapTotal) !== null;
}
function workerPartial(worker) { return !object(worker) || partial(worker) || !memoryComplete(worker.memory); }
function hostIncomplete(host, sessions) {
    return !host || (host.enabled !== false && (host.supported === false || partial(host)
        || !memoryComplete(host.main) || !Array.isArray(host.sessions) || sessions.some(workerPartial)));
}
function describeSample(sample) {
    const valid = object(sample) && number(sample.sampledAt) !== null && object(sample.backend)
        && object(sample.backend.main) && Array.isArray(sample.backend.workers);
    const workers = Array.isArray(sample?.backend?.workers) ? sample.backend.workers.slice(0, LIMITS.workersPerSample) : [];
    const host = object(sample?.host) ? sample.host : null;
    const sessions = Array.isArray(host?.sessions) ? host.sessions.slice(0, LIMITS.sessionsPerSample) : [];
    const truncated = (sample?.backend?.workers?.length > LIMITS.workersPerSample)
        || (host?.sessions?.length > LIMITS.sessionsPerSample);
    const isPartial = !valid || partial(sample) || partial(sample?.backend) || !memoryComplete(sample?.backend?.main)
        || workers.some(workerPartial) || hostIncomplete(host, sessions) || partial(sample?.backend?.system) || truncated;
    const keys = workers.map(workerKey), workersByKey = new Map(workers.map((worker, index) => [keys[index], worker]));
    return { sample, valid, partial: isPartial, workers, sessions, host, truncated,
        mainIdentity: identity(sample?.backend?.main), keys, workersByKey,
        invalidWorkerIdentity: keys.includes(null), duplicateWorkerIdentity: workersByKey.size !== keys.length };
}
function workerKey(row) {
    const id = identity(row?.memory);
    return id && integer(row?.generation) !== null && typeof row.accountId === 'string' && row.accountId.length <= 128
        ? JSON.stringify([row.accountId, row.generation, id]) : null;
}
function comparable(a, b) {
    if (!a.valid || !b.valid || a.partial || b.partial) return 'partial_or_invalid_sample';
    if (b.sample.sampledAt <= a.sample.sampledAt) return 'non_increasing_sample_time';
    const mainA = a.mainIdentity, mainB = b.mainIdentity;
    if (!mainA || !mainB) return 'main_identity_unavailable';
    if (mainA !== mainB) return 'main_instance_changed';
    if (a.invalidWorkerIdentity || b.invalidWorkerIdentity) return 'worker_identity_or_generation_unavailable';
    if (a.duplicateWorkerIdentity || b.duplicateWorkerIdentity) return 'duplicate_worker_identity';
    if (a.keys.length !== b.keys.length || a.keys.some(key => !b.workersByKey.has(key))) return 'worker_set_or_generation_changed';
    return null;
}
function processRss(latest) {
    if (!latest) return { available: false, reason: 'no_samples', processCount: 0, observedTotalBytes: null, processes: [], omittedProcesses: 0 };
    const memories = [latest.sample?.backend?.main, latest.host?.main,
        ...latest.workers.map(row => row?.memory), ...latest.sessions.map(row => row?.memory)];
    const byPid = new Map(); let missingPid = 0;
    for (const memory of memories) {
        const rss = number(memory?.rss);
        if (rss === null) continue;
        const pid = integer(memory?.pid);
        if (pid === null) { missingPid++; continue; }
        const previous = byPid.get(pid);
        if (previous) { previous.readings++; if (previous.rssBytes !== rss) previous.conflictingReadings++; }
        else byPid.set(pid, { pid, rssBytes: rss, readings: 1, conflictingReadings: 0 });
    }
    const rows = [...byPid.values()];
    return { available: rows.length > 0, reason: rows.length ? null : 'process_rss_unavailable',
        processCount: rows.length, observedTotalBytes: rows.length ? sum(rows.map(row => row.rssBytes)) : null,
        missingPid, valuePolicy: 'first_process_snapshot_per_pid', processes: rows.slice(0, LIMITS.top),
        omittedProcesses: Math.max(0, rows.length - LIMITS.top) };
}
function memoryTrend(history) {
    const latest = history.at(-1);
    const unavailable = reason => ({ available: false, reason, sampleCount: latest ? 1 : 0,
        fromSampledAt: null, toSampledAt: number(latest?.sample?.sampledAt), spanMs: null, workers: [] });
    if (!latest) return { result: unavailable('no_samples'), run: [] };
    if (!latest.valid || latest.partial) return { result: unavailable('latest_sample_partial_or_invalid'), run: [] };
    let start = history.length - 1, boundaryReason = 'history_start';
    while (start > 0) {
        const reason = comparable(history[start - 1], history[start]);
        if (reason) { boundaryReason = reason; break; }
        start--;
    }
    const run = history.slice(start);
    if (run.length < 2) return { result: unavailable(history.length < 2 ? 'need_two_complete_samples' : boundaryReason), run };
    const first = run[0], last = run.at(-1), endpoints = {};
    for (const field of ['heapTotal', 'heapUsed', 'external', 'arrayBuffers']) {
        endpoints[field] = delta(sum(first.workers.map(row => number(row.memory[field]))), sum(last.workers.map(row => number(row.memory[field]))));
    }
    endpoints.oldSpaceCapacity = delta(sum(first.workers.map(row => oldSpace(row.memory, 'space_size'))), sum(last.workers.map(row => oldSpace(row.memory, 'space_size'))));
    endpoints.oldSpaceUsed = delta(sum(first.workers.map(row => oldSpace(row.memory, 'space_used_size'))), sum(last.workers.map(row => oldSpace(row.memory, 'space_used_size'))));
    const workers = last.workers.map((row, index) => {
        const before = first.workersByKey.get(last.keys[index]);
        return { accountId: accountId(row.accountId, index), instanceId: identity(row.memory), generation: row.generation,
            heapTotal: delta(number(before.memory.heapTotal), number(row.memory.heapTotal)),
            heapUsed: delta(number(before.memory.heapUsed), number(row.memory.heapUsed)),
            oldSpaceCapacity: delta(oldSpace(before.memory, 'space_size'), oldSpace(row.memory, 'space_size')),
            oldSpaceUsed: delta(oldSpace(before.memory, 'space_used_size'), oldSpace(row.memory, 'space_used_size')) };
    });
    workers.sort((a, b) => (b.heapUsed.deltaBytes ?? -Infinity) - (a.heapUsed.deltaBytes ?? -Infinity));
    const main = {};
    for (const field of ['heapTotal', 'heapUsed']) main[field] = delta(number(first.sample.backend.main[field]), number(last.sample.backend.main[field]));
    return { result: { available: true, reason: null, boundaryReason, sampleCount: run.length,
        fromSampledAt: first.sample.sampledAt, toSampledAt: last.sample.sampledAt,
        spanMs: last.sample.sampledAt - first.sample.sampledAt, workerCount: last.workers.length,
        main, workerTotals: last.workers.length ? endpoints : null,
        workers: workers.slice(0, LIMITS.top), omittedWorkers: Math.max(0, workers.length - LIMITS.top) }, run };
}
function queues(worker) {
    const network = worker?.network, evidence = [];
    const oldestPendingAgeMs = number(network?.health?.oldestPendingAgeMs) ?? number(network?.health?.oldestPending?.ageMs);
    if (oldestPendingAgeMs !== null) evidence.push({ stage: 'rpc_pending', ageMs: oldestPendingAgeMs, count: number(network?.pending) });
    for (const name of ['request', 'ace', 'heartbeat']) {
        const gate = network?.gates?.[name];
        if (number(gate?.oldestWaitMs) !== null && number(gate?.queued) !== null && gate.queued > 0)
            evidence.push({ stage: `${name}_gate`, ageMs: gate.oldestWaitMs, count: gate.queued });
    }
    const automation = worker?.work?.automation?.state;
    if (number(automation?.oldestWaitMs) !== null && number(automation?.waiting) !== null && automation.waiting > 0)
        evidence.push({ stage: 'automation_wait', ageMs: automation.oldestWaitMs, count: automation.waiting });
    const scene = worker?.work?.scene?.state;
    if (number(scene?.oldestWaitMs) !== null && number(scene?.queued) !== null && scene.queued > 0)
        evidence.push({ stage: 'scene_wait', ageMs: scene.oldestWaitMs, count: scene.queued });
    return evidence;
}

/** Analyze retained JSON samples only. Missing or unsupported metrics never become zero. */
function analyzeDiagnosticHistory(samples) {
    const input = Array.isArray(samples) ? samples : [];
    const history = input.slice(-LIMITS.samples).map(describeSample);
    const coverage = { inputSamples: input.length, analyzedSamples: history.length,
        omittedSamples: Math.max(0, input.length - history.length), validSamples: 0, invalidSamples: 0,
        completeSamples: 0, partialSamples: 0, truncatedSamples: 0,
        workerObservations: 0, partialWorkers: 0, missingWorkerMemory: 0,
        host: { missingSamples: 0, disabledSamples: 0, unsupportedSamples: 0, partialSamples: 0, requiredUpgradeSamples: 0 },
        threadCpu: { available: 0, missing: 0, unsupported: 0, warmup: 0, invalid: 0 },
        eventLoopDelay: { available: 0, unavailable: 0 },
        buildIdentity: { observations: 0, confirmed: 0, unconfirmed: 0, appVersionOnly: 0 },
        queues: { workersWithAgeEvidence: 0, workersWithoutAgeEvidence: 0 },
        unavailableReasons: [] };
    for (const entry of history) {
        coverage[entry.valid ? 'validSamples' : 'invalidSamples']++;
        coverage[entry.partial ? 'partialSamples' : 'completeSamples']++;
        if (entry.truncated) coverage.truncatedSamples++;
        const host = entry.host;
        if (!host) coverage.host.missingSamples++;
        else {
            if (host.enabled === false) coverage.host.disabledSamples++;
            if (host.supported === false || host.reason === 'unsupported') coverage.host.unsupportedSamples++;
            if (hostIncomplete(host, entry.sessions)) coverage.host.partialSamples++;
            if (host.requiredUpgrade === true) coverage.host.requiredUpgradeSamples++;
        }
        const memories = [entry.sample?.backend?.main, ...entry.workers.map(row => row?.memory)];
        if (host && host.enabled !== false) memories.push(host.main, ...entry.sessions.map(row => row?.memory));
        for (const memory of memories) {
            const result = build(memory); coverage.buildIdentity.observations++;
            coverage.buildIdentity[result.confirmed ? 'confirmed' : 'unconfirmed']++;
            if (!result.confirmed && result.appVersion) coverage.buildIdentity.appVersionOnly++;
        }
        for (const worker of entry.workers) {
            coverage.workerObservations++;
            if (workerPartial(worker)) coverage.partialWorkers++;
            if (!object(worker?.memory)) coverage.missingWorkerMemory++;
            const value = cpu(worker?.memory); coverage.threadCpu[value.available ? 'available' : value.reason]++;
            coverage.eventLoopDelay[loop(worker?.memory).available ? 'available' : 'unavailable']++;
            coverage.queues[queues(worker).length ? 'workersWithAgeEvidence' : 'workersWithoutAgeEvidence']++;
        }
    }
    if (!history.length) coverage.unavailableReasons.push('no_samples');
    if (coverage.host.missingSamples) coverage.unavailableReasons.push('host_missing');
    if (coverage.host.unsupportedSamples) coverage.unavailableReasons.push('host_unsupported');
    if (coverage.host.partialSamples) coverage.unavailableReasons.push('host_incomplete');
    if (coverage.threadCpu.missing) coverage.unavailableReasons.push('worker_thread_cpu_missing');
    if (coverage.threadCpu.unsupported) coverage.unavailableReasons.push('worker_thread_cpu_unsupported');
    if (coverage.threadCpu.warmup) coverage.unavailableReasons.push('worker_thread_cpu_warmup');
    if (coverage.threadCpu.invalid) coverage.unavailableReasons.push('worker_thread_cpu_invalid');
    if (coverage.eventLoopDelay.unavailable) coverage.unavailableReasons.push('worker_event_loop_delay_unavailable');
    if (coverage.buildIdentity.unconfirmed) coverage.unavailableReasons.push('build_identity_unconfirmed');
    if (coverage.queues.workersWithoutAgeEvidence) coverage.unavailableReasons.push('queue_age_unavailable');
    if (coverage.truncatedSamples || coverage.omittedSamples) coverage.unavailableReasons.push('analysis_input_truncated');
    const latest = history.at(-1), workerCpu = [], delayedLoops = [], longQueues = [];
    for (const [index, worker] of (latest?.workers || []).entries()) {
        const safe = { accountId: accountId(worker?.accountId, index), instanceId: identity(worker?.memory),
            generation: integer(worker?.generation), partial: workerPartial(worker) };
        const value = cpu(worker?.memory);
        if (value.available) workerCpu.push({ ...safe, percentSingleCore: value.percentSingleCore,
            windowMs: value.windowMs, delta: { userMicros: value.userMicros, systemMicros: value.systemMicros } });
        const delayValue = loop(worker?.memory);
        if (delayValue.available && delayValue.p99Ms >= THRESHOLDS.eventLoopP99Ms) delayedLoops.push({ ...safe,
            p95Ms: delayValue.p95Ms, p99Ms: delayValue.p99Ms, maxMs: delayValue.maxMs,
            samples: delayValue.samples, windowMs: delayValue.windowMs, resolutionMs: delayValue.resolutionMs });
        for (const queue of queues(worker)) if (queue.ageMs >= THRESHOLDS.pendingAgeMs) longQueues.push({ ...safe, ...queue });
    }
    workerCpu.sort((a, b) => b.percentSingleCore - a.percentSingleCore);
    delayedLoops.sort((a, b) => b.p99Ms - a.p99Ms); longQueues.sort((a, b) => b.ageMs - a.ageMs);
    const trend = memoryTrend(history), sustained = [], afterGc = [];
    for (const [index, worker] of (latest?.workers || []).entries()) {
        const key = workerKey(worker);
        if (!key || !trend.run.length) continue;
        const safe = { accountId: accountId(worker.accountId, index), instanceId: identity(worker.memory), generation: worker.generation };
        const high = [];
        for (let i = trend.run.length - 1; i >= 0; i--) {
            const entry = trend.run[i], row = entry.workersByKey.get(key), value = cpu(row?.memory);
            if (!value.available || value.percentSingleCore < THRESHOLDS.cpuPercentSingleCore) break;
            if (high.length) {
                const newer = high.at(-1), gapMs = newer.at - entry.sample.sampledAt;
                if (newer.value.windowMs < gapMs * THRESHOLDS.sustainedCpuWindowCoverage) break;
            }
            high.push({ at: entry.sample.sampledAt, value });
        }
        high.reverse();
        if (high.length >= THRESHOLDS.sustainedCpuSamples && high.at(-1).at - high[0].at >= THRESHOLDS.sustainedCpuSpanMs)
            sustained.push({ ...safe, sampleCount: high.length, fromSampledAt: high[0].at, toSampledAt: high.at(-1).at,
                spanMs: high.at(-1).at - high[0].at, minWindowMs: Math.min(...high.map(row => row.value.windowMs)),
                coveredSpanMs: sum(high.slice(1).map((row, i) => Math.min(row.value.windowMs, row.at - high[i].at))),
                minPercentSingleCore: Math.min(...high.map(row => row.value.percentSingleCore)),
                maxPercentSingleCore: Math.max(...high.map(row => row.value.percentSingleCore)) });
        const observations = [];
        for (const entry of trend.run) {
            const row = entry.workersByKey.get(key), gc = row?.memory?.gc, last = gc?.lastMajorGc;
            if (gc?.available !== true || number(last?.startTimeMs) === null || number(last?.sampledAt) === null
                || number(last?.heapUsed) === null || number(last?.heapTotal) === null
                || last.sampledAt > entry.sample.sampledAt || (observations.length && last.startTimeMs <= observations.at(-1).startTimeMs)) continue;
            observations.push({ startTimeMs: last.startTimeMs, sampledAt: last.sampledAt, heapUsed: last.heapUsed,
                heapTotal: last.heapTotal, observerDelayMs: number(last.observerDelayMs) });
        }
        if (observations.length >= 2) afterGc.push({ ...safe, observationCount: observations.length,
            first: observations[0], last: observations.at(-1), heapUsedDeltaBytes: observations.at(-1).heapUsed - observations[0].heapUsed });
    }
    const findings = [];
    const add = (code, severity, message, observed) => { if (findings.length < LIMITS.findings) findings.push({ code, severity, message, observed }); };
    if (coverage.host.requiredUpgradeSamples) add('HOST_UPGRADE_REQUIRED', 'warning', '宿主明确报告需要升级或重启后才能补齐诊断字段。',
        { samples: coverage.host.requiredUpgradeSamples });
    if (coverage.partialWorkers || coverage.missingWorkerMemory) add('WORKER_SAMPLES_PARTIAL', 'warning', '部分 worker 采样不完整；趋势比较在这些采样处中止。',
        { workerObservations: coverage.workerObservations, partialWorkers: coverage.partialWorkers, missingWorkerMemory: coverage.missingWorkerMemory });
    if (sustained.length) add('WORKER_CPU_SUSTAINED_HIGH', 'warning', '同代 worker 在连续窗口内线程 CPU 持续较高；若与业务卡顿同时出现，可核查这些线程的任务耗时。',
        { thresholdPercentSingleCore: THRESHOLDS.cpuPercentSingleCore, workers: sustained.slice(0, LIMITS.top), omittedWorkers: Math.max(0, sustained.length - LIMITS.top) });
    if (delayedLoops.length) add('EVENT_LOOP_DELAY_HIGH', 'warning', '最新窗口的事件循环 p99 延迟较高；若持续出现，可结合线程 CPU 和任务耗时排查。',
        { thresholdP99Ms: THRESHOLDS.eventLoopP99Ms, workers: delayedLoops.slice(0, LIMITS.top), omittedWorkers: Math.max(0, delayedLoops.length - LIMITS.top) });
    if (longQueues.length) add('LONG_PENDING_OR_QUEUE_WAIT', 'warning', '最新采样存在较长的 RPC 未完成时间或排队等待；阶段数字仅说明等待位置，不能证明网络或锁的根因。',
        { thresholdAgeMs: THRESHOLDS.pendingAgeMs, queues: longQueues.slice(0, LIMITS.top), omittedQueues: Math.max(0, longQueues.length - LIMITS.top) });
    const latestMemories = latest ? [latest.sample?.backend?.main, ...latest.workers.map(row => row?.memory),
        latest.host?.main, ...latest.sessions.map(row => row?.memory)] : [];
    for (const [field, code, message] of [
        ['appVersion', 'MIXED_APP_VERSIONS', '最新采样包含不同应用版本；若预期一致，可检查各进程是否已更新。'],
        ['buildCommit', 'MIXED_BUILD_COMMITS', '最新采样包含不同构建提交；若预期一致，可检查各进程的构建部署。'],
        ['sourceFingerprint', 'MIXED_SOURCE_FINGERPRINTS', '最新采样的完整源码指纹不一致；若预期一致，可检查各进程加载的代码。'],
    ]) {
        const values = [...new Set(latestMemories.map(memory => build(memory)[field]).filter(Boolean))];
        if (values.length > 1) add(code, 'info', message, { distinctValues: values.length, values: values.slice(0, LIMITS.top), omittedValues: Math.max(0, values.length - LIMITS.top) });
    }
    const cgroup = latest?.sample?.backend?.system?.cgroup;
    if (cgroup?.supported === true && cgroup.unlimited !== true && number(cgroup.currentBytes) !== null
        && number(cgroup.maxBytes) !== null && cgroup.maxBytes > 0 && cgroup.currentBytes / cgroup.maxBytes >= THRESHOLDS.cgroupFraction)
        add('CGROUP_MEMORY_NEAR_LIMIT', 'warning', '容器内存用量接近上限；若继续增长，可结合进程 RSS 与 cgroup 构成核查。',
            { currentBytes: cgroup.currentBytes, maxBytes: cgroup.maxBytes, fraction: cgroup.currentBytes / cgroup.maxBytes, thresholdFraction: THRESHOLDS.cgroupFraction });
    const used = trend.result.workerTotals?.heapUsed;
    if (used?.available && used.deltaBytes > 0) add('WORKER_HEAP_ENDPOINT_INCREASE', 'info', '连续同代完整样本的已用堆端点增加；堆容量单独列出，短窗口不能证明泄漏。',
        { sampleCount: trend.result.sampleCount, spanMs: trend.result.spanMs, fromSampledAt: trend.result.fromSampledAt,
            toSampledAt: trend.result.toSampledAt, workerCount: trend.result.workerCount, ...trend.result.workerTotals });
    if (afterGc.length) add('NATURAL_MAJOR_GC_OBSERVATION_DELTA', 'info', '自然 major GC 的异步观察点有可比端点；它们不是精确 GC 后存活堆，需更长窗口才能判断趋势。',
        { workers: afterGc.slice(0, LIMITS.top), omittedWorkers: Math.max(0, afterGc.length - LIMITS.top) });
    const times = history.map(entry => number(entry.sample?.sampledAt)).filter(value => value !== null);
    return { schemaVersion: 1, limits: { ...LIMITS }, thresholds: { ...THRESHOLDS }, coverage,
        window: { fromSampledAt: times.length ? Math.min(...times) : null, toSampledAt: times.length ? Math.max(...times) : null,
            spanMs: times.length ? Math.max(...times) - Math.min(...times) : null, timestampedSamples: times.length },
        latest: { sampledAt: number(latest?.sample?.sampledAt), workerCpuTop: workerCpu.slice(0, LIMITS.top),
            workerCpuOmitted: Math.max(0, workerCpu.length - LIMITS.top), processRss: processRss(latest) },
        memoryTrend: trend.result, findings,
        notes: [
            'CPU 热点、线程 CPU/事件循环覆盖率和排队证据仅统计 backend.workers；宿主覆盖率单独列出。',
            'CPU 为线程单核百分比，单核满载为 100%；线程 CPU 缺失时不使用进程 CPU 代替。',
            'RSS 属于进程；相同 pid 仅取首个进程快照一次，线程 RSS 不相加；observedTotalBytes 仅为已观察进程的小计。',
            'heapTotal 与 oldSpaceCapacity 是 V8 堆容量，heapUsed 与 oldSpaceUsed 是已用量；容量不等于存活对象，arrayBuffers 包含在 external 中，不能相加。',
            '内存端点只比较最近连续完整样本、相同主线程实例和相同 worker 身份集合；缺失字段保持 unavailable。',
            '采样窗口和自然 GC 异步观察不能证明泄漏、无泄漏或性能问题的根因。',
        ] };
}

module.exports = { analyzeDiagnosticHistory };
