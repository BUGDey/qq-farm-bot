const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const { createMitmProxyManager, parseConnectLine, findHeadEnd } = require('../src/capture/mitm-proxy');
const { extractLoginInfo } = require('../src/capture/code-extractor');

test('real HTTP wire CRLF bytes parse CONNECT and gateway Code', () => {
  const crlf = String.fromCharCode(13, 10);
  const connect = Buffer.from(['CONNECT gate-obt.nqf.qq.com:443 HTTP/1.1', 'Host: gate-obt.nqf.qq.com:443', '', ''].join(crlf));
  assert.equal(findHeadEnd(connect), connect.length);
  assert.deepEqual(parseConnectLine(connect.toString().split(crlf)[0]), { host: 'gate-obt.nqf.qq.com', port: 443 });
  const head = Buffer.from(['GET /prod/ws?code=fixture-code&openID=fixture-openid HTTP/1.1', 'Host: gate-obt.nqf.qq.com', 'Upgrade: websocket', '', ''].join(crlf));
  const info = extractLoginInfo({ host: 'gate-obt.nqf.qq.com', head });
  assert.equal(info.code, 'fixture-code');
  assert.equal(info.openId, 'fixture-openid');
});

async function listen(port = 0) {
  const server = net.createServer();
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
function manager(port) {
  return createMitmProxyManager({ config: { proxyPortFrom: port, proxyBind: ['127.0.0.1'] }, sessionStore: { setProxyInfo() {} } });
}

test('parallel starts on one session serialize; stop closes active sockets before port reuse', async () => {
  const probe = await listen();
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const proxy = manager(port);
  const session = { id: 'fixture' };
  try {
    const started = await Promise.all([proxy.startForSession(session), proxy.startForSession(session)]);
    assert.equal(started[0].port, port);
    const socket = net.connect(port, '127.0.0.1');
    await once(socket, 'connect');
    const closed = once(socket, 'close');
    await Promise.all([proxy.stopForSession(session), proxy.stopForSession(session)]);
    await closed;
    const replacement = await listen(port);
    await new Promise(resolve => replacement.close(resolve));
  } finally { await proxy.stopForSession(session); }
});

test('a second session gets a clear busy result without disturbing the first', async () => {
  const probe = await listen();
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const proxy = manager(port);
  const first = { id: 'first' };
  try {
    await proxy.startForSession(first);
    await assert.rejects(proxy.startForSession({ id: 'second' }), /其他抓包任务/);
    await proxy.stopForSession(first);
    await proxy.startForSession({ id: 'second' });
  } finally { await proxy.stopForSession(first); await proxy.stopForSession({ id: 'second' }); }
});

test('real CONNECT request receives valid HTTP response and tunnels only to a local fixture', { timeout: 5000 }, async () => {
  const upstream = net.createServer(socket => socket.on('data', data => socket.write(data)));
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const probe = await listen();
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const proxy = manager(port);
  const session = { id: 'connect-fixture' };
  let client;
  try {
    await proxy.startForSession(session);
    client = net.connect(port, '127.0.0.1');
    await once(client, 'connect');
    const response = once(client, 'data');
    const crlf = String.fromCharCode(13, 10);
    client.write(['CONNECT 127.0.0.1:' + upstream.address().port + ' HTTP/1.1', 'Host: localhost', '', ''].join(crlf));
    assert.equal((await response)[0].toString(), ['HTTP/1.1 200 Connection Established', '', ''].join(crlf));
    const echoed = once(client, 'data');
    client.write('fixture-payload');
    assert.equal((await echoed)[0].toString(), 'fixture-payload');
  } finally {
    client?.destroy();
    await proxy.stopForSession(session);
    await new Promise(resolve => upstream.close(resolve));
  }
});

test('plain HTTP proxy rewrites the request line and preserves real CRLF headers', { timeout: 5000 }, async () => {
  const crlf = String.fromCharCode(13, 10);
  let received = '';
  const upstream = net.createServer(socket => socket.on('data', data => {
    received += data.toString();
    socket.end(['HTTP/1.1 200 OK', 'Content-Length: 2', '', 'OK'].join(crlf));
  }));
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const probe = await listen();
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const proxy = manager(port);
  const session = { id: 'http-fixture' };
  let client;
  try {
    await proxy.startForSession(session);
    client = net.connect(port, '127.0.0.1');
    await once(client, 'connect');
    const response = once(client, 'data');
    client.write(['GET http://127.0.0.1:' + upstream.address().port + '/fixture?q=1 HTTP/1.1', 'Host: localhost', '', ''].join(crlf));
    assert.match((await response)[0].toString(), /200 OK/);
    assert.equal(received, ['GET /fixture?q=1 HTTP/1.1', 'Host: localhost', '', ''].join(crlf));
  } finally {
    client?.destroy();
    await proxy.stopForSession(session);
    await new Promise(resolve => upstream.close(resolve));
  }
});

test('external occupied listener remains alive after capture reports EADDRINUSE', async () => {
  const external = await listen();
  const port = external.address().port;
  const proxy = manager(port);
  try {
    await assert.rejects(proxy.startForSession({ id: 'fixture' }), /EADDRINUSE/);
    assert.equal(external.listening, true);
    await proxy.stopForSession({ id: 'fixture' });
    assert.equal(external.listening, true);
  } finally { await new Promise(resolve => external.close(resolve)); }
});
