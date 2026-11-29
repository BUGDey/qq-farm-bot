const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const proto = require('../src/utils/proto');
const network = require('../src/utils/network');
const utils = require('../src/utils/utils');

const SHARE_PATH = require.resolve('../src/services/share');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'share-auto-'));
const STATE_FILE = path.join(DATA_DIR, 'share-claim-daily.json');
const ACCOUNT_ID = 'offline-farm-ranch';
const CLAIM_KEY = `${Buffer.from(ACCOUNT_ID).toString('hex')}:ranch-share-102-v2`;
const originalEnv = Object.fromEntries(['FARM_DATA_DIR', 'FARM_ACCOUNT_ID', 'FARM_NETWORK_ROLE']
  .map(key => [key, process.env[key]]));
const originalSendMsgAsync = network.sendMsgAsync;
const originalLog = utils.log;

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function readState() {
  return fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
}

function encodeReply(typeName, payload) {
  const type = proto.types[typeName];
  return type.encode(type.create(payload)).finish();
}

// Real protobuf types are used on both sides of this offline network boundary.
// Inspect the int64 first field before choosing a reply: farm bool 1 and ranch 102
// intentionally share a service/method name but must never share a daily flow.
function makeStub(calls, {
  canShare = true,
  farmItems = [{ id: '1001', count: '5' }],
  ranchRewards = [{ id: '80021', count: '5' }],
  farmError = null,
  ranchError = null,
} = {}) {
  return async (service, method, body) => {
    assert.equal(service, 'gamepb.sharepb.ShareService');
    const call = { service, method, body: Buffer.from(body) };
    calls.push(call);
    if (method === 'CheckCanShare') {
      return { body: encodeReply('CheckCanShareReply', { can_share: canShare }) };
    }
    if (method === 'ReportShare') {
      const req = proto.types.RanchReportShareRequest.decode(body);
      call.shareId = Number(req.share_id);
      call.docId = Number(req.doc_id);
      if (call.shareId === 102) {
        return { body: encodeReply('RanchReportShareReply', {
          share_infos: { 102: { share_count: '1', is_claimed: false } },
        }) };
      }
      const farm = proto.types.ReportShareRequest.decode(body);
      call.report = { field_1: farm.field_1, field_4: farm.field_4 };
      return { body: encodeReply('ReportShareReply', {}) };
    }
    if (method === 'ClaimShareReward') {
      call.shareId = Number(proto.types.RanchClaimShareRewardRequest.decode(body).share_id);
      if (call.shareId === 102) {
        if (ranchError) throw ranchError;
        return { body: encodeReply('RanchClaimShareRewardReply', { rewards: ranchRewards }) };
      }
      assert.equal(call.shareId, 1, 'farm Claim must retain the legacy bool=true wire value');
      if (farmError) throw farmError;
      return { body: encodeReply('ClaimShareRewardReply', { items: farmItems }) };
    }
    throw new Error(`unexpected method: ${method}`);
  };
}

function setup(stub) {
  network.sendMsgAsync = stub;
  utils.log = () => {};
  delete require.cache[SHARE_PATH];
  return require(SHARE_PATH);
}

function assertSeparateFlows(calls) {
  assert.equal(calls.filter(call => call.method === 'CheckCanShare').length, 2);
  for (const method of ['ReportShare', 'ClaimShareReward']) {
    assert.deepEqual(calls.filter(call => call.method === method).map(call => call.shareId).sort((a, b) => a - b), [1, 102]);
  }
  assert.equal(calls.length, 6);
  assert.deepEqual(calls.find(call => call.method === 'ReportShare' && call.shareId === 1).report,
    { field_1: 1, field_4: 42 });
  assert.deepEqual(calls.find(call => call.method === 'ClaimShareReward' && call.shareId === 1).body,
    Buffer.from([0x08, 0x01]));
  assert.deepEqual(calls.find(call => call.method === 'ClaimShareReward' && call.shareId === 102).body,
    Buffer.from([0x08, 0x66]));
}

test.before(async () => {
  await proto.loadProto();
});

test.beforeEach(() => {
  process.env.FARM_DATA_DIR = DATA_DIR;
  process.env.FARM_ACCOUNT_ID = ACCOUNT_ID;
  process.env.FARM_NETWORK_ROLE = '';
  fs.rmSync(STATE_FILE, { force: true });
});

test.afterEach(() => {
  delete require.cache[SHARE_PATH];
  network.sendMsgAsync = originalSendMsgAsync;
  utils.log = originalLog;
});

test('农场每日礼包保留1/42与bool领取链，只完成农场状态', async () => {
  const calls = [];
  const svc = setup(makeStub(calls));
  assert.equal(await svc.performDailyShare(), true);
  assert.deepEqual(calls.map(call => call.method), ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
  assert.deepEqual(calls[1].report, { field_1: 1, field_4: 42 });
  assert.deepEqual(calls[2].body, Buffer.from([0x08, 0x01]));
  assert.equal(svc.getShareDailyState().doneToday, true);
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
  assert.deepEqual(readState(), {});
  assert.equal(await svc.performDailyShare(), false);
  assert.equal(calls.length, 3);
});

test('农场空奖励不完成，冷却期内不重复RPC', async () => {
  const calls = [];
  const svc = setup(makeStub(calls, { farmItems: [] }));
  assert.equal(await svc.performDailyShare(), false);
  assert.equal(await svc.performDailyShare(), false);
  assert.equal(calls.length, 3);
  assert.equal(svc.getShareDailyState().doneToday, false);
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
});

for (const first of ['performDailyShare', 'claimDailyShareRewardIfAvailable']) {
  const second = first === 'performDailyShare' ? 'claimDailyShareRewardIfAvailable' : 'performDailyShare';
  test(`顺序调用（${first}先）：农场与牧场各执行一整条独立RPC链`, async () => {
    const calls = [];
    const svc = setup(makeStub(calls));
    assert.equal(await svc[first](), true);
    assert.equal(svc.getShareDailyState().doneToday, first === 'performDailyShare');
    assert.equal(svc.getShareDailyState().claimDoneToday, first === 'claimDailyShareRewardIfAvailable');
    assert.equal(await svc[second](), true);
    assertSeparateFlows(calls);
    assert.equal(svc.getShareDailyState().doneToday, true);
    assert.equal(svc.getShareDailyState().claimDoneToday, true);
    assert.deepEqual(readState(), { [CLAIM_KEY]: today() });
    assert.equal(await svc.performDailyShare(), false);
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.equal(calls.length, 6);
  });

  test(`并发调用（${first}先）：两入口不共享inflight或吞掉另一条链`, async () => {
    const calls = [];
    let releaseCheck;
    const gate = new Promise(resolve => { releaseCheck = resolve; });
    const stub = makeStub(calls);
    const svc = setup(async (...args) => {
      const response = await stub(...args);
      if (args[1] === 'CheckCanShare') await gate;
      return response;
    });
    const pending = [svc[first](), svc[second]()];
    try {
      assert.deepEqual(calls.map(call => call.method), ['CheckCanShare', 'CheckCanShare']);
    } finally {
      releaseCheck();
    }
    assert.deepEqual(await Promise.all(pending), [true, true]);
    assertSeparateFlows(calls);
    assert.equal(svc.getShareDailyState().doneToday, true);
    assert.equal(svc.getShareDailyState().claimDoneToday, true);
  });
}

test('农场自身并发仍合并为一条礼包链', async () => {
  const calls = [];
  const svc = setup(makeStub(calls));
  assert.deepEqual(await Promise.all([svc.performDailyShare(), svc.performDailyShare()]), [true, true]);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].shareId, 1);
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
});

test('农场即使返回罐头5，也不能充当牧场本次奖励证据', async () => {
  const calls = [];
  const svc = setup(makeStub(calls, {
    farmItems: [{ id: '80021', count: '5' }],
    ranchRewards: [{ id: '1001', count: '5' }],
  }));
  assert.equal(await svc.performDailyShare(), true);
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  assertSeparateFlows(calls);
  assert.equal(svc.getShareDailyState().doneToday, true);
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
  assert.deepEqual(readState(), {});
});

test('农场已领取错误不确认牧场；牧场相同错误也不能写入102状态', async () => {
  const calls = [];
  const error = new Error('ClaimShareReward 错误: code=1009001 今日已领取');
  const svc = setup(makeStub(calls, { farmError: error, ranchError: error }));
  assert.equal(await svc.performDailyShare(), false);
  assert.equal(svc.getShareDailyState().doneToday, true);
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  assertSeparateFlows(calls);
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
  assert.deepEqual(readState(), {});
});

for (const unavailable of ['performDailyShare', 'claimDailyShareRewardIfAvailable']) {
  test(`${unavailable}暂无入口的冷却不阻止另一个入口执行`, async () => {
    const calls = [];
    let checkCount = 0;
    const stub = makeStub(calls);
    const svc = setup(async (...args) => {
      const response = await stub(...args);
      if (args[1] === 'CheckCanShare' && ++checkCount === 1) {
        return { body: encodeReply('CheckCanShareReply', { can_share: false }) };
      }
      return response;
    });
    const available = unavailable === 'performDailyShare' ? 'claimDailyShareRewardIfAvailable' : 'performDailyShare';
    assert.equal(await svc[unavailable](), false);
    assert.equal(await svc[available](), true);
    assert.equal(await svc[unavailable](), false);
    assert.equal(checkCount, 2);
    assert.equal(calls.length, 4);
    assert.equal(svc.getShareDailyState().doneToday, available === 'performDailyShare');
    assert.equal(svc.getShareDailyState().claimDoneToday, available === 'claimDailyShareRewardIfAvailable');
  });
}

test('活动11/215与28/2017保留旧上报编码，且不占用任何每日链', async () => {
  const calls = [];
  const svc = setup(makeStub(calls));
  for (const [source, scene] of [[11, 215], [28, 2017]]) {
    await svc.reportActivityShare(source, scene);
    const call = calls.at(-1);
    assert.equal(call.method, 'ReportShare');
    assert.deepEqual(call.report, { field_1: source, field_4: scene });
    assert.deepEqual(call.body, Buffer.from(source === 11 ? [0x08, 0x0b, 0x20, 0xd7, 0x01] : [0x08, 0x1c, 0x20, 0xe1, 0x0f]));
  }
  assert.equal(svc.getShareDailyState().doneToday, false);
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
  assert.equal(await svc.performDailyShare(), true);
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  assertSeparateFlows(calls.slice(2));
  await svc.reportActivityShare(28, 2017);
  assert.deepEqual(calls.at(-1).report, { field_1: 28, field_4: 2017 });
  assert.equal(calls.length, 9);
});

test('仅牧场102三次RPC携带托管场景提示，农场与活动保持默认', async () => {
  const calls = [];
  const observed = [];
  const stub = makeStub(calls);
  const svc = setup(async (...args) => {
    observed.push({ method: args[1], scene: args[4]?.scene });
    return stub(...args);
  });
  assert.equal(await svc.performDailyShare(), true);
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  await svc.reportActivityShare(28, 2017);
  assert.deepEqual(observed, [
    { method: 'CheckCanShare', scene: undefined },
    { method: 'ReportShare', scene: undefined },
    { method: 'ClaimShareReward', scene: undefined },
    { method: 'CheckCanShare', scene: 'ranch' },
    { method: 'ReportShare', scene: 'ranch' },
    { method: 'ClaimShareReward', scene: 'ranch' },
    { method: 'ReportShare', scene: undefined },
  ]);
});

test('真实场景执行器：农场默认farm，牧场102的三个RPC整链位于ranch', async () => {
  const sessionModule = require('../src/services/ranch-session');
  const originalSession = sessionModule.ranchSession;
  const session = sessionModule.createRanchSession({
    minDwellMs: 0, maxWaitMs: 0, queueTimeoutMs: 0, diagnostics: null,
  });
  const transitions = [];
  const observed = [];
  const calls = [];
  session.adoptScene('farm');
  session.configure({ transition: async target => { transitions.push(target); } });
  sessionModule.ranchSession = session;
  try {
    const stub = makeStub(calls);
    const svc = setup((service, method, body) => session.run(service, method, () => {
      const snapshot = session.snapshot();
      observed.push({ method, scene: snapshot.scene, lease: snapshot.activeScene });
      return stub(service, method, body);
    }));
    assert.equal(await svc.performDailyShare(), true);
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
    assert.deepEqual(observed, [
      { method: 'CheckCanShare', scene: 'farm', lease: 'farm' },
      { method: 'ReportShare', scene: 'farm', lease: 'farm' },
      { method: 'ClaimShareReward', scene: 'farm', lease: 'farm' },
      { method: 'CheckCanShare', scene: 'ranch', lease: 'ranch' },
      { method: 'ReportShare', scene: 'ranch', lease: 'ranch' },
      { method: 'ClaimShareReward', scene: 'ranch', lease: 'ranch' },
    ]);
    assert.deepEqual(transitions, ['ranch']);
    assertSeparateFlows(calls);
    assert.equal(session.snapshot().queued, 0);
    assert.equal(session.snapshot().activeScene, null);
  } finally {
    sessionModule.ranchSession = originalSession;
    session.reset();
    delete require.cache[SHARE_PATH];
  }
});

test.after(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
