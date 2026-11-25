const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const proto = require('../src/utils/proto');
const network = require('../src/utils/network');

const SHARE_PATH = require.resolve('../src/services/share');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'share-auto-'));
const originalDataDir = process.env.FARM_DATA_DIR;

process.env.FARM_DATA_DIR = DATA_DIR;

let share = null;

function clearState() {
  const file = path.join(DATA_DIR, 'share-claim-daily.json');
  if (fs.existsSync(file)) fs.rmSync(file, { force: true });
}

function encodeReply(typeName, payload) {
  const type = proto.types[typeName];
  return type.encode(type.create(payload)).finish();
}

function makeClaimableStub(calls, { claimError = null, items = [{ id: '80021', count: '5' }] } = {}) {
  return async (service, method, body) => {
    calls.push({ service, method, body });
    if (method === 'CheckCanShare') {
      return { body: encodeReply('CheckCanShareReply', { can_share: true }) };
    }
    if (method === 'ReportShare') {
      // 对齐参考项目：每日礼包上报固定 field_1=1/field_4=42
      const req = proto.types.ReportShareRequest.decode(body);
      calls[calls.length - 1].report = { field_1: req.field_1, field_4: req.field_4 };
      return { body: encodeReply('ReportShareReply', {}) };
    }
    if (method === 'ClaimShareReward') {
      if (claimError) throw claimError;
      const req = proto.types.ClaimShareRewardRequest.decode(body);
      calls[calls.length - 1].claimField1 = req.field_1;
      return { body: encodeReply('ClaimShareRewardReply', { items }) };
    }
    throw new Error(`unexpected method: ${method}`);
  };
}

async function setup(stub) {
  await proto.loadProto();
  network.sendMsgAsync = stub;
  delete require.cache[SHARE_PATH];
  share = require(SHARE_PATH);
  return share;
}

function teardown() {
  delete require.cache[SHARE_PATH];
  share = null;
}

test('可领取时：CheckCanShare→ReportShare(1/42)→ClaimShareReward，回包 items 即到账', async () => {
  clearState();
  const calls = [];
  const originalRole = process.env.FARM_NETWORK_ROLE;
  process.env.FARM_NETWORK_ROLE = '';
  try {
    const svc = await setup(makeClaimableStub(calls));
    const ok = await svc.claimDailyShareRewardIfAvailable({ share_claim_daily: true });
    assert.equal(ok, true);
    assert.deepEqual(calls.map(c => c.method), ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
    assert.deepEqual(calls[1].report, { field_1: 1, field_4: 42 });
    assert.equal(calls[2].claimField1, true);
    assert.equal(svc.getShareDailyState().claimDoneToday, true);

    const before = calls.length;
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.equal(calls.length, before);
    const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'share-claim-daily.json'), 'utf8'));
    assert.ok(saved.default, '今日完成日期应写入 json-db');
  } finally {
    if (originalRole === undefined) delete process.env.FARM_NETWORK_ROLE;
    else process.env.FARM_NETWORK_ROLE = originalRole;
    teardown();
  }
});

test('已领取（code=1009001）：视为今日完成并持久化，不重复领取', async () => {
  clearState();
  const calls = [];
  const err = new Error('gamepb.sharepb.ShareService.ClaimShareReward 错误: code=1009001 今日已领取');
  try {
    const svc = await setup(makeClaimableStub(calls, { claimError: err }));
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.deepEqual(calls.map(c => c.method), ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
    assert.equal(svc.getShareDailyState().claimDoneToday, true);

    const before = calls.length;
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.equal(calls.length, before, '已领取后不得再次提交领取');
  } finally {
    teardown();
  }
});

test('开关关闭：不发出任何 RPC', async () => {
  clearState();
  const calls = [];
  try {
    const svc = await setup(makeClaimableStub(calls));
    assert.equal(await svc.claimDailyShareRewardIfAvailable({ share_claim_daily: false }), false);
    assert.equal(calls.length, 0);
    assert.equal(svc.getShareDailyState().claimDoneToday, false);
  } finally {
    teardown();
  }
});

test('无可分享入口：只查一次，不报不上报不领取', async () => {
  clearState();
  const calls = [];
  try {
    await proto.loadProto();
    network.sendMsgAsync = async (service, method) => {
      calls.push({ service, method });
      if (method === 'CheckCanShare') {
        return { body: encodeReply('CheckCanShareReply', { can_share: false }) };
      }
      throw new Error(`unexpected method: ${method}`);
    };
    delete require.cache[SHARE_PATH];
    const svc = require(SHARE_PATH);
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.deepEqual(calls.map(c => c.method), ['CheckCanShare']);
    assert.equal(svc.getShareDailyState().claimDoneToday, false);
  } finally {
    teardown();
  }
});

test('reportActivityShare 使用自定义场景号（青梅酿 11/215）', async () => {
  const calls = [];
  try {
    const svc = await setup(makeClaimableStub(calls));
    await svc.reportActivityShare(11, 215);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'ReportShare');
    assert.deepEqual(calls[0].report, { field_1: 11, field_4: 215 });
  } finally {
    teardown();
  }
});

test.after(() => {
  if (originalDataDir === undefined) delete process.env.FARM_DATA_DIR;
  else process.env.FARM_DATA_DIR = originalDataDir;
  try { fs.rmSync(DATA_DIR, { recursive: true, force: true }); } catch { }
});
