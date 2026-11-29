const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-quota-duration-'));
process.env.FARM_DATA_DIR = tmpDir;
process.env.FARM_ADMIN_USERNAME = 'quotaadmin';
process.env.FARM_ADMIN_PASSWORD = 'Admin@12345';
const store = require('../src/models/user-store');
const DAY = 86400000;
after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function withNow(timestamp, fn) {
  const original = Date.now;
  Date.now = () => timestamp;
  try { return fn(); } finally { Date.now = original; }
}
function makeUser(username) {
  const result = store.createUserByAdmin({ username, password: 'Quota@12345', accountLimit: 2, isPermanent: true });
  assert.equal(result.ok, true, result.error);
}
function quota(value, durationUnit) {
  const result = store.createCard({ type: 'quota', value, durationUnit });
  assert.equal(result.ok, true, result.error);
  return result.cards[0];
}

test('额度卡四种有效期固定为周/月/季/永久，默认及旧unit维持永久', () => {
  for (const [unit, days] of [['week', 7], ['month', 30], ['quarter', 90], ['permanent', null], [undefined, null], ['unit', null]]) {
    const card = quota(3, unit);
    assert.equal(card.value, 3);
    assert.equal(card.durationMs, days === null ? null : days * DAY);
    assert.equal(card.durationValue, days === null ? -1 : 1);
    assert.equal(card.isPermanent, days === null);
    const peek = store.peekCard(card.code).card;
    assert.equal(peek.durationUnit, days === null ? 'permanent' : unit);
    assert.match(peek.valueText, days === null ? /永久/ : new RegExp(`${days}天`));
    assert.equal(store.getCardByCode(card.code).durationMs, card.durationMs);
  }
});

test('临时额度从核销开始独立计时，精确到期并保留永久额度与订阅', () => {
  makeUser('durationuser');
  const anchor = 2000000000000;
  const week = quota(3, 'week');
  const month = quota(5, 'month');
  const permanent = quota(4);
  const sub = store.getUserByName('durationuser').subscription;
  let cached;
  withNow(anchor, () => {
    assert.equal(store.redeemCard('durationuser', week.code).accountLimit, 5);
    assert.equal(store.redeemCard('durationuser', permanent.code).accountLimit, 9);
    cached = store.redeemCard('durationuser', month.code).user;
    assert.equal(cached.accountLimit, 14);
    assert.equal(cached.baseAccountLimit, 6);
    assert.equal(cached.quotaGrants[0].expiresAt, anchor + 7 * DAY);
    assert.equal(cached.quotaGrants[1].expiresAt, anchor + 30 * DAY);
    assert.equal(store.redeemCard('durationuser', week.code).ok, false);
  });
  withNow(anchor + 7 * DAY - 1, () => assert.equal(store.getUserByName('durationuser').accountLimit, 14));
  withNow(anchor + 7 * DAY, () => {
    assert.equal(store.getUserByName('durationuser').accountLimit, 11);
    assert.equal(store.checkAccountQuota(cached, 11).ok, false, '缓存公开用户也应实时失去过期额度');
    assert.equal(store.checkAccountQuota(cached, 10).ok, true);
  });
  withNow(anchor + 30 * DAY, () => {
    assert.equal(store.getUserByName('durationuser').accountLimit, 6);
    assert.equal(store.getUserByName('durationuser').accountLimit, 6, '重复读取不能复活过期额度');
    assert.deepEqual(store.getUserByName('durationuser').subscription, sub);
    assert.equal(store.checkAccountQuota(cached, 12).ok, false);
    const record = store.getRedemptions({ username: 'durationuser' }).redemptions.find(r => r.code === week.code);
    assert.equal(record.before.accountLimit, 2);
    assert.equal(record.after.accountLimit, 5);
    assert.equal(record.after.baseAccountLimit, 2);
    assert.equal(record.after.quotaGrants[0].expiresAt, anchor + 7 * DAY);
  });
  const disk = JSON.parse(fs.readFileSync(path.join(tmpDir, 'users.json'), 'utf8')).users.find(u => u.username === 'durationuser');
  assert.equal(disk.accountLimit, 6, '落盘仅包含永久基础额度');
  assert.equal(disk.quotaGrants.length, 2);
});

test('真实旧额度卡含unit和isPermanent=false仍永久，撤销不回滚既有权益', () => {
  makeUser('legacyquota');
  const cardsPath = path.join(tmpDir, 'cards.json');
  const doc = JSON.parse(fs.readFileSync(cardsPath, 'utf8'));
  doc.cards.push({ code: 'OLD-QUOTA', type: 'quota', value: 3, days: 3, durationValue: 3, durationUnit: 'unit', durationMs: null, isPermanent: false, enabled: true });
  fs.writeFileSync(cardsPath, JSON.stringify(doc));
  assert.equal(store.getCardByCode('OLD-QUOTA').isPermanent, true);
  assert.equal(store.redeemCard('legacyquota', 'OLD-QUOTA').accountLimit, 5);
  const temporary = quota(2, 'quarter');
  const result = store.redeemCard('legacyquota', temporary.code);
  assert.equal(result.accountLimit, 7);
  assert.equal(store.revokeCard(temporary.code, 'quotaadmin').ok, true);
  assert.equal(store.getUserByName('legacyquota').accountLimit, 7);
  const expiresAt = result.user.quotaGrants[0].expiresAt;
  withNow(expiresAt, () => assert.equal(store.getUserByName('legacyquota').accountLimit, 5));
});

test('登录及三种核销入口同步会话，缓存会话和当前用户接口精确到期', () => {
  const { createAdminSessionManager } = require('../src/controllers/admin-session-manager');
  const { registerAdminAuthRoutes } = require('../src/controllers/admin-auth-routes');
  const { registerAdminUserRoutes } = require('../src/controllers/admin-user-routes');
  const { registerAdminCurrentUserRoutes } = require('../src/controllers/admin-current-user-routes');
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (url, ...handlers) => routes.set(`${method} ${url}`, handlers)]));
  const logger = { info() {}, warn() {}, error() {} };
  const manager = createAdminSessionManager({ logger });
  const middleware = (_req, _res, next) => next();
  registerAdminAuthRoutes({ app, logger, userStore: store, ...manager });
  registerAdminUserRoutes({ app, userStore: store, ...manager, requireAdminRole: middleware,
    requireSuperAdminRole: middleware, requireDangerConfirmation: () => true, adminLogger: logger });
  registerAdminCurrentUserRoutes({ app, userStore: store, ...manager, store: {}, getAccountsForUser: () => [] });
  function call(method, url, { token, body = {}, params = {} } = {}) {
    const req = { headers: token ? { 'x-admin-token': token } : {}, body, params, query: {}, ip: 'quota-test' };
    let result;
    const res = { status() { return this; }, json(data) { result = data; return this; } };
    const handlers = routes.get(`${method} ${url}`);
    let index = 0;
    const next = () => handlers[index++]?.(req, res, next);
    next();
    assert.equal(result.ok, true, result.error);
    return result.data;
  }
  makeUser('sessionquota');
  const anchor = 2100000000000;
  let token;
  withNow(anchor, () => {
    token = call('post', '/api/login', { body: { username: 'sessionquota', password: 'Quota@12345' } }).token;
    assert.equal(manager.getSession(token).baseAccountLimit, 2);
    call('post', '/api/user/renew', { token, body: { cardCode: quota(3, 'week').code } });
    call('post', '/api/public/renew', { body: { username: 'sessionquota', cardCode: quota(4, 'month').code } });
    const adminToken = manager.createAdminSession(store.getUserByName('quotaadmin'));
    call('post', '/api/admin/users/:username/renew', { token: adminToken, params: { username: 'sessionquota' }, body: { cardCode: quota(5, 'quarter').code } });
    assert.equal(manager.getSession(token).accountLimit, 14);
    assert.equal(manager.getSession(token).quotaGrants.length, 3);
  });
  withNow(anchor + 7 * DAY, () => {
    assert.equal(manager.getSession(token).accountLimit, 11);
    assert.equal(call('get', '/api/user/quota', { token }).accountLimit, 11);
    assert.equal(call('get', '/api/user/me', { token }).accountLimit, 11);
  });
  withNow(anchor + 30 * DAY, () => {
    manager.getSession(token).createdAt = Date.now();
    assert.equal(call('get', '/api/user/me', { token }).accountLimit, 7);
  });
  withNow(anchor + 90 * DAY, () => {
    manager.getSession(token).createdAt = Date.now();
    assert.equal(call('get', '/api/user/me', { token }).accountLimit, 2);
  });
});

test('运行并发按当前有效额度限制，过期超额给出额度到期提示', () => {
  const user = { role: 'user', accountLimit: 2, quotaGrants: [{ value: 3, expiresAt: 2200000000000 }] };
  withNow(2200000000000 - 1, () => {
    assert.equal(store.checkAccountConcurrencyQuota(user, 4).ok, true);
    assert.equal(store.checkAccountConcurrencyQuota(user, 5).ok, false);
    assert.equal(store.hasExpiredQuotaGrant(user), false);
  });
  withNow(2200000000000, () => {
    assert.equal(store.checkAccountConcurrencyQuota(user, 1).ok, true);
    const denied = store.checkAccountConcurrencyQuota(user, 2);
    assert.equal(denied.limit, 2);
    assert.equal(denied.hasExpiredQuota, true);
    assert.match(denied.error, /额度已到期/);
    assert.equal(store.checkAccountConcurrencyQuota({ ...user, accountLimit: -1 }, 999).ok, true);
    assert.equal(store.checkAccountConcurrencyQuota({ ...user, role: 'super_admin' }, 999).ok, true);
    assert.equal(store.checkAccountConcurrencyQuota({ role: 'user', accountLimit: 4 }, 3).ok, true);
    assert.equal(store.checkAccountConcurrencyQuota({ role: 'user', accountLimit: 4 }, 4).hasExpiredQuota, false);
  });
});

test('不限额度及管理员仍不限，季度加时支持且新卡禁止小时，旧小时可核销', () => {
  makeUser('unlimitedquota');
  store.editUser('unlimitedquota', { accountLimit: -1 });
  assert.equal(store.redeemCard('unlimitedquota', quota(3, 'week').code).accountLimit, -1);
  assert.equal(store.redeemCard('quotaadmin', quota(3, 'week').code).accountLimit, -1);
  assert.equal(store.checkAccountQuota(store.getUserByName('quotaadmin'), 9999).ok, true);
  const quarter = store.createCard({ type: 'time', durationValue: 2, durationUnit: 'quarter' });
  assert.equal(quarter.cards[0].durationMs, 180 * DAY);
  assert.equal(store.createCard({ type: 'time', durationValue: 1, durationUnit: 'hour' }).ok, false);
  assert.equal(store.createCard({ type: 'quota', value: 1, durationUnit: 'day' }).ok, false);
  const cardsPath = path.join(tmpDir, 'cards.json');
  const doc = JSON.parse(fs.readFileSync(cardsPath, 'utf8'));
  doc.cards.push({ code: 'OLD-HOUR', type: 'time', durationValue: 2, durationUnit: 'hour', enabled: true });
  fs.writeFileSync(cardsPath, JSON.stringify(doc));
  assert.equal(store.getCardByCode('OLD-HOUR').durationMs, 2 * 3600000);
  assert.equal(store.redeemCard('unlimitedquota', 'OLD-HOUR').ok, true);
});
