const fs = require('node:fs/promises');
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
        if (!match || !fields[match[1]]) continue;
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

async function collectSystemMemoryDiagnostics({ platform = process.platform, reader = readBounded } = {}) {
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
    function parsed(text, label, parser) {
        if (text === null) return {};
        const data = parser(text);
        if (!Object.keys(data).length) unavailable.push(label);
        return data;
    }
    const [status, rollup, meminfo, pressure, membership, mounts] = await batch([
        ['/proc/self/status', 'process_status'], ['/proc/self/smaps_rollup', 'smaps_rollup'],
        ['/proc/meminfo', 'meminfo'], ['/proc/pressure/memory', 'memory_pressure'],
        ['/proc/self/cgroup', 'cgroup_membership'], ['/proc/self/mountinfo', 'cgroup_mounts'],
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
    const resolved = membership !== null && mounts !== null ? resolveCgroup(membership, mounts)
        : { supported: false, reason: 'cgroup_unavailable' };
    const { directory, ...cgroup } = resolved;
    if (resolved.supported) {
        const [current, max, events, groupPressure, stat, swapCurrent, swapMax] = await batch([
            [path.join(directory, 'memory.current'), 'cgroup_current'], [path.join(directory, 'memory.max'), 'cgroup_max'],
            [path.join(directory, 'memory.events'), 'cgroup_events'], [path.join(directory, 'memory.pressure'), 'cgroup_pressure'],
            [path.join(directory, 'memory.stat'), 'cgroup_stat'],
            [path.join(directory, 'memory.swap.current'), 'cgroup_swap_current'], [path.join(directory, 'memory.swap.max'), 'cgroup_swap_max'],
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
    }
    return { platform, supported: true, partial: unavailable.length > 0 || !cgroup.supported,
        process: processMemory, smapsRollup, memory, pressure: memoryPressure, cgroup,
        unavailable: [...new Set(unavailable)].sort() };
}

module.exports = { MAX_READ_BYTES, READ_CONCURRENCY, readBounded, collectSystemMemoryDiagnostics };
