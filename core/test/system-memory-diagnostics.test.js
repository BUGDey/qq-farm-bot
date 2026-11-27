const test = require('node:test');
const assert = require('node:assert/strict');
const { MAX_READ_BYTES, READ_CONCURRENCY, readBounded, collectSystemMemoryDiagnostics: collectDiagnostics } = require('../src/runtime/system-memory-diagnostics');

const CGROUP = '/sys/fs/cgroup/system.slice/farm.service';
const PSI = 'some avg10=2.50 avg60=1.25 avg300=0.50 total=123456\nfull avg10=0.25 avg60=0.10 avg300=0.00 total=789\n';
function collectSystemMemoryDiagnostics(options) {
    return collectDiagnostics({ osRef: { availableParallelism: () => 4 }, ...options });
}

function fixtures() {
    return {
        '/proc/self/status': 'Name: secret-process\nRssAnon: 12 kB\nRssFile: 7 kB\nRssShmem: 2 kB\nVmRSS: 21 kB\nVmSwap: 3 kB\nThreads: 5\n',
        '/proc/self/smaps_rollup': '0000-ffff ---p 0000\nRss: 21 kB\nPss: 17 kB\nPss_Anon: 10 kB\nPrivate_Dirty: 9 kB\nPrivate_Clean: 1 kB\nSwapPss: 2 kB\n',
        '/proc/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 456 kB\nMemFree: 123 kB\nSwapTotal: 20 kB\nSwapFree: 17 kB\n',
        '/proc/pressure/memory': 'some avg10=1.20 avg60=0.30 avg300=0.10 total=123\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=4\n',
        '/proc/loadavg': '1.25 2.50 130.75 3/456 987654321\n',
        '/proc/self/io': 'rchar: 101\nwchar: 202\nsyscr: 3\nsyscw: 4\nread_bytes: 4096\nwrite_bytes: 8192\ncancelled_write_bytes: 512\nsecret_io: 999\n',
        '/proc/pressure/cpu': PSI,
        '/proc/pressure/io': PSI,
        '/proc/self/cgroup': '0::/system.slice/farm.service\n',
        '/proc/self/mountinfo': '30 20 0:28 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.current': '4096\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.max': 'max\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.stat': 'anon 1024\nfile 2048\nkernel 512\npagetables 64\nsock 32\nslab 128\nsecret_stat 999\npgfault 1234\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.swap.current': '256\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.swap.max': 'max\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.events': 'low 0\nhigh 2\nmax 3\noom 4\noom_kill 1\noom_group_kill 0\nsecret_event 999\n',
        '/sys/fs/cgroup/system.slice/farm.service/memory.pressure': 'some avg10=0.20 avg60=0.10 avg300=0.00 total=90\n',
        [`${CGROUP}/cpu.max`]: '150000 100000\n',
        [`${CGROUP}/cpu.stat`]: 'usage_usec 123456\nuser_usec 100000\nsystem_usec 23456\nnr_periods 55\nnr_throttled 7\nthrottled_usec 87654\nsecret_cpu 999\nnr_bursts 2\n',
        [`${CGROUP}/cpu.pressure`]: PSI,
        [`${CGROUP}/io.pressure`]: PSI,
        [`${CGROUP}/pids.current`]: '5\n',
        [`${CGROUP}/pids.max`]: '64\n',
        [`${CGROUP}/io.stat`]: '8:0 rbytes=1024 wbytes=2048 rios=3 wios=4 dbytes=900 dios=8\n253:9 rbytes=4096 wbytes=8192 rios=5 wios=6 secret_device=777\n',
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
    assert.equal(seen.length, 24);
    assert.equal(new Set(seen).size, 24);
    assert.deepEqual([...seen].sort(), Object.keys(fixtures()).sort());
    assert.equal(seen.includes('/proc/self/smaps'), false);
    assert.doesNotMatch(JSON.stringify(result), /secret|system.slice|farm.service|sensitive/);
});

test('numeric cgroup limit and cgroup namespace mount root are resolved', async () => {
    const files = fixtures();
    files['/proc/self/mountinfo'] = '30 20 0:28 /system.slice/farm.service /sys/fs/cgroup rw - cgroup2 cgroup rw\n';
    for (const [filePath, text] of Object.entries(files)) {
        if (filePath.startsWith(`${CGROUP}/`)) files[filePath.replace(CGROUP, '/sys/fs/cgroup')] = text;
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
    assert.equal(result.cgroup.reason, 'cgroup_v1_or_unavailable');
    assert.equal(Object.hasOwn(result.cgroup, 'cpu'), false);
    assert.equal(Object.hasOwn(result.cgroup, 'io'), false);
    assert.equal(Object.hasOwn(result.cgroup, 'pids'), false);
    assert.equal(seen.length, 10);
    assert.ok(seen.every(filePath => filePath.startsWith('/proc/')));
    const unsupported = await collectSystemMemoryDiagnostics({ platform: 'win32', reader: () => assert.fail('must not read'),
        osRef: { get availableParallelism() { assert.fail('must not inspect non-Linux CPUs'); } } });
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
    assert.equal(result.unavailable.length, 10);
    assert.deepEqual(result.unavailable, ['cgroup_membership', 'cgroup_mounts', 'cpu_pressure', 'io_pressure',
        'load_average', 'meminfo', 'memory_pressure', 'process_io', 'process_status', 'smaps_rollup']);
});

test('unrecognized cgroup mount never reads arbitrary paths', async () => {
    const files = fixtures();
    files['/proc/self/mountinfo'] = '30 20 0:28 / /private/mount rw - cgroup2 cgroup rw\n';
    const seen = [];
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files, seen) });
    assert.equal(result.cgroup.supported, false);
    assert.equal(result.partial, true);
    assert.equal(seen.length, 10);
});

test('CPU, throttle, PSI and I/O metrics retain their numeric units without identities', async () => {
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(fixtures()) });
    assert.deepEqual(result.cpu.loadAverage, { oneMinute: 1.25, fiveMinutes: 2.5, fifteenMinutes: 130.75,
        runningTasks: 3, totalTasks: 456 });
    assert.equal(result.cpu.availableParallelism, 4);
    assert.deepEqual(result.cpu.pressure, { some: { avg10: 2.5, avg60: 1.25, avg300: 0.5, totalMicroseconds: 123456 },
        full: { avg10: 0.25, avg60: 0.1, avg300: 0, totalMicroseconds: 789 } });
    assert.deepEqual(result.io.pressure, result.cpu.pressure);
    assert.deepEqual(result.cgroup.cpu.pressure, result.cpu.pressure);
    assert.deepEqual(result.cgroup.io.pressure, result.cpu.pressure);
    assert.deepEqual(result.io.process, { readCharacterBytes: 101, writeCharacterBytes: 202,
        readSyscalls: 3, writeSyscalls: 4, readBytes: 4096, writeBytes: 8192, cancelledWriteBytes: 512 });
    assert.equal(result.cgroup.cpu.quotaMicroseconds, 150000);
    assert.equal(result.cgroup.cpu.periodMicroseconds, 100000);
    assert.equal(result.cgroup.cpu.effectiveCpus, 1.5);
    assert.equal(result.cgroup.cpu.unlimited, false);
    assert.deepEqual(result.cgroup.cpu.stat, { usageMicroseconds: 123456, userMicroseconds: 100000,
        systemMicroseconds: 23456, periods: 55, throttledPeriods: 7, throttledMicroseconds: 87654 });
    assert.deepEqual(result.cgroup.io.stat, { readBytes: 5120, writeBytes: 10240, readOperations: 8, writeOperations: 10 });
    assert.deepEqual(result.cgroup.pids, { current: 5, max: 64, unlimited: false });
    assert.doesNotMatch(JSON.stringify(result), /secret|987654321|8:0|253:9|farm.service|system.slice|sensitive|nr_bursts|dbytes|dios/);
    assert.deepEqual(result.unavailable, []);
});

test('unlimited CPU and PID limits remain null while fractional quotas are preserved', async () => {
    for (const [max, quota, period, effective, unlimited] of [
        ['max 100000', null, 100000, null, true], ['25000 100000', 25000, 100000, 0.25, false],
        ['1 100000', 1, 100000, 0.00001, false], ['200000 100000', 200000, 100000, 2, false],
    ]) {
        const files = fixtures(); files[`${CGROUP}/cpu.max`] = max; files[`${CGROUP}/pids.max`] = 'max\n';
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
        assert.equal(result.cgroup.cpu.quotaMicroseconds, quota);
        assert.equal(result.cgroup.cpu.periodMicroseconds, period);
        assert.equal(result.cgroup.cpu.effectiveCpus, effective);
        assert.equal(result.cgroup.cpu.unlimited, unlimited);
        assert.deepEqual(result.cgroup.pids, { current: 5, max: null, unlimited: true });
        assert.equal(result.partial, false);
    }
});

test('missing CPU and I/O files report fixed labels and never fabricate zero samples', async () => {
    const files = fixtures();
    for (const suffix of ['cpu.max', 'cpu.stat', 'cpu.pressure', 'io.pressure', 'io.stat', 'pids.current', 'pids.max']) {
        delete files[`${CGROUP}/${suffix}`];
    }
    for (const filePath of ['/proc/loadavg', '/proc/self/io', '/proc/pressure/cpu', '/proc/pressure/io']) delete files[filePath];
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.equal(result.partial, true);
    assert.deepEqual(result.unavailable, ['cgroup_cpu_max', 'cgroup_cpu_pressure', 'cgroup_cpu_stat', 'cgroup_io_pressure',
        'cgroup_io_stat', 'cgroup_pids_current', 'cgroup_pids_max', 'cpu_pressure', 'io_pressure', 'load_average', 'process_io']);
    assert.deepEqual(result.cpu, { availableParallelism: 4, loadAverage: {}, pressure: {} });
    assert.deepEqual(result.io, { process: {}, pressure: {} });
    assert.deepEqual(result.cgroup.cpu, { quotaMicroseconds: null, periodMicroseconds: null, effectiveCpus: null,
        unlimited: false, stat: {}, pressure: {} });
    assert.deepEqual(result.cgroup.io, { stat: {}, pressure: {} });
    assert.deepEqual(result.cgroup.pids, { current: null, max: null, unlimited: false });
    assert.equal(result.cgroup.currentBytes, 4096);
    assert.doesNotMatch(JSON.stringify(result), /sensitive/);
});

test('availableParallelism is feature-detected and accepts only positive safe numeric counts', async () => {
    const failure = () => { throw new Error('secret-cpu-error'); };
    for (const availableParallelism of [undefined, failure, () => 0, () => -1, () => 1.5, () => '4',
        () => NaN, () => Infinity, () => Number.MAX_SAFE_INTEGER + 1, () => ({ model: 'secret-cpu-model' })]) {
        const osRef = { availableParallelism, get cpus() { assert.fail('must not enumerate CPU identities'); } };
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(fixtures()), osRef });
        assert.equal(result.cpu.availableParallelism, null);
        assert.deepEqual(result.unavailable, ['cpu_parallelism']);
        assert.equal(result.partial, true);
        assert.doesNotMatch(JSON.stringify(result), /secret-cpu/);
    }
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(fixtures()),
        osRef: { availableParallelism: () => 1 } });
    assert.equal(result.cpu.availableParallelism, 1);
    assert.equal(result.partial, false);
});

test('malformed quotas reject zero periods, unsafe integers, extra tokens and arbitrary strings', async () => {
    for (const value of ['0 100000', '100000 0', '-1 100000', 'max 0', '150000 100000 extra',
        '9007199254740992 1', '1 9007199254740992', '1e5 100000', 'secret-quota', 'max', '']) {
        const files = fixtures(); files[`${CGROUP}/cpu.max`] = value;
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
        assert.deepEqual(result.unavailable, ['cgroup_cpu_max']);
        assert.equal(result.partial, true);
        assert.equal(result.cgroup.cpu.quotaMicroseconds, null);
        assert.equal(result.cgroup.cpu.periodMicroseconds, null);
        assert.equal(result.cgroup.cpu.effectiveCpus, null);
        assert.equal(result.cgroup.cpu.unlimited, false);
        assert.doesNotMatch(JSON.stringify(result), /secret-quota/);
    }
});

test('malformed load averages do not leak PID or accept unsafe task counts', async () => {
    for (const value of ['1 2 3 5/4 987654321', '1 2 3 1/0 987654321', '-1 2 3 1/4 987654321',
        '1 2 3 1/9007199254740992 987654321', '1e300 2 3 1/4 987654321', '1 2 3 1/4 secret-pid',
        '1 2 3 1/4 987654321\nsecret-load']) {
        const files = fixtures(); files['/proc/loadavg'] = value;
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
        assert.deepEqual(result.cpu.loadAverage, {});
        assert.deepEqual(result.unavailable, ['load_average']);
        assert.equal(result.partial, true);
        assert.doesNotMatch(JSON.stringify(result), /987654321|secret/);
    }
});

test('PSI restricts fields, percentages and total microseconds on every added pressure file', async () => {
    const pressureFiles = ['/proc/pressure/cpu', '/proc/pressure/io', `${CGROUP}/cpu.pressure`, `${CGROUP}/io.pressure`];
    for (const value of ['some avg10=100.01 avg60=0 avg300=0 total=1\nfull avg10=-1 avg60=0 avg300=0 total=2\n',
        'some avg10=1 avg60=2 avg300=3 total=9007199254740992\n',
        'some avg10=1 avg60=2 avg300=3 total=1 secret=1\n', 'secret-pressure']) {
        const files = fixtures(); for (const filePath of pressureFiles) files[filePath] = value;
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
        assert.deepEqual(result.unavailable, ['cgroup_cpu_pressure', 'cgroup_io_pressure', 'cpu_pressure', 'io_pressure']);
        for (const pressure of [result.cpu.pressure, result.io.pressure, result.cgroup.cpu.pressure, result.cgroup.io.pressure]) {
            assert.deepEqual(pressure, {});
        }
        assert.doesNotMatch(JSON.stringify(result), /secret-pressure/);
    }
});

test('CPU PSI allows kernels with only some, while absent full I/O pressure remains partial', async () => {
    const files = fixtures();
    files['/proc/pressure/cpu'] = 'some avg10=0 avg60=0 avg300=0 total=0\n';
    files['/proc/pressure/io'] = files['/proc/pressure/cpu'];
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.deepEqual(result.cpu.pressure.some, { avg10: 0, avg60: 0, avg300: 0, totalMicroseconds: 0 });
    assert.deepEqual(result.unavailable, ['io_pressure']);
});

test('counter parsing ignores unknown keys and unsafe values without hiding incomplete samples', async () => {
    const files = fixtures();
    files['/proc/self/io'] = 'rchar: 10\nwchar: 9007199254740992\nsyscr: -1\nsyscw: secret-count\nsecret_field: 999\nconstructor: 1\n__proto__: 2\n';
    files[`${CGROUP}/cpu.stat`] = 'usage_usec 9007199254740992\nuser_usec 0\nsystem_usec 12\nnr_periods -1\nnr_throttled 2\nthrottled_usec 1.5\nconstructor 2\nsecret_stat 5\n';
    files['/proc/self/status'] += 'constructor: 5\n__proto__: 7\n';
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.deepEqual(result.io.process, { readCharacterBytes: 10 });
    assert.deepEqual(result.cgroup.cpu.stat, { userMicroseconds: 0, systemMicroseconds: 12, throttledPeriods: 2 });
    assert.deepEqual(result.unavailable, ['cgroup_cpu_stat', 'process_io']);
    assert.equal(result.process.rssBytes, 21 * 1024);
    assert.doesNotMatch(JSON.stringify(result), /secret|constructor|__proto__/);
});

test('I/O aggregates drop incomplete, duplicate and overflowing counters across all devices', async () => {
    for (const secondDevice of [
        '253:9 rbytes=9007199254740991 wbytes=2 rios=3 wios=4',
        '253:9 rbytes=secret wbytes=2 rios=3 wios=4',
        '253:9 wbytes=2 rios=3 wios=4',
        '253:9 rbytes=1 rbytes=2 wbytes=2 rios=3 wios=4',
    ]) {
        const files = fixtures(); files[`${CGROUP}/io.stat`] = `8:0 rbytes=1 wbytes=1 rios=1 wios=1\n${secondDevice}\n`;
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
        assert.deepEqual(result.cgroup.io.stat, { writeBytes: 3, readOperations: 4, writeOperations: 5 });
        assert.deepEqual(result.unavailable, ['cgroup_io_stat']);
        assert.equal(result.partial, true);
        assert.doesNotMatch(JSON.stringify(result), /253:9|8:0|secret/);
    }
    for (const value of ['', 'secret-device rbytes=1 wbytes=2 rios=3 wios=4',
        '8:0 rbytes=1 wbytes=2 rios=3 wios=4\nsecret-device rbytes=5']) {
        const files = fixtures(); files[`${CGROUP}/io.stat`] = value;
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
        assert.deepEqual(result.cgroup.io.stat, {});
        assert.deepEqual(result.unavailable, ['cgroup_io_stat']);
    }
});

test('duplicate process/CPU counters and devices never produce ambiguous or double-counted samples', async () => {
    for (const duplicate of ['1', '-1', '1 extra', '']) {
        const files = fixtures(); files['/proc/self/io'] += `read_bytes: ${duplicate}\n`;
        files[`${CGROUP}/cpu.stat`] += `nr_throttled ${duplicate}\n`;
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
        assert.equal(Object.hasOwn(result.io.process, 'readBytes'), false);
        assert.equal(Object.hasOwn(result.cgroup.cpu.stat, 'throttledPeriods'), false);
        assert.equal(result.io.process.writeBytes, 8192);
        assert.deepEqual(result.unavailable, ['cgroup_cpu_stat', 'process_io']);
    }
    const files = fixtures(); files[`${CGROUP}/io.stat`] += '8:0 rbytes=1 wbytes=1 rios=1 wios=1\n';
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.deepEqual(result.cgroup.io.stat, {});
    assert.deepEqual(result.unavailable, ['cgroup_io_stat']);
});

test('valid zero counters and PID limits are distinct from malformed or missing values', async () => {
    const files = fixtures();
    files[`${CGROUP}/pids.current`] = '0'; files[`${CGROUP}/pids.max`] = '0';
    files[`${CGROUP}/io.stat`] = '8:0 rbytes=0 wbytes=0 rios=0 wios=0\n';
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.deepEqual(result.cgroup.pids, { current: 0, max: 0, unlimited: false });
    assert.deepEqual(result.cgroup.io.stat, { readBytes: 0, writeBytes: 0, readOperations: 0, writeOperations: 0 });
    assert.equal(result.partial, false);
    files[`${CGROUP}/pids.current`] = '9007199254740992'; files[`${CGROUP}/pids.max`] = 'secret-pids';
    const malformed = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
    assert.deepEqual(malformed.cgroup.pids, { current: null, max: null, unlimited: false });
    assert.deepEqual(malformed.unavailable, ['cgroup_pids_current', 'cgroup_pids_max']);
    assert.doesNotMatch(JSON.stringify(malformed), /secret-pids/);
});

test('every added diagnostic file is bounded and an oversized file degrades independently', async () => {
    const addedFiles = { '/proc/loadavg': 'load_average', '/proc/self/io': 'process_io',
        '/proc/pressure/cpu': 'cpu_pressure', '/proc/pressure/io': 'io_pressure',
        [`${CGROUP}/cpu.max`]: 'cgroup_cpu_max', [`${CGROUP}/cpu.stat`]: 'cgroup_cpu_stat',
        [`${CGROUP}/cpu.pressure`]: 'cgroup_cpu_pressure', [`${CGROUP}/io.pressure`]: 'cgroup_io_pressure',
        [`${CGROUP}/io.stat`]: 'cgroup_io_stat', [`${CGROUP}/pids.current`]: 'cgroup_pids_current',
        [`${CGROUP}/pids.max`]: 'cgroup_pids_max' };
    for (const [filePath, label] of Object.entries(addedFiles)) {
        const files = fixtures(); files[filePath] = 'secret-overflow'.repeat(MAX_READ_BYTES);
        const seen = [];
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files, seen) });
        assert.deepEqual(result.unavailable, [label]);
        assert.equal(result.partial, true);
        assert.equal(seen.length, 24);
        assert.equal(result.cgroup.currentBytes, 4096);
        assert.doesNotMatch(JSON.stringify(result), /secret-overflow/);
    }
});

test('reader results enforce byte limits and reject non-text without exposing payloads', async () => {
    const oversized = '密'.repeat(Math.ceil(MAX_READ_BYTES / 3));
    assert.ok(oversized.length < MAX_READ_BYTES);
    assert.ok(Buffer.byteLength(oversized) > MAX_READ_BYTES);
    for (const value of [oversized, null, undefined, 123, Buffer.from('secret-buffer'), { secret: 'raw-content' }]) {
        const files = fixtures(); files['/proc/self/io'] = value;
        const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files) });
        assert.deepEqual(result.io.process, {});
        assert.deepEqual(result.unavailable, ['process_io']);
        assert.doesNotMatch(JSON.stringify(result), /密|secret-buffer|raw-content/);
    }
});

test('cgroup namespace roots constrain CPU and I/O reads to the conventional mount', async () => {
    const files = fixtures(); files['/proc/self/cgroup'] = '0::/namespace/child\n';
    files['/proc/self/mountinfo'] = '30 20 0:28 /namespace /sys/fs/cgroup rw - cgroup2 cgroup rw\n';
    for (const [filePath, text] of Object.entries(files)) {
        if (filePath.startsWith(`${CGROUP}/`)) files[filePath.replace(CGROUP, '/sys/fs/cgroup/child')] = text;
    }
    const seen = [];
    const result = await collectSystemMemoryDiagnostics({ platform: 'linux', reader: readerFor(files, seen) });
    assert.equal(result.partial, false);
    assert.equal(result.cgroup.cpu.effectiveCpus, 1.5);
    assert.equal(seen.length, 24);
    assert.ok(seen.filter(filePath => filePath.startsWith('/sys/')).every(filePath => filePath.startsWith('/sys/fs/cgroup/child/')));
    assert.doesNotMatch(JSON.stringify(result), /namespace|child|farm.service/);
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
