import fs from 'node:fs';
import friendProtocol from './farm-openid-protocol.cjs';
import os from 'node:os';
import path from 'node:path';
import { createProfileStore, createQuickLoginClient, normalizeUin } from './quick-login.mjs';

function config(ctx) {
  try { return JSON.parse(fs.readFileSync(ctx.configPath, 'utf8')); } catch { return {}; }
}
function safe(value, seen = new WeakSet(), depth = 0) {
  if (value == null || ['string', 'number', 'boolean'].includes(typeof value)) return value;
  if (depth > 8 || typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 100).map(item => safe(item, seen, depth + 1));
  return Object.fromEntries(Object.keys(value).slice(0, 100).map(key => {
    try { return [key, safe(value[key], seen, depth + 1)]; } catch { return [key, '[unreadable]']; }
  }));
}
function misc(ctx) { return ctx?.core?.context?.session?.getNodeMiscService?.(); }
function selfProfile(ctx) {
  const info = ctx?.core?.selfInfo || ctx?.core?.context?.selfInfo || ctx?.selfInfo || {};
  return {
    uin: String(info.uin || info.user_id || info.qq || '').trim(),
    nickname: String(info.nickname || info.nickName || info.nick || info.name || '').trim(),
  };
}
function loginService(ctx) {
  return ctx?.core?.context?.session?.getLoginService?.()
    || ctx?.core?.context?.wrapper?.NodeIKernelLoginService?.get?.()
    || ctx?.core?.wrapper?.NodeIKernelLoginService?.get?.();
}
function offlineArg(ctx, service) {
  const core = ctx?.core;
  const info = core?.selfInfo || {};
  const basic = core?.context?.basicInfoWrapper;
  const platform = process.platform === 'darwin' ? 4 : process.platform === 'linux' ? 5 : 3;
  const read = (fn, fallback = '') => {
    try { return fn() ?? fallback; } catch { return fallback; }
  };
  const accountPath = String(read(() => core.dataPath));
  const clientVer = String(read(() => basic?.getFullQQVersion?.()));
  const appid = String(read(() => basic?.QQVersionAppid));
  const platformName = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
  return {
    selfUin: String(info.uin || info.user_id || info.qq || ''),
    selfUid: String(info.uid || info.userUid || ''),
    desktopPathConfig: { account_path: accountPath },
    clientVer,
    a2: '', d2: '', d2Key: '', machineId: '', platform, platVer: platformName, appid,
    rdeliveryConfig: { appKey: '', systemId: 0, appId: '', logicEnvironment: '', platform, language: '', sdkVersion: '', userId: '', appVersion: '', osVersion: '', bundleId: '', serverUrl: '', fixedAfterHitKeys: [''] },
    defaultFileDownloadPath: path.join(accountPath, 'NapCat', 'temp'),
    deviceInfo: { guid: String(read(() => service?.getMachineGuid?.())), buildVer: clientVer, localId: 2052, devName: os.hostname(), devType: platformName, vendorName: '', osVer: platformName, vendorOsName: platformName, vendorType: 0, setMute: false },
    deviceConfig: '{"appearance":{"isSplitViewMode":true},"msg":{}}',
  };
}
function extractCode(value) {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  const direct = String(value.code || value.authorizationCode || value.authCode || '').trim();
  return direct || extractCode(value.result) || extractCode(value.data);
}
function codeFrom(operation, value) {
  const err = Number(value?.errCode ?? value?.errorCode ?? value?.result?.errCode ?? 0);
  if (err !== 0) return '';
  return extractCode(operation === 'loginWithAppId' ? value?.result : value);
}
function authorized(req, res, token) {
  if (!token || req.headers.authorization === `Bearer ${token}`) return true;
  res.status(401).json({ ok: false, error: 'Unauthorized' });
  return false;
}

let recoveryTimer;

export async function plugin_init(ctx) {
  const settings = config(ctx);
  const token = String(settings.token || '');
  const profiles = createProfileStore({
    liveRoot: process.env.NAPCAT_QQ_ROOT || settings.qqRoot || '/app/.config/QQ',
    root: process.env.NAPCAT_QUICK_LOGIN_ROOT || settings.quickLoginRoot || '/app/napcat/config/quick-login-profiles',
  });
  const quickLogin = createQuickLoginClient({ token: String(settings.webuiToken || token) });
  const saveCurrent = () => {
    const profile = selfProfile(ctx);
    if (!/^\d{5,20}$/.test(profile.uin)) return false;
    return profiles.save(profile);
  };
  ctx.router.getNoAuth('/quick-login/profiles', async (req, res) => {
    if (!authorized(req, res, token)) return;
    try { saveCurrent(); res.json({ ok: true, profiles: profiles.list() }); }
    catch (error) { res.status(500).json({ ok: false, error: error?.message || String(error) }); }
  });
  ctx.router.postNoAuth('/quick-login', async (req, res) => {
    if (!authorized(req, res, token)) return;
    let uin;
    try { uin = normalizeUin(req.body?.uin); }
    catch (error) { return res.status(400).json({ ok: false, error: error.message }); }
    try {
      const current = selfProfile(ctx);
      if (current.uin === uin) saveCurrent();
      if (!profiles.liveHas(uin)) {
        if (!profiles.list().some(profile => profile.uin === uin)) return res.status(404).json({ ok: false, error: 'Saved quick login profile is unavailable' });
        if (process.env.NAPCAT_CHANNEL_SUPERVISED !== '1') return res.status(409).json({ ok: false, code: 'QUICK_LOGIN_RESTART_REQUIRED', error: 'This channel requires the supervised NapCat entrypoint' });
        const file = process.env.NAPCAT_RESTART_REQUEST || '/app/napcat/config/quick-login-restart.json';
        const pending = `${file}.pending`;
        try {
          if (fs.existsSync(file)) return res.status(409).json({ ok: false, error: 'Channel restart is already pending' });
          fs.writeFileSync(pending, JSON.stringify({ uin }), { mode: 0o600, flag: 'wx' });
          fs.renameSync(pending, file);
        } catch (error) { if (error.code === 'EEXIST') return res.status(409).json({ ok: false, error: 'Channel restart is already pending' }); throw error; }
        return res.status(202).json({ ok: true, uin, accepted: true, restarting: true });
      }
      res.json(await quickLogin(uin));
    } catch (error) { res.status(502).json({ ok: false, error: error?.message || String(error) }); }
  });
  // V27's launcher -q fallback is expressed through its verified WebUI API.
  // Keep retries bounded; acceptance still requires core to verify the UIN.
  const recoveryUin = process.env.NAPCAT_QUICK_LOGIN_UIN || '';
  if (recoveryUin) {
    let attempts = 0;
    const recover = async () => {
      if (selfProfile(ctx).uin === recoveryUin || attempts++ >= 8) return;
      try { await quickLogin(recoveryUin); } catch {}
      recoveryTimer = setTimeout(recover, 3000);
      recoveryTimer.unref?.();
    };
    recoveryTimer = setTimeout(recover, 1500);
    recoveryTimer.unref?.();
  }
  ctx.router.getNoAuth('/status', async (req, res) => {
    if (!authorized(req, res, token)) return;
    const service = misc(ctx);
    res.json({ ok: true, ready: Boolean(service), ...selfProfile(ctx), methods: ['checkSessionForMiniApp', 'loginWithAppId', 'getOpenCodeWithAppId', 'getOpenAuth'].filter(name => typeof service?.[name] === 'function') });
  });
  ctx.router.postNoAuth('/miniapp', async (req, res) => {
    if (!authorized(req, res, token)) return;
    const appId = String(req.body?.appId || '');
    if (!/^\d{6,20}$/.test(appId)) return res.status(400).json({ ok: false, error: 'Invalid appId' });
    const service = misc(ctx);
    if (!service) return res.status(503).json({ ok: false, error: 'QQ NodeMiscService is not ready' });
    const attempts = [];
    for (const operation of ['checkSessionForMiniApp', 'loginWithAppId', 'getOpenCodeWithAppId', 'getOpenAuth']) {
      if (typeof service[operation] !== 'function') continue;
      try {
        const value = operation === 'getOpenAuth' ? await service[operation](true, appId) : await service[operation](appId);
        const code = codeFrom(operation, value);
        attempts.push({ operation, result: safe(value) });
        if (code) {
          let quickLoginSaved = false;
          try { quickLoginSaved = saveCurrent(); } catch (error) { ctx.logger?.warn?.(`Quick login snapshot failed: ${error.message}`); }
          let friendOpenIds = null;
          let friendOpenIdsError = '';
          try {
            // Same entry and Buffer response as NapCat's send_packet action.
            const transport = ctx?.core?.apis?.PacketApi?.pkt?.operation;
            if (typeof transport?.sendPacket !== 'function') throw new Error('QQ friend packet API unavailable');
            let timer;
            let bytes;
            try {
              bytes = await Promise.race([
                transport.sendPacket({ cmd: friendProtocol.FARM_FRIEND_OPENID_COMMAND,
                  data: friendProtocol.encodeFarmFriendOpenIdRequest(appId) }, true),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Friend extraction timeout')), 5000); }),
              ]);
            } finally { clearTimeout(timer); }
            const decoded = friendProtocol.decodeFarmFriendOpenIdResponse(bytes);
            friendOpenIds = { openIds: decoded.openIds, qqFriendCount: decoded.userCount,
              convertedCount: decoded.openIds.length, failedCount: decoded.invalidCount };
          } catch { friendOpenIdsError = '读取 QQ 好友 OpenID 失败，请检查授权通道支持与服务端日志'; }
          return res.json({ ok: true, operation, code, quickLoginSaved, friendOpenIds, friendOpenIdsError, ...selfProfile(ctx) });
        }
      } catch (error) { attempts.push({ operation, error: error?.message || String(error) }); }
    }
    res.status(502).json({ ok: false, error: 'QQNT OpenAuth methods returned no authorization code', attempts });
  });
  ctx.router.postNoAuth('/logout', async (req, res) => {
    if (!authorized(req, res, token)) return;
    const service = loginService(ctx);
    try {
      // Capture credentials while QQ is still online; shutdown can remove them.
      saveCurrent();
      for (const method of ['offline', 'logout', 'logOut', 'signOut']) {
        if (typeof service?.[method] === 'function') {
          const result = await service[method]();
          return res.json({ ok: true, loggedOut: true, method, result: safe(result) });
        }
      }
      const session = ctx?.core?.context?.session;
      for (const method of ['offLine', 'offLineSync']) {
        if (typeof session?.[method] === 'function') {
          const result = await session[method](offlineArg(ctx, service));
          return res.json({ ok: true, loggedOut: true, method, result: safe(result) });
        }
      }
      res.status(503).json({ ok: false, error: 'NapCat logout method is unavailable' });
    } catch (error) { res.status(500).json({ ok: false, error: error?.message || String(error) }); }
  });
}

export async function plugin_cleanup() { clearTimeout(recoveryTimer); }
