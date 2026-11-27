/**
 * 抓包服务随管理面板启动的回归测试。
 *
 * 背景：嵌入式抓包核心原先只在「保存抓包配置」时才创建，后端一重启
 * 就回到「添加账号入口 已关闭 / 测试连接 不可点」的状态，直到再次保存配置。
 * 这里用真实 HTTP 断言：默认配置（enabled=true, embedded=true）下管理面板
 * 启动后抓包服务即为运行态，且「测试连接」接口可用。
 *
 * 运行：node --test test/capture-autostart.test.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-capture-autostart-'));
process.env.FARM_DATA_DIR = tmpDir;
process.env.FARM_ADMIN_USERNAME = 'admin';
process.env.FARM_ADMIN_PASSWORD = 'Admin@12345';

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

let PORT = 0;
let BASE = '';
let token = '';

const store = require('../src/models/store');
const { CONFIG } = require('../src/config/config');

function createMockProvider() {
  return {
    getAccounts: () => store.getAccounts(),
    getRunningAccountCount: () => 0,
    isAccountRunning: () => false,
    startAccount: async () => ({ ok: true }),
    stopAccount: async () => ({ ok: true }),
    restartAccount: async () => ({ ok: true }),
    addAccountLog: () => {},
    getAccountLogs: () => [],
    saveSettings: async () => ({}),
    saveAutoCodeRefresh: async () => ({}),
    getUI: () => ({}),
    setUITheme: async () => ({}),
    getSystemConfig: () => store.getSystemConfig(),
    setSystemConfig: () => ({}),
  };
}

async function api(pathname, { method = 'GET', body, auth } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers['x-admin-token'] = auth;
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  }
  catch {
    json = null;
  }
  return { status: res.status, body: json };
}

before(async () => {
  PORT = await pickFreePort();
  BASE = `http://127.0.0.1:${PORT}`;
  CONFIG.adminPort = PORT;
  const admin = require('../src/controllers/admin');
  admin.startAdminServer(createMockProvider());
  for (let i = 0; i < 100; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) break;
    }
    catch {
      // 服务尚未监听，继续等待
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const login = await api('/api/login', {
    method: 'POST',
    body: { username: 'admin', password: 'Admin@12345' },
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  token = login.body.data.token;
});


test('默认配置下抓包服务随管理面板启动并处于运行态', async () => {
  const res = await api('/api/admin/capture-config', { auth: token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.enabled, true, '抓包服务默认启用');
  assert.equal(data.embedded, true, '默认使用嵌入模式');
  assert.equal(data.running, true, '管理面板启动后抓包服务应已运行，否则面板显示已关闭且禁用测试连接');
});

test('测试连接接口在嵌入模式下可用', async () => {
  const res = await api('/api/admin/capture-config/test', {
    method: 'POST',
    auth: token,
    body: {},
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.ok(Number(res.body.data.proxyPort) > 0);
});

after(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  catch {}
  process.exit(0);
});