const assert = require('node:assert/strict');
const test = require('node:test');
const { registerAdminLogRoutes } = require('../src/controllers/admin-log-routes');

function fixture(provider, requireAdminRole = (req, res, next) => next()) {
    const routes = new Map();
    registerAdminLogRoutes({
        app: { get: (path, ...handlers) => routes.set(path, handlers), post: (path, ...handlers) => routes.set(path, handlers) },
        provider,
        requireAdminRole,
    });
    const res = {
        statusCode: 200, headers: {},
        status(code) { this.statusCode = code; return this; },
        setHeader(name, value) { this.headers[name] = value; },
        json(body) { this.body = body; return this; },
    };
    return { routes, res };
}

const path = '/api/admin/diagnostics/memory';

test('summary explicitly requests one-sample report while default export remains full', async () => {
    const calls = [];
    const full = { samples: [{ sampledAt: 1 }, { sampledAt: 2 }], sampleCount: 2, analysis: { findings: [] } };
    const summary = { ...full, samples: [full.samples[1]], analysis: null };
    const { routes, res } = fixture({ getMemoryDiagnostics(...args) {
        calls.push(args);
        return args[0]?.summary ? summary : full;
    } });
    await routes.get(path)[1]({ query: { summary: '1' } }, res);
    assert.deepEqual(calls[0], [{ summary: true }]);
    assert.deepEqual(res.body, { ok: true, data: summary });
    assert.equal(res.headers['Cache-Control'], 'no-store');
    for (const query of [undefined, {}, { summary: '0' }, { summary: 'true' }]) {
        await routes.get(path)[1]({ query }, res);
        assert.deepEqual(calls.at(-1), []);
        assert.deepEqual(res.body, { ok: true, data: full });
    }
});

test('report provider errors become bounded JSON failures, including rejected promises', async () => {
    for (const getMemoryDiagnostics of [() => { throw new Error('private internals'); }, async () => { throw new Error('private internals'); }]) {
        const { routes, res } = fixture({ getMemoryDiagnostics });
        await routes.get(path)[1]({ query: { summary: '1' } }, res);
        assert.equal(res.statusCode, 503);
        assert.deepEqual(res.body, { ok: false, error: '读取内存诊断失败，请稍后重试' });
        assert.equal(res.headers['Cache-Control'], 'no-store');
    }
});

test('diagnostics fail closed without an admin guard and do not call the provider', () => {
    const { routes, res } = fixture({ getMemoryDiagnostics() { assert.fail('unauthorized provider access'); } }, null);
    for (const endpoint of [path, `${path}/sample`]) {
        routes.get(endpoint)[0]({}, res);
        assert.equal(res.statusCode, 403);
        assert.equal(res.body.ok, false);
    }
});

test('missing diagnostics providers return service-unavailable responses', async () => {
    const { routes, res } = fixture({});
    for (const endpoint of [path, `${path}/sample`]) {
        await routes.get(endpoint)[1]({}, res);
        assert.equal(res.statusCode, 503);
        assert.deepEqual(res.body, { ok: false, error: '内存诊断尚未就绪' });
    }
});

test('sampling awaits a successful provider sample and reports collection errors separately', async () => {
    const snapshot = { sampledAt: 3, partial: true };
    const { routes, res } = fixture({ sampleMemoryDiagnostics: async () => snapshot });
    await routes.get(`${path}/sample`)[1]({}, res);
    assert.deepEqual(res.body, { ok: true, data: snapshot });
    assert.equal(res.headers['Cache-Control'], 'no-store');
    const failed = fixture({ sampleMemoryDiagnostics: async () => { throw new Error('private internals'); } });
    await failed.routes.get(`${path}/sample`)[1]({}, failed.res);
    assert.equal(failed.res.statusCode, 503);
    assert.deepEqual(failed.res.body, { ok: false, error: '内存采样失败，请稍后重试' });
});
