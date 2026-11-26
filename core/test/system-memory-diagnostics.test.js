const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_READ_BYTES, READ_CONCURRENCY, readBounded, collectSystemMemoryDiagnostics } = require('../src/runtime/system-memory-diagnostics');

function fixtures() {
    return {
        '/proc/self/status': 'Name: secret-process\nRssAnon: 12 kB\nRssFile: 7 kB\nRssShmem: 2 kB\nVmRSS: 21 kB\nVmSwap: 3 kB\nThreads: 5\n',
        '/proc/self/smaps_rollup': '0000-ffff ---p 0000\nRss: 21 kB\nPss: 17 kB\nPss_Anon: 10 kB\nPrivate_Dirty: 9 kB\nPrivate_Clean: 1 kB\nSwapPss: 2 kB\n',
        '/proc/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 456 kB\nMemFree: 123 kB\nSwapTotal: 20 kB\nSwapFree: 17 kB\n',
        '/proc/pressure/memory': 'some avg10=1.20 avg60=0.30 avg300=0.10 total=123\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=4\n',
        '/proc/self/cgroup': '0::/system.slice/farm.service\n',
        '/proc/self/mountinfo': '30 20 0:28 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.current': '4096\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.max': 'max\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.stat': 'anon 1024\nfile 2048\nkernel 512\npagetables 64\nsock 32\nslab 128\nsecret_stat 999\npgfault 1234\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.swap.current': '256\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.swap.max': 'max\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.events': 'low 0\nhigh 2\nmax 3\noom 4\noom_kill 1\noom_group_kill 0\nsecret_event 999\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.pressure': 'some avg10=0.20 avg60=0.10 avg300=0.00 total=90\n',
    };
}

function readerFor(files, seen = []) {
    return async (filePath, limit) => {
        seen.push(filePath);
        assert.equal(limit, 32 * 1024);
        if (!(filePath in files)) throw Object.assign(new Error('sensitive error text'), { code: 'ENOENT' });
        return files[filePath];
    };
}

test('Linux diagnostics convert kB to bytes, retain counts and preserve unlimited max', async () => {
    const seen = [];
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(fixtures(), seen) });
    assert.equal(result.supported, true);
    assert.equal(result.partial, false);
    assert.equal(result.process.anonymousRssBytes, 12 * 1024);
    assert.equal(result.process.fileRssBytes, 7 * 1024);
    assert.equal(result.process.swapBytes, 3 * 1024);
    assert.equal(result.process.threads, 5);
    assert.equal(result.smapsRollup.pssBytes, 17 * 1024);
    assert.equal(result.smapsRollup.privateDirtyBytes, 9 * 1024);
    assert.equal(result.memory.availableBytes, 456 * 1024);
    assert.equal(result.cgroup.currentBytes, 4096);
    assert.equal(result.cgroup.maxBytes, null);
    assert.equal(result.cgroup.unlimited, true);
    assert.equal(result.cgroup.events.oom, 4);
    assert.equal(result.cgroup.events.oom_kill, 1);
    assert.equal(result.pressure.some.totalMicroseconds, 123);
    assert.equal(result.cgroup.pressure.some.avg10, 0.2);
    assert.deepEqual(result.cgroup.stat, { anonBytes: 1024, fileBytes: 2048, kernelBytes: 512,
        pagetablesBytes: 64, sockBytes: 32, slabBytes: 128 });
    assert.deepEqual(result.cgroup.swap, { currentBytes: 256, maxBytes: null, unlimited: true });
    assert.equal(seen.length, 13);
    assert.equal(seen.includes('/proc/self/smaps'), false);
    assert.doesNotMatch(JSON.stringify(result), /secret|system.slice|farm.service|sensitive/);
});

test('numeric cgroup limit and cgroup namespace mount root are resolved', async () => {
    const files = fixtures();
    files['/proc/self/mountinfo'] = '30 20 0:28 /system.slice/farm.service /sys/fs/cgroup rw - cgroup2 cgroup rw\n';
    for (const key of ['current', 'max', 'events', 'pressure', 'stat', 'swap.current', 'swap.max']) {
        files[`/sys/fs/cgroup/memory.${key}`] = files[`/sys/fs/cgroup/system.slice/farm.service/memory.${key}`];
    }
    files['/sys/fs/cgroup/memory.max'] = '8192\n';
    files['/sys/fs/cgroup/memory.swap.max'] = '0\n';
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.equal(result.cgroup.maxBytes, 8192);
    assert.equal(result.cgroup.unlimited, false);
    assert.deepEqual(result.cgroup.swap, { currentBytes: 256, maxBytes: 0, unlimited: false });
    assert.equal(result.partial, false);
});

test('missing files degrade independently and never expose raw read failures', async () => {
    const files = fixtures();
    delete files['/proc/self/smaps_rollup'];
    delete files['/sys/fs/cgroup/system.slice/farm.service/memory.events'];
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.equal(result.partial, true);
    assert.deepEqual(result.unavailable, ['cgroup_events', 'smaps_rollup']);
    assert.equal(result.process.rssBytes, 21 * 1024);
    assert.equal(result.memory.availableBytes, 456 * 1024);
    assert.deepEqual(result.smapsRollup, {});
    assert.doesNotMatch(JSON.stringify(result), /sensitive/);
});

test('v1 cgroups explicitly unsupported; non-Linux performs no reads', async () => {
    const files = fixtures();
    files['/proc/self/cgroup'] = '5:memory:/farm\n';
    const seen = [];
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files, seen) });
    assert.equal(result.partial, true);
    assert.equal(result.cgroup.supported, false);
    assert.equal(result.cgroup.version, 1);
    assert.equal(seen.length, 6);
    const unsupported = await collectSystemMemoryDiagnostics({ platform: 'win32', reader: () => assert.fail('must not read') });
    assert.deepEqual(unsupported, { platform: 'win32', supported: false, partial: false, reason: 'unsupported_platform' });
});

test('oversized or malformed data degrade without becoming zero-valued metrics', async () => {
    const files = fixtures();
    files['/proc/self/status'] = 'RssAnon: invalid\nThreads: -2\nVmRSS: 9007199254740992 kB\n';
    files['/proc/self/smaps_rollup'] = 'x'.repeat(MAX_READ_BYTES + 1);
    files['/sys/fs/cgroup/system.slice/farm.service/memory.max'] = 'invalid';
    files['/sys/fs/cgroup/system.slice/farm.service/memory.current'] = '9007199254740992';
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.equal(result.partial, true);
    assert.deepEqual(result.process, {});
    assert.equal(result.cgroup.currentBytes, null);
    assert.equal(result.cgroup.maxBytes, null);
    assert.equal(result.cgroup.unlimited, false);
    assert.deepEqual(result.unavailable, ['cgroup_current', 'cgroup_max', 'process_status', 'smaps_rollup']);
});

test('missing swap and stat files are partial and malformed bytes never become zero', async () => {
    const files = fixtures();
    delete files['/sys/fs/cgroup/system.slice/farm.service/memory.stat'];
    delete files['/sys/fs/cgroup/system.slice/farm.service/memory.swap.current'];
    files['/sys/fs/cgroup/system.slice/farm.service/memory.swap.max'] = 'invalid';
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.equal(result.partial, true);
    assert.deepEqual(result.cgroup.stat, {});
    assert.deepEqual(result.cgroup.swap, { currentBytes: null, maxBytes: null, unlimited: false });
    assert.deepEqual(result.unavailable, ['cgroup_stat', 'cgroup_swap_current', 'cgroup_swap_max']);
    assert.equal(result.cgroup.currentBytes, 4096);
});

test('all files unavailable still returns a supported partial Linux sample', async () => {
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor({}) });
    assert.equal(result.supported, true);
    assert.equal(result.partial, true);
    assert.equal(result.cgroup.supported, false);
    assert.deepEqual(result.process, {});
    assert.equal(result.unavailable.length, 6);
});

test('unrecognized cgroup mount never reads arbitrary paths', async () => {
    const files = fixtures();
    files['/proc/self/mountinfo'] = '30 20 0:28 / /private/mount rw - cgroup2 cgroup rw\n';
    const seen = [];
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files, seen) });
    assert.equal(result.cgroup.supported, false);
    assert.equal(result.partial, true);
    assert.equal(seen.length, 6);
});

test('file reads have bounded concurrency', async () => {
    const read = readerFor(fixtures());
    let active = 0; let peak = 0;
    await collectSystemMemoryDiagnostics({ platform: 'linux', reader: async (...args) => {
        active++; peak = Math.max(peak, active);
        await new Promise(resolve => setImmediate(resolve));
        try { return await read(...args); } finally { active--; }
    } });
    assert.equal(peak, READ_CONCURRENCY);
});

test('bounded reader handles partial reads and closes on success and overflow', async () => {
    for (const [text, limit, overflow] of [['abcde', 5, false], ['abcdef', 5, true]]) {
        let cursor = 0; let closed = false; let calls = 0;
        const fsRef = { async open(filePath, flags) {
            assert.equal(filePath, '/fixture'); assert.equal(flags, 'r');
            return { async read(buffer, offset, length) {
                calls++;
                const bytesRead = Math.min(2, length, text.length - cursor);
                buffer.write(text.slice(cursor, cursor + bytesRead), offset);
                cursor += bytesRead;
                return { bytesRead };
            }, async close() { closed = true; } };
        } };
        if (overflow) await assert.rejects(readBounded('/fixture', limit, fsRef), { code: 'E2BIG' });
        else assert.equal(await readBounded('/fixture', limit, fsRef), text);
        assert.equal(closed, true);
        assert.ok(cursor <= limit + 1);
        assert.ok(calls <= 4);
    }
});
