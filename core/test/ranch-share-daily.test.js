const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const proto = require('../src/utils/proto');
const network = require('../src/utils/network');
const utils = require('../src/utils/utils');

const SHARE_PATH = require.resolve('../src/services/share');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ranch-share-daily-'));
const STATE_FILE = path.join(DATA_DIR, 'share-claim-daily.json');
const ACCOUNT_ID = 'offline:牧场/account';
const COOLDOWN_MS = 10 * 60 * 1000;
const NativeDate = globalThis.Date;
const originalSendMsgAsync = network.sendMsgAsync;
const originalLog = utils.log;
const originalEnv = Object.fromEntries(['FARM_DATA_DIR', 'FARM_ACCOUNT_ID', 'FARM_NETWORK_ROLE']
  .map(key => [key, process.env[key]]));
let now;
const logs = [];

class FakeDate extends NativeDate {
  constructor(...args) {
    super(...(args.length ? args : [now]));
  }
  static now() { return now; }
}

function dateKey(value = now) {
  const date = new NativeDate(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function claimKey(account = process.env.FARM_ACCOUNT_ID) {
  return `${Buffer.from(String(account || 'default').trim() || 'default', 'utf8').toString('hex')}:ranch-share-102-v2`;
}

function readState() {
  return fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
}

function encode(typeName, payload) {
  const type = proto.types[typeName];
  return type.encode(type.create(payload)).finish();
}

function methods(calls) { return calls.map(call => call.method); }

function setup(stub) {
  network.sendMsgAsync = stub;
  utils.log = (...args) => logs.push(args);
  delete require.cache[SHARE_PATH];
  return require(SHARE_PATH);
}

function makeStub(calls, {
  canShare = true,
  report = { share_infos: { 102: { share_count: '1', is_claimed: false } } },
  claim = { rewards: [{ id: '80021', count: '5' }] },
  failAt = '',
  error = new Error('offline fixture timeout'),
  reportBody = null,
  claimBody = null,
} = {}) {
  return async (service, method, body) => {
    assert.equal(service, 'gamepb.sharepb.ShareService');
    calls.push({ service, method, body: Buffer.from(body) });
    if (method === failAt) throw error;
    if (method === 'CheckCanShare') return { body: encode('CheckCanShareReply', { can_share: canShare }) };
    if (method === 'ReportShare') return { body: reportBody || encode('RanchReportShareReply', report) };
    if (method === 'ClaimShareReward') return { body: claimBody || encode('RanchClaimShareRewardReply', claim) };
    throw new Error(`unexpected method: ${method}`);
  };
}

function assertNotClaimed(svc) {
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
  assert.equal(svc.getShareDailyState().doneToday, false);
  assert.equal(svc.getShareDailyState().lastClaimAt, 0);
  assert.deepEqual(readState(), {});
}

// protobufjs keeps decoded int64 map keys as 8-byte Long hashes. Normalize only
// for fixture inspection; service-level tests below pass the untouched wire data.
function inspectInfos(infos) {
  return Object.fromEntries(Object.entries(infos).map(([key, info]) => [
    /^\d+$/.test(key) ? key : Buffer.from(key, 'binary').readBigUInt64LE().toString(),
    { share_count: String(info.share_count), is_claimed: info.is_claimed },
  ]));
}

test.before(async () => { await proto.loadProto(); });

test.beforeEach(() => {
  now = new NativeDate(2026, 10, 28, 12, 0, 0).getTime();
  globalThis.Date = FakeDate;
  process.env.FARM_DATA_DIR = DATA_DIR;
  process.env.FARM_ACCOUNT_ID = ACCOUNT_ID;
  process.env.FARM_NETWORK_ROLE = '';
  logs.length = 0;
  fs.rmSync(STATE_FILE, { force: true });
});

test.afterEach(() => {
  globalThis.Date = NativeDate;
  delete require.cache[SHARE_PATH];
  network.sendMsgAsync = originalSendMsgAsync;
  utils.log = originalLog;
});

test('真实协议：牧场Claim为int64 share_id=102，字节08 66而非旧bool的08 01', () => {
  const type = proto.types.RanchClaimShareRewardRequest;
  assert.equal(type.fields.share_id.id, 1);
  assert.equal(type.fields.share_id.type, 'int64');
  const body = encode('RanchClaimShareRewardRequest', { share_id: 102 });
  assert.deepEqual(Buffer.from(body), Buffer.from([0x08, 0x66]));
  assert.notDeepEqual(Buffer.from(body), Buffer.from([0x08, 0x01]));
  assert.equal(Number(type.decode(body).share_id), 102);
});

test('真实协议：Report四字段、packed params与大于int32的doc_id均按官方wire解码', () => {
  const type = proto.types.RanchReportShareRequest;
  assert.deepEqual(Object.fromEntries(Object.entries(type.fields).map(([key, field]) => [key, [field.id, field.type]])), {
    share_id: [1, 'int64'], params: [2, 'int64'], channel: [3, 'int32'], doc_id: [4, 'int64'],
  });
  const body = encode('RanchReportShareRequest', { share_id: 102, params: [7, 300], channel: 2, doc_id: '4294967297' });
  assert.deepEqual(Buffer.from(body), Buffer.from([0x08, 0x66, 0x12, 0x03, 0x07, 0xac, 0x02, 0x18, 0x02, 0x20, 0x81, 0x80, 0x80, 0x80, 0x10]));
  const decoded = type.decode(body);
  assert.deepEqual(decoded.params.map(Number), [7, 300]);
  assert.equal(String(decoded.doc_id), '4294967297');
});

test('官方字节夹具：Report map在field1，Claim rewards/map/compensated依次在1/2/3', () => {
  // Independent literals: map key1(count9,claimed), key102(count2,unclaimed).
  const entries = '0801120408091001';
  const entry102 = '0866120408021000';
  const report = proto.types.RanchReportShareReply.decode(Buffer.from(`0a08${entries}0a08${entry102}`, 'hex'));
  assert.equal(proto.types.RanchReportShareReply.fields.share_infos.keyType, 'int64');
  assert.deepEqual(inspectInfos(report.share_infos), {
    1: { share_count: '9', is_claimed: true }, 102: { share_count: '2', is_claimed: false },
  });
  const claim = proto.types.RanchClaimShareRewardReply.decode(Buffer.from(
    `0a060895f10410021208${entry102}1a060895f1041003`, 'hex'));
  assert.deepEqual(claim.rewards.map(item => [String(item.id), String(item.count)]), [['80021', '2']]);
  assert.deepEqual(inspectInfos(claim.share_infos), { 102: { share_count: '2', is_claimed: false } });
  assert.deepEqual(claim.compensated_items.map(item => [String(item.id), String(item.count)]), [['80021', '3']]);
});

test('罐头5到账：牧场只走102/2101链，独立持久化并在模块重载后去重', async () => {
  const calls = [];
  const stub = makeStub(calls);
  const svc = setup(stub);
  assert.equal(await svc.claimDailyShareRewardIfAvailable({ share_claim_daily: true }), true);
  assert.deepEqual(methods(calls), ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
  assert.deepEqual(calls[0].body, Buffer.alloc(0));
  const report = proto.types.RanchReportShareRequest.decode(calls[1].body);
  assert.deepEqual({ id: Number(report.share_id), params: report.params.map(Number), channel: report.channel, doc: Number(report.doc_id) },
    { id: 102, params: [], channel: 0, doc: 2101 });
  assert.deepEqual(calls[2].body, Buffer.from([0x08, 0x66]));
  assert.equal(svc.getShareDailyState().claimDoneToday, true);
  assert.equal(svc.getShareDailyState().doneToday, false);
  assert.equal(svc.getShareDailyState().lastClaimAt, now);
  assert.deepEqual(readState(), { [claimKey()]: dateKey() });
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  const reloaded = setup(stub);
  assert.equal(reloaded.getShareDailyState().claimDoneToday, true);
  assert.equal(reloaded.getShareDailyState().doneToday, false);
  assert.equal(await reloaded.claimDailyShareRewardIfAvailable(), false);
  assert.equal(calls.length, 3);
});

test('牧场自身并发只执行一条102链，所有调用得到同一个成功结果', async () => {
  const calls = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const stub = makeStub(calls);
  const svc = setup(async (...args) => {
    const reply = await stub(...args);
    if (args[1] === 'CheckCanShare') await gate;
    return reply;
  });
  const pending = Array.from({ length: 5 }, () => svc.claimDailyShareRewardIfAvailable());
  try {
    assert.deepEqual(methods(calls), ['CheckCanShare']);
  } finally { release(); }
  assert.deepEqual(await Promise.all(pending), [true, true, true, true, true]);
  assert.deepEqual(methods(calls), ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
  assert.equal(logs.length, 1);
});

for (const [label, report] of [
  ['无map', {}],
  ['空map', { share_infos: {} }],
  ['只有农场ID1已领取', { share_infos: { 1: { share_count: '1', is_claimed: true } } }],
  ['只有其他牧场ID', { share_infos: { 103: { share_count: '1', is_claimed: true } } }],
  ['102计数为0', { share_infos: { 102: { share_count: '0', is_claimed: false } } }],
  ['102计数为负', { share_infos: { 102: { share_count: '-1', is_claimed: false } } }],
]) {
  test(`Report${label}：不能调用Claim或标记领取完成`, async () => {
    const calls = [];
    const svc = setup(makeStub(calls, { report }));
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.deepEqual(methods(calls), ['CheckCanShare', 'ReportShare']);
    assertNotClaimed(svc);
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.equal(calls.length, 2);
    assert.equal(logs.length, 1);
  });
}

for (const stage of ['ReportShare', 'ClaimShareReward']) {
  test(`${stage}的102.is_claimed=true确认已领取，但返回false且不虚报新罐头`, async () => {
    const calls = [];
    const options = stage === 'ReportShare'
      ? { reportBody: Buffer.from('0a080866120408011001', 'hex') }
      : { claimBody: Buffer.from('12080866120408011001', 'hex') };
    const svc = setup(makeStub(calls, options));
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.equal(svc.getShareDailyState().claimDoneToday, true);
    assert.equal(svc.getShareDailyState().doneToday, false);
    assert.equal(svc.getShareDailyState().lastClaimAt, 0);
    assert.deepEqual(readState(), { [claimKey()]: dateKey() });
    assert.deepEqual(methods(calls), stage === 'ReportShare'
      ? ['CheckCanShare', 'ReportShare'] : ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.equal(logs.length, 1);
  });
}

for (const [label, claim] of [
  ['空回包', {}],
  ['其他物品', { rewards: [{ id: '1001', count: '500' }, { id: '80022', count: '5' }] }],
  ['罐头4', { rewards: [{ id: '80021', count: '4' }] }],
  ['罐头0', { rewards: [{ id: '80021', count: '0' }] }],
  ['罐头负数', { rewards: [{ id: '80021', count: '-5' }] }],
  ['别的ID已领取', { share_infos: { 1: { share_count: '1', is_claimed: true }, 103: { is_claimed: true } } }],
  ['102只分享未领取', { share_infos: { 102: { share_count: '1', is_claimed: false } } }],
  ['只有补偿罐头', { compensated_items: [{ id: '80021', count: '5' }] }],
  ['奖励2加补偿3', { rewards: [{ id: '80021', count: '2' }], compensated_items: [{ id: '80021', count: '3' }] }],
]) {
  test(`Claim${label}：不确认本次牧场罐头5到账`, async () => {
    const calls = [];
    const svc = setup(makeStub(calls, { claim }));
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.deepEqual(methods(calls), ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
    assertNotClaimed(svc);
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.equal(calls.length, 3);
    assert.equal(logs.length, 1);
  });
}

test('Claim多条80021奖励累计达5；其他奖励与补偿不妨碍成功', async () => {
  const calls = [];
  const svc = setup(makeStub(calls, { claim: {
    rewards: [{ id: '80021', count: '2' }, { id: '1001', count: '99' }, { id: '80021', count: '3' }, { id: '80021', count: '0' }],
    compensated_items: [{ id: '80022', count: '99' }],
  } }));
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  assert.equal(svc.getShareDailyState().claimDoneToday, true);
  assert.equal(svc.getShareDailyState().doneToday, false);
  assert.deepEqual(readState(), { [claimKey()]: dateKey() });
});

test('字节夹具中的rewards=2和compensated=3仍不能合并为本次罐头5', async () => {
  const calls = [];
  const svc = setup(makeStub(calls, {
    reportBody: Buffer.from('0a080866120408011000', 'hex'),
    claimBody: Buffer.from('0a060895f1041002120808661204080110001a060895f1041003', 'hex'),
  }));
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  assert.equal(calls.length, 3);
  assertNotClaimed(svc);
});

test('牧场开关关闭时不发RPC、不写状态、不占用稍后开启的流程', async () => {
  const calls = [];
  const svc = setup(makeStub(calls));
  assert.equal(await svc.claimDailyShareRewardIfAvailable({ share_claim_daily: false }), false);
  assert.equal(calls.length, 0);
  assert.equal(logs.length, 0);
  assertNotClaimed(svc);
  assert.equal(await svc.claimDailyShareRewardIfAvailable({ share_claim_daily: true }), true);
  assert.equal(calls.length, 3);
});

test('can_share=false只Check；每分钟轮询不重复RPC或日志，满10分钟再整链', async () => {
  const calls = [];
  let available = false;
  const unavailable = makeStub(calls, { canShare: false });
  const ready = makeStub(calls);
  const svc = setup((...args) => (available ? ready : unavailable)(...args));
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  assert.deepEqual(methods(calls), ['CheckCanShare']);
  for (let minute = 1; minute <= 9; minute += 1) {
    now += 60 * 1000;
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  }
  now += 60 * 1000 - 1;
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  assert.equal(calls.length, 1);
  assert.equal(logs.length, 1);
  assertNotClaimed(svc);
  available = true;
  now += 1;
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  assert.deepEqual(methods(calls), ['CheckCanShare', 'CheckCanShare', 'ReportShare', 'ClaimShareReward']);
});

for (const failAt of ['CheckCanShare', 'ReportShare', 'ClaimShareReward']) {
  test(`${failAt}超时被收敛为false；冷却期不重RPC或日志，边界后按已确认进度重试`, async () => {
    const calls = [];
    let fail = true;
    const failed = makeStub(calls, { failAt });
    const ready = makeStub(calls);
    const svc = setup((...args) => (fail ? failed : ready)(...args));
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    const first = methods(calls).slice();
    assert.deepEqual(first, failAt === 'CheckCanShare' ? ['CheckCanShare']
      : failAt === 'ReportShare' ? ['CheckCanShare', 'ReportShare']
        : ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
    assertNotClaimed(svc);
    for (let minute = 1; minute <= 9; minute += 1) {
      now += 60 * 1000;
      assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    }
    now += 60 * 1000 - 1;
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
    assert.deepEqual(methods(calls), first);
    assert.equal(logs.length, 1);
    fail = false;
    now += 1;
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
    assert.deepEqual(methods(calls).slice(first.length), failAt === 'ClaimShareReward'
      ? ['ClaimShareReward'] : ['CheckCanShare', 'ReportShare', 'ClaimShareReward']);
  });
}

test('Report已确认但Claim空奖励：10分钟后只补Claim，不重复Check或Report', async () => {
  const calls = [];
  let confirmed = false;
  const empty = makeStub(calls, { claim: {} });
  const ready = makeStub(calls);
  const svc = setup((...args) => (confirmed ? ready : empty)(...args));
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  now += COOLDOWN_MS - 1;
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  assert.equal(calls.length, 3);
  now += 1;
  confirmed = true;
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  assert.deepEqual(methods(calls), ['CheckCanShare', 'ReportShare', 'ClaimShareReward', 'ClaimShareReward']);
});

test('农场1009001不能确认牧场，也不会在冷却内反复打印未确认日志', async () => {
  const calls = [];
  const svc = setup(makeStub(calls, { failAt: 'ClaimShareReward', error: new Error('code=1009001 今日已领取') }));
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  assertNotClaimed(svc);
  for (let i = 0; i < 9; i += 1) {
    now += 60 * 1000;
    assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  }
  assert.equal(calls.length, 3);
  assert.equal(logs.length, 1);
});

test('旧ranch-canned-v1和旧账号键不阻止102领取；新记录保留旧数据且账号键无碰撞', async () => {
  const legacy = {
    [ACCOUNT_ID]: dateKey(), default: dateKey(),
    [`${ACCOUNT_ID}:ranch-canned-v1`]: dateKey(),
    [`${Buffer.from(ACCOUNT_ID).toString('hex')}:ranch-canned-v1`]: dateKey(),
    [`${ACCOUNT_ID.replace(/[^\w-]/g, '_')}:ranch-canned-v1`]: dateKey(),
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(legacy));
  const calls = [];
  const svc = setup(makeStub(calls));
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  assert.deepEqual(readState(), { ...legacy, [claimKey()]: dateKey() });
  process.env.FARM_ACCOUNT_ID = `${ACCOUNT_ID} `;
  assert.equal(setup(makeStub(calls)).getShareDailyState().claimDoneToday, true, '账号首尾空白应归一');
  process.env.FARM_ACCOUNT_ID = ACCOUNT_ID.replace(':', '_');
  const other = setup(makeStub(calls));
  assert.equal(other.getShareDailyState().claimDoneToday, false, '标点不同的账号不能碰撞');
  assert.equal(await other.claimDailyShareRewardIfAvailable(), true);
  assert.equal(Object.keys(readState()).length, Object.keys(legacy).length + 2);
});

test('空白账号使用default的UTF-8 hex新键', async () => {
  process.env.FARM_ACCOUNT_ID = '   ';
  const calls = [];
  const svc = setup(makeStub(calls));
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  assert.deepEqual(readState(), { '64656661756c74:ranch-share-102-v2': dateKey() });
});

test('成功后的跨日重新执行整链并更新当日持久化', async () => {
  const calls = [];
  const svc = setup(makeStub(calls));
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  now = new NativeDate(2026, 10, 29, 0, 0, 0).getTime();
  assert.equal(svc.getShareDailyState().claimDoneToday, false);
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  assert.deepEqual(methods(calls), [
    'CheckCanShare', 'ReportShare', 'ClaimShareReward', 'CheckCanShare', 'ReportShare', 'ClaimShareReward',
  ]);
  assert.deepEqual(readState(), { [claimKey()]: '2026-11-29' });
});

test('跨日不受前日10分钟冷却或已Report内存影响', async () => {
  now = new NativeDate(2026, 10, 28, 23, 59, 59).getTime();
  const calls = [];
  const svc = setup(makeStub(calls, { claim: {} }));
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  now += 1000;
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), false);
  assert.deepEqual(methods(calls), [
    'CheckCanShare', 'ReportShare', 'ClaimShareReward', 'CheckCanShare', 'ReportShare', 'ClaimShareReward',
  ]);
  assertNotClaimed(svc);
});

test('午夜后才到达的旧日Claim回包不能标记新一天已领取', { timeout: 1000 }, async () => {
  now = new NativeDate(2026, 10, 28, 23, 59, 59).getTime();
  const calls = [];
  let enteredClaim;
  let releaseClaim;
  const entered = new Promise(resolve => { enteredClaim = resolve; });
  const gate = new Promise(resolve => { releaseClaim = resolve; });
  const ready = makeStub(calls);
  let hold = true;
  const svc = setup(async (...args) => {
    const reply = await ready(...args);
    if (hold && args[1] === 'ClaimShareReward') {
      enteredClaim();
      await gate;
    }
    return reply;
  });
  const pending = svc.claimDailyShareRewardIfAvailable();
  await entered;
  now += 1000;
  hold = false;
  releaseClaim();
  assert.equal(await pending, false);
  assertNotClaimed(svc);
  assert.equal(await svc.claimDailyShareRewardIfAvailable(), true);
  assert.equal(calls.length, 6);
  assert.deepEqual(readState(), { [claimKey()]: '2026-11-29' });
});

test.after(() => {
  globalThis.Date = NativeDate;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
