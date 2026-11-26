const test = require('node:test');
const assert = require('node:assert/strict');

// Only in-memory dependencies: no account, socket, protobuf runtime or data files.
function fixture(t, options = {}) {
  const moduleNames = [
    '../src/config/config', '../src/config/runtime-paths', '../src/utils/network',
    '../src/utils/proto', '../src/utils/utils', '../src/services/json-db',
    '../src/services/friend-pool', '../src/services/invite', '../src/services/friend-pool-read-window',
  ];
  const paths = moduleNames.map(name => require.resolve(name));
  const previous = new Map(paths.map(path => [path, require.cache[path]]));
  t.after(() => {
    for (const [path, cached] of previous) {
      if (cached) require.cache[path] = cached;
      else delete require.cache[path];
    }
  });
  const replace = (index, exports) => {
    const filename = paths[index];
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
  };
  const state = {
    connected: options.connected !== false,
    requests: [], profiles: new Map(), errors: [], closed: [], opened: [], delays: [],
  };
  const codec = {
    create: value => value,
    encode: value => ({ finish: () => Buffer.from(JSON.stringify(value)) }),
    decode: body => JSON.parse(body.toString()),
  };
  replace(0, { CONFIG: {} });
  replace(1, { getShareFilePath: () => { throw new Error('unexpected disk access'); } });
  replace(2, {
    isConnected: () => state.connected,
    sendMsgAsync: async (service, method, body) => {
      const payload = JSON.parse(body.toString());
      const uid = String(payload.host_gid || '');
      state.requests.push({ service, method, uid });
      if (options.send) await options.send(method, uid, state);
      const reply = method === 'GetUserSettings' ? { settings: { visit_by_share_key: 1 } }
        : method === 'Enter' ? { basic: { gid: uid, name: `player-${uid}`, level: 42 } } : {};
      return { body: Buffer.from(JSON.stringify(reply)) };
    },
  });
  replace(3, { types: {
    VisitEnterRequest: codec, VisitEnterReply: codec, VisitLeaveRequest: codec,
    GetUserSettingsRequest: codec, GetUserSettingsReply: codec,
  } });
  replace(4, {
    toLong: value => value, log: () => {}, logWarn: () => {},
    sleep: async ms => {
      state.delays.push(ms);
      if (options.sleep) await options.sleep(state);
    },
  });
  replace(5, {});
  replace(6, {
    updateItemProfile: (uid, profile) => state.profiles.set(uid, profile),
    markProfileError: (...args) => state.errors.push(args),
    markVisitClosed: (...args) => state.closed.push(args),
    markVisitOpen: uid => state.opened.push(uid),
  });
  replace(8, { isAutoReadWindow: () => options.window ? options.window(state) : true });
  delete require.cache[paths[7]];
  return { ...require(paths[7]), state };
}

const items = ['101', '102', '103'].map(uid => ({ uid, shareKey: `key-${uid}` }));
const enters = state => state.requests.filter(request => request.method === 'Enter').map(request => request.uid);
function assertPrefix(result, uids, interrupted) {
  assert.equal(result.total, uids.length);
  assert.equal(result.total, result.ok + result.failed);
  assert.deepEqual(result.results.map(item => item.uid), uids);
  assert.equal(result.interrupted, interrupted);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'IPC result must be serializable');
}

test('auto read outside the window sends nothing while manual read remains available', async t => {
  const ctx = fixture(t, { window: () => false });
  assertPrefix(await ctx.fetchLevelsForItems(items, { autoRead: true }), [], true);
  assert.deepEqual(ctx.state.requests, []);
  assertPrefix(await ctx.fetchLevelsForItems(items), ['101', '102', '103'], false);
});

test('auto read crossing the window boundary keeps completed prefix and stops new targets', async t => {
  const ctx = fixture(t, { window: state => enters(state).length === 0 });
  assertPrefix(await ctx.fetchLevelsForItems(items, { autoRead: true }), ['101'], true);
  assert.deepEqual(enters(ctx.state), ['101']);
  assert.equal(ctx.state.profiles.size, 1);
});

test('initially offline batch performs no settings, Enter, Leave or profile writes', async t => {
  const ctx = fixture(t, { connected: false });
  const result = await ctx.fetchLevelsForItems(items);
  assertPrefix(result, [], true);
  assert.deepEqual(ctx.state.requests, []);
  assert.equal(ctx.state.profiles.size, 0);
  assert.deepEqual(ctx.state.errors, []);
});

test('disconnect during settings stops before the first Enter', async t => {
  const ctx = fixture(t, { send: (method, _uid, state) => {
    if (method === 'GetUserSettings') {
      state.connected = false;
      throw new Error('connection lost');
    }
  } });
  assertPrefix(await ctx.fetchLevelsForItems(items), [], true);
  assert.deepEqual(enters(ctx.state), []);
  assert.deepEqual(ctx.state.errors, []);
});

test('settings session error stops before Enter even while status still says connected', async t => {
  const ctx = fixture(t, { send: method => {
    if (method === 'GetUserSettings') throw Object.assign(new Error('closed'), { code: 'CONNECTION_CLOSED' });
  } });
  assertPrefix(await ctx.fetchLevelsForItems(items), [], true);
  assert.deepEqual(ctx.state.requests.map(request => request.method), ['GetUserSettings']);
  assert.deepEqual(ctx.state.errors, []);
});

test('disconnect during Enter retains earlier success and does not blame the current target', async t => {
  const ctx = fixture(t, { send: (method, uid, state) => {
    if (method === 'Enter' && uid === '102') {
      state.connected = false;
      throw new Error('unexpected transport failure');
    }
  } });
  const result = await ctx.fetchLevelsForItems(items, { delayMs: 0 });
  assertPrefix(result, ['101'], true);
  assert.equal(result.ok, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(enters(ctx.state), ['101', '102']);
  assert.equal(ctx.state.profiles.get('101').level, 42);
  assert.equal(ctx.state.profiles.has('102'), false);
  assert.deepEqual(ctx.state.errors, []);
  assert.deepEqual(ctx.state.closed, []);
});

for (const error of [
  Object.assign(new Error('transport ended'), { code: 'CONNECTION_CLOSED' }),
  Object.assign(new Error('transport reset'), { code: 'ECONNRESET' }),
  Object.assign(new Error('session failed'), { errorType: 'offline' }),
  new Error('会话未连接: Enter'), new Error('会话连接已经释放'),
  new Error('连接未打开: Enter'), new Error('请求已中断: 尚未登录 (Enter)'),
  new Error('socket hang up'), new Error('not connected'),
  new Error('会话宿主连接已关闭'),
  Object.assign(new Error('transport failed'), { errorType: 'network' }),
]) {
  test(`session error fallback interrupts even before connected flag changes: ${error.message}`, async t => {
    const ctx = fixture(t, { send: method => { if (method === 'Enter') throw error; } });
    assertPrefix(await ctx.fetchLevelsForItems(items, { delayMs: 0 }), [], true);
    assert.deepEqual(enters(ctx.state), ['101']);
    assert.deepEqual(ctx.state.errors, []);
    assert.deepEqual(ctx.state.closed, []);
  });
}

test('disconnect immediately after Enter retains success without trying Leave or another target', async t => {
  const ctx = fixture(t, { send: (method, _uid, state) => {
    if (method === 'Enter') state.connected = false;
  } });
  const result = await ctx.fetchLevelsForItems(items, { delayMs: 0 });
  assertPrefix(result, ['101'], true);
  assert.equal(result.ok, 1);
  assert.equal(ctx.state.profiles.get('101').level, 42);
  assert.deepEqual(ctx.state.requests.map(request => request.method), ['GetUserSettings', 'Enter']);
});

test('successful Enter survives a disconnect during Leave, and skips the next delay and target', async t => {
  const ctx = fixture(t, { send: (method, _uid, state) => {
    if (method === 'Leave') {
      state.connected = false;
      throw Object.assign(new Error('connection closed'), { code: 'CONNECTION_CLOSED' });
    }
  } });
  const result = await ctx.fetchLevelsForItems(items);
  assertPrefix(result, ['101'], true);
  assert.equal(result.ok, 1);
  assert.deepEqual(enters(ctx.state), ['101']);
  assert.equal(ctx.state.profiles.get('101').name, 'player-101');
  assert.deepEqual(ctx.state.delays, []);
  assert.deepEqual(ctx.state.errors, []);
});

test('Leave session error stops the batch even while connection status still says online', async t => {
  const ctx = fixture(t, { send: method => {
    if (method === 'Leave') throw Object.assign(new Error('closed'), { code: 'CONNECTION_CLOSED' });
  } });
  const result = await ctx.fetchLevelsForItems(items, { delayMs: 0 });
  assertPrefix(result, ['101'], true);
  assert.equal(result.ok, 1);
  assert.equal(ctx.state.profiles.get('101').level, 42);
  assert.deepEqual(enters(ctx.state), ['101']);
  assert.deepEqual(ctx.state.errors, []);
});

test('ordinary Leave failure preserves success and continues the batch', async t => {
  const ctx = fixture(t, { send: method => {
    if (method === 'Leave') throw new Error('temporary Leave rejection');
  } });
  const result = await ctx.fetchLevelsForItems(items, { delayMs: 0 });
  assertPrefix(result, ['101', '102', '103'], false);
  assert.equal(result.ok, 3);
  assert.deepEqual(ctx.state.errors, []);
});

test('disconnect during pacing stops before another Enter', async t => {
  const ctx = fixture(t, { sleep: state => { state.connected = false; } });
  assertPrefix(await ctx.fetchLevelsForItems(items), ['101'], true);
  assert.deepEqual(enters(ctx.state), ['101']);
  assert.deepEqual(ctx.state.errors, []);
});

test('target failures remain counted and persisted; later successes complete normally', async t => {
  const ctx = fixture(t, { send: (method, uid) => {
    if (method !== 'Enter') return;
    if (uid === '101') throw new Error('share_key 已失效');
    if (uid === '102') throw new Error('code=1002007 未打开拜访好友开关');
  } });
  const result = await ctx.fetchLevelsForItems(items, { delayMs: 0 });
  assertPrefix(result, ['101', '102', '103'], false);
  assert.equal(result.ok, 1);
  assert.equal(result.failed, 2);
  assert.equal(result.visitClosed, 1);
  assert.deepEqual(ctx.state.errors.map(args => args[0]), ['101', '102']);
  assert.deepEqual(ctx.state.closed.map(args => args[0]), ['102']);
  assert.equal(ctx.state.profiles.get('103').level, 42);
});

test('invalid inputs are part of the processed prefix before a session interruption', async t => {
  const ctx = fixture(t, { send: method => {
    if (method === 'Enter') throw Object.assign(new Error('closed'), { code: 'CONNECTION_CLOSED' });
  } });
  const result = await ctx.fetchLevelsForItems([{ uid: '' }, { uid: '100' }, ...items], { delayMs: 0 });
  assertPrefix(result, ['', '100'], true);
  assert.equal(result.failed, 2);
  assert.deepEqual(ctx.state.errors, []);
});

test('empty batch is complete and makes no requests while offline', async t => {
  const ctx = fixture(t, { connected: false });
  assertPrefix(await ctx.fetchLevelsForItems([]), [], false);
  assert.deepEqual(ctx.state.requests, []);
});
