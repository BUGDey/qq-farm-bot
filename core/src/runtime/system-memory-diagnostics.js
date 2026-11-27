const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path').posix;

const MAX_READ_BYTES = 32 * 1024;
const READ_CONCURRENCY = 3;

// procfs files commonly report size 0. Read a fixed buffer, never readFile/smaps.
async function readBounded(filePath, maxBytes = MAX_READ_BYTES, fsRef = fs) {
    const handle = await fsRef.open(filePath, 'r');
    try {
        const buffer = Buffer.alloc(maxBytes + 1);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length > maxBytes) throw Object.assign(new Error('Diagnostic file exceeds read limit'), { code: 'E2BIG' });
        return buffer.toString('utf8', 0, length);
    } finally {
        await handle.close();
    }
}

function integer(value) {
    if (!/^\d+$/.test(value || '')) return null;
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : null;
}

function parseFields(text, fields) {
    const result = {};
    for (const line of text.split('\n')) {
        const match = /^([A-Za-z_()]+):\s+(\d+)(?:\s+(kB))?\s*$/.exec(line);
        if (!match || !Object.hasOwn(fields, match[1])) continue;
        const [key, unit] = fields[match[1]];
        if ((unit === 'bytes') !== (match[3] === 'kB')) continue;
        const value = integer(match[2]);
        if (value === null || !Number.isSafeInteger(value * (unit === 'bytes' ? 1024 : 1))) continue;
        result[key] = value * (unit === 'bytes' ? 1024 : 1);
    }
    return result;
}

function parsePressure(text) {
    const result = {};
    for (const line of text.split('\n')) {
        const match = /^(some|full) avg10=(\d+(?:\.\d+)?) avg60=(\d+(?:\.\d+)?) avg300=(\d+(?:\.\d+)?) total=(\d+)\s*$/.exec(line);
        if (!match || integer(match[5]) === null) continue;
        const averages = match.slice(2, 5).map(Number);
        if (averages.some(value => !Number.isFinite(value) || value > 100)) continue;
        result[match[1]] = { avg10: averages[0], avg60: averages[1], avg300: averages[2], totalMicroseconds: integer(match[5]) };
    }
    return result;
}

const PROCESS_IO_FIELDS = {
    rchar: 'readCharacterBytes', wchar: 'writeCharacterBytes',
    syscr: 'readSyscalls', syscw: 'writeSyscalls',
    read_bytes: 'readBytes', write_bytes: 'writeBytes', cancelled_write_bytes: 'cancelledWriteBytes',
};
const CPU_STAT_FIELDS = {
    usage_usec: 'usageMicroseconds', user_usec: 'userMicroseconds', system_usec: 'systemMicroseconds',
    nr_periods: 'periods', nr_throttled: 'throttledPeriods', throttled_usec: 'throttledMicroseconds',
};
const IO_STAT_FIELDS = { rbytes: 'readBytes', wbytes: 'writeBytes', rios: 'readOperations', wios: 'writeOperations' };

function parseCounters(text, fields) {
    const result = {}; const seen = new Set();
    for (const line of text.split('\n')) {
        const match = /^([a-z_]+):?(?:\s+(.*))?$/.exec(line);
        if (!match || !Object.hasOwn(fields, match[1])) continue;
        const value = integer(match[2]?.trim());
        if (seen.has(match[1]) || value === null) delete result[fields[match[1]]];
        else result[fields[match[1]]] = value;
        seen.add(match[1]);
    }
    return result;
}

function parseLoadAverage(text) {
    // The last PID is accepted as syntax only; never parse or retain it.
    const match = /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+)\/(\d+)\s+\d+$/.exec(text.trim());
    if (!match) return {};
    const averages = match.slice(1, 4).map(Number);
    const runningTasks = integer(match[4]); const totalTasks = integer(match[5]);
    if (averages.some(value => !Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER)
        || runningTasks === null || totalTasks === null || !totalTasks || runningTasks > totalTasks) return {};
    return { oneMinute: averages[0], fiveMinutes: averages[1], fifteenMinutes: averages[2], runningTasks, totalTasks };
}

function parseCpuMax(text) {
    const fields = text.trim().split(/\s+/);
    if (fields.length !== 2) return {};
    const unlimited = fields[0] === 'max';
    const quotaMicroseconds = unlimited ? null : integer(fields[0]);
    const periodMicroseconds = integer(fields[1]);
    if (!periodMicroseconds || (!unlimited && !quotaMicroseconds)) return {};
    return { quotaMicroseconds, periodMicroseconds, unlimited,
        // This is the local quota/period ratio, independent of affinity/ancestor limits.
        effectiveCpus: unlimited ? null : quotaMicroseconds / periodMicroseconds };
}

function parseIoStat(text) {
    const totals = Object.fromEntries(Object.keys(IO_STAT_FIELDS).map(key => [key, 0]));
    const complete = new Set(Object.keys(IO_STAT_FIELDS));
    const devices = new Set();
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        const [device, ...tokens] = line.trim().split(/\s+/);
        if (!/^\d+:\d+$/.test(device) || devices.has(device)) return {};
        devices.add(device);
        const values = {}; const seen = new Set();
        for (const token of tokens) {
            const [key, raw, ...extra] = token.split('=');
            if (!Object.hasOwn(IO_STAT_FIELDS, key)) continue;
            const value = extra.length ? null : integer(raw);
            if (seen.has(key) || value === null) complete.delete(key);
            else values[key] = value;
            seen.add(key);
        }
        for (const key of Object.keys(IO_STAT_FIELDS)) {
            if (!Object.hasOwn(values, key) || !Number.isSafeInteger(totals[key] + values[key])) complete.delete(key);
            else totals[key] += values[key];
        }
    }
    if (!devices.size) return {};
    // Omit an incomplete/overflowing aggregate instead of reporting a subset or zero.
    return Object.fromEntries([...complete].map(key => [IO_STAT_FIELDS[key], totals[key]]));
}

function unescapeMount(value) {
    return value.replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}

function resolveCgroup(text, mountinfo) {
    const unified = text.split('\n').find(line => line.startsWith('0::/'));
    if (!unified) return { supported: false, version: 1, reason: 'cgroup_v1_or_unavailable' };
    const group = path.normalize(unified.slice(3));
    for (const line of mountinfo.split('\n')) {
        const [left, right] = line.split(' - ');
        if (!right || right.split(' ')[0] !== 'cgroup2') continue;
        const fields = left.split(' ');
        if (fields.length < 5) continue;
        const root = path.normalize(unescapeMount(fields[3]));
        const mount = path.normalize(unescapeMount(fields[4]));
        // Only use the conventional read-only diagnostic mount, not arbitrary mount paths.
        if (mount !== '/sys/fs/cgroup') continue;
        if (group !== root && root !== '/' && !group.startsWith(`${root}/`)) continue;
        const relative = root === '/' ? group.slice(1) : group.slice(root.length).replace(/^\//, '');
        return { supported: true, version: 2, directory: path.join(mount, relative) };
    }
    return { supported: false, version: 2, reason: 'cgroup_v2_mount_unavailable' };
}

async function collectSystemMemoryDiagnostics({ platform = process.platform, reader = readBounded, osRef = os } = {}) {
    if (platform !== 'linux') return { platform, supported: false, partial: false, reason: 'unsupported_platform' };
    const unavailable = [];
    async function read(filePath, label) {
        try {
            const text = await reader(filePath, MAX_READ_BYTES);
            if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_READ_BYTES) throw new Error('Invalid bounded result');
            return text;
        } catch {
            // Never include error messages, raw file text, environment or command lines.
            unavailable.push(label);
            return null;
        }
    }
    async function batch(jobs) {
        const results = new Array(jobs.length);
        let cursor = 0;
        await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, jobs.length) }, async () => {
            while (cursor < jobs.length) {
                const index = cursor++;
                results[index] = await read(...jobs[index]);
            }
        }));
        return results;
    }
    function parsed(text, label, parser, required = []) {
        if (text === null) return {};
        const data = parser(text);
        if (!Object.keys(data).length || required.some(key => !Object.hasOwn(data, key))) unavailable.push(label);
        return data;
    }
    let availableParallelism = null;
    try {
        const value = typeof osRef?.availableParallelism === 'function' ? osRef.availableParallelism() : null;
        if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) availableParallelism = value;
    } catch { /* Keep failures numeric-only and report a fixed label below. */ }
    if (availableParallelism === null) unavailable.push('cpu_parallelism');
    const [status, rollup, meminfo, pressure, membership, mounts, loadavg, processIo, cpuPressure, ioPressure] = await batch([
        ['/proc/self/status', 'process_status'], ['/proc/self/smaps_rollup', 'smaps_rollup'],
        ['/proc/meminfo', 'meminfo'], ['/proc/pressure/memory', 'memory_pressure'],
        ['/proc/self/cgroup', 'cgroup_membership'], ['/proc/self/mountinfo', 'cgroup_mounts'],
        ['/proc/loadavg', 'load_average'], ['/proc/self/io', 'process_io'],
        ['/proc/pressure/cpu', 'cpu_pressure'], ['/proc/pressure/io', 'io_pressure'],
    ]);
    const processMemory = parsed(status, 'process_status', text => parseFields(text, {
        VmRSS: ['rssBytes', 'bytes'], RssAnon: ['anonymousRssBytes', 'bytes'],
        RssFile: ['fileRssBytes', 'bytes'], RssShmem: ['sharedRssBytes', 'bytes'],
        VmSwap: ['swapBytes', 'bytes'], Threads: ['threads', 'count'],
    }));
    const smapsRollup = parsed(rollup, 'smaps_rollup', text => parseFields(text, {
        Rss: ['rssBytes', 'bytes'], Pss: ['pssBytes', 'bytes'], Pss_Anon: ['anonymousPssBytes', 'bytes'],
        Pss_File: ['filePssBytes', 'bytes'], Pss_Shmem: ['sharedPssBytes', 'bytes'],
        Private_Clean: ['privateCleanBytes', 'bytes'], Private_Dirty: ['privateDirtyBytes', 'bytes'],
        Shared_Clean: ['sharedCleanBytes', 'bytes'], Shared_Dirty: ['sharedDirtyBytes', 'bytes'],
        Anonymous: ['anonymousBytes', 'bytes'], Swap: ['swapBytes', 'bytes'], SwapPss: ['swapPssBytes', 'bytes'],
    }));
    const memory = parsed(meminfo, 'meminfo', text => parseFields(text, {
        MemTotal: ['totalBytes', 'bytes'], MemAvailable: ['availableBytes', 'bytes'],
        MemFree: ['freeBytes', 'bytes'], SwapTotal: ['swapTotalBytes', 'bytes'], SwapFree: ['swapFreeBytes', 'bytes'],
    }));
    const memoryPressure = parsed(pressure, 'memory_pressure', parsePressure);
    const cpu = {
        availableParallelism,
        loadAverage: parsed(loadavg, 'load_average', parseLoadAverage),
        pressure: parsed(cpuPressure, 'cpu_pressure', parsePressure, ['some']),
    };
    const io = {
        process: parsed(processIo, 'process_io', text => parseCounters(text, PROCESS_IO_FIELDS), Object.values(PROCESS_IO_FIELDS)),
        pressure: parsed(ioPressure, 'io_pressure', parsePressure, ['some', 'full']),
    };
    const resolved = membership !== null && mounts !== null ? resolveCgroup(membership, mounts)
        : { supported: false, reason: 'cgroup_unavailable' };
    const { directory, ...cgroup } = resolved;
    if (resolved.supported) {
        const [current, max, events, groupPressure, stat, swapCurrent, swapMax,
            cpuMax, cpuStat, groupCpuPressure, groupIoPressure, pidsCurrent, pidsMax, ioStat] = await batch([
            [path.join(directory, 'memory.current'), 'cgroup_current'], [path.join(directory, 'memory.max'), 'cgroup_max'],
            [path.join(directory, 'memory.events'), 'cgroup_events'], [path.join(directory, 'memory.pressure'), 'cgroup_pressure'],
            [path.join(directory, 'memory.stat'), 'cgroup_stat'],
            [path.join(directory, 'memory.swap.current'), 'cgroup_swap_current'], [path.join(directory, 'memory.swap.max'), 'cgroup_swap_max'],
            [path.join(directory, 'cpu.max'), 'cgroup_cpu_max'], [path.join(directory, 'cpu.stat'), 'cgroup_cpu_stat'],
            [path.join(directory, 'cpu.pressure'), 'cgroup_cpu_pressure'], [path.join(directory, 'io.pressure'), 'cgroup_io_pressure'],
            [path.join(directory, 'pids.current'), 'cgroup_pids_current'], [path.join(directory, 'pids.max'), 'cgroup_pids_max'],
            [path.join(directory, 'io.stat'), 'cgroup_io_stat'],
        ]);
        cgroup.currentBytes = current === null ? null : integer(current.trim());
        cgroup.unlimited = max !== null && max.trim() === 'max';
        cgroup.maxBytes = cgroup.unlimited || max === null ? null : integer(max.trim());
        if (current !== null && cgroup.currentBytes === null) unavailable.push('cgroup_current');
        if (max !== null && !cgroup.unlimited && cgroup.maxBytes === null) unavailable.push('cgroup_max');
        cgroup.events = parsed(events, 'cgroup_events', text => {
            const result = {};
            for (const line of text.split('\n')) {
                const match = /^(low|high|max|oom|oom_kill|oom_group_kill)\s+(\d+)\s*$/.exec(line);
                if (match && integer(match[2]) !== null) result[match[1]] = integer(match[2]);
            }
            return result;
        });
        cgroup.pressure = parsed(groupPressure, 'cgroup_pressure', parsePressure);
        cgroup.stat = parsed(stat, 'cgroup_stat', text => {
            const result = {};
            // memory.stat uses bytes already; do not multiply by the procfs kB factor.
            for (const line of text.split('\n')) {
                const match = /^(anon|file|kernel|pagetables|sock|slab)\s+(\d+)\s*$/.exec(line);
                if (match && integer(match[2]) !== null) result[`${match[1]}Bytes`] = integer(match[2]);
            }
            return result;
        });
        cgroup.swap = {
            currentBytes: swapCurrent === null ? null : integer(swapCurrent.trim()),
            maxBytes: swapMax === null || swapMax.trim() === 'max' ? null : integer(swapMax.trim()),
            unlimited: swapMax !== null && swapMax.trim() === 'max',
        };
        if (swapCurrent !== null && cgroup.swap.currentBytes === null) unavailable.push('cgroup_swap_current');
        if (swapMax !== null && !cgroup.swap.unlimited && cgroup.swap.maxBytes === null) unavailable.push('cgroup_swap_max');
        const quota = parsed(cpuMax, 'cgroup_cpu_max', parseCpuMax);
        cgroup.cpu = {
            quotaMicroseconds: quota.quotaMicroseconds ?? null,
            periodMicroseconds: quota.periodMicroseconds ?? null,
            effectiveCpus: quota.effectiveCpus ?? null,
            unlimited: quota.unlimited === true,
            stat: parsed(cpuStat, 'cgroup_cpu_stat', text => parseCounters(text, CPU_STAT_FIELDS), Object.values(CPU_STAT_FIELDS)),
            pressure: parsed(groupCpuPressure, 'cgroup_cpu_pressure', parsePressure, ['some', 'full']),
        };
        cgroup.io = {
            stat: parsed(ioStat, 'cgroup_io_stat', parseIoStat, Object.values(IO_STAT_FIELDS)),
            pressure: parsed(groupIoPressure, 'cgroup_io_pressure', parsePressure, ['some', 'full']),
        };
        cgroup.pids = {
            current: pidsCurrent === null ? null : integer(pidsCurrent.trim()),
            max: pidsMax === null || pidsMax.trim() === 'max' ? null : integer(pidsMax.trim()),
            unlimited: pidsMax !== null && pidsMax.trim() === 'max',
        };
        if (pidsCurrent !== null && cgroup.pids.current === null) unavailable.push('cgroup_pids_current');
        if (pidsMax !== null && !cgroup.pids.unlimited && cgroup.pids.max === null) unavailable.push('cgroup_pids_max');
    }
    return { platform, supported: true, partial: unavailable.length > 0 || !cgroup.supported,
        process: processMemory, smapsRollup, memory, pressure: memoryPressure, cgroup, cpu, io,
        unavailable: [...new Set(unavailable)].sort() };
}

module.exports = { MAX_READ_BYTES, READ_CONCURRENCY, readBounded, collectSystemMemoryDiagnostics };
