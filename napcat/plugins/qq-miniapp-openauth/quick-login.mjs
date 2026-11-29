import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function normalizeUin(value) {
  const uin = String(value || '').trim();
  if (!/^\d{5,20}$/.test(uin)) throw new Error('Invalid QQ account identifier');
  return uin;
}
export function hasRecord(root, value) {
  const uin = normalizeUin(value);
  try {
    const database = fs.statSync(path.join(root, 'nt_qq/global/nt_db/login.db'));
    return database.isFile() && database.size > 0
      && fs.statSync(path.join(root, 'nt_qq/global/nt_data/Login', `.${uin}`)).isFile();
  } catch { return false; }
}
const cacheNames = new Set(['versions', 'Crashpad', 'crash_files', 'nt_temp', 'temp', 'Video', 'Ptt', 'Pic', 'File', 'avatar', 'Emoji', 'Skin', 'Log', 'log', 'log-cache']);
function copyProfile(source, destination) {
  fs.cpSync(source, destination, { recursive: true, filter: entry => {
    const stat = fs.lstatSync(entry);
    return !stat.isSymbolicLink() && !cacheNames.has(path.basename(entry)) && !entry.endsWith('-shm');
  } });
}
export function createProfileStore({ liveRoot = '/app/.config/QQ', root = '/app/napcat/config/quick-login-profiles' } = {}) {
  const location = uin => path.join(root, normalizeUin(uin));
  function list() {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
    return entries.filter(entry => entry.isDirectory() && /^\d{5,20}$/.test(entry.name)).flatMap(entry => {
      const dir = location(entry.name);
      if (!hasRecord(path.join(dir, 'QQ'), entry.name)) return [];
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, 'profile.json'), 'utf8'));
        return [{ uin: entry.name, nickname: String(data.nickname || ''), updatedAt: Number(data.updatedAt) || 0, available: true }];
      } catch { return []; }
    });
  }
  function save(profile) {
    const uin = normalizeUin(profile.uin);
    if (!hasRecord(liveRoot, uin)) return false;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const target = location(uin);
    const pending = fs.mkdtempSync(path.join(root, `.${uin}-pending-`));
    const old = `${pending}-old`;
    try {
      copyProfile(liveRoot, path.join(pending, 'QQ'));
      if (!hasRecord(path.join(pending, 'QQ'), uin)) throw new Error('Quick login record is incomplete');
      fs.writeFileSync(path.join(pending, 'profile.json'), JSON.stringify({ uin, nickname: String(profile.nickname || ''), updatedAt: Date.now() }), { mode: 0o600 });
      if (fs.existsSync(target)) fs.renameSync(target, old);
      try { fs.renameSync(pending, target); } catch (error) {
        if (fs.existsSync(old)) fs.renameSync(old, target);
        throw error;
      }
      fs.rmSync(old, { recursive: true, force: true });
      return true;
    } finally { fs.rmSync(pending, { recursive: true, force: true }); }
  }
  // Called by the entrypoint BEFORE any QQ process starts, never by an HTTP route.
  function restore(value) {
    const uin = normalizeUin(value);
    const source = path.join(location(uin), 'QQ');
    if (!hasRecord(source, uin)) throw new Error('Saved quick login profile is unavailable');
    fs.mkdirSync(liveRoot, { recursive: true, mode: 0o700 });
    const pending = path.join(liveRoot, `.restore-${process.pid}`);
    const old = path.join(liveRoot, `.previous-${process.pid}`);
    if (fs.existsSync(pending) || fs.existsSync(old)) throw new Error('Quick login restore staging path is occupied');
    try {
      copyProfile(source, pending);
      if (!hasRecord(pending, uin)) throw new Error('Restored quick login record is incomplete');
      // QQ is often a bind-mount root: rename its children, not the mount itself.
      fs.mkdirSync(liveRoot, { recursive: true, mode: 0o700 });
      fs.mkdirSync(old, { mode: 0o700 });
      const moved = [];
      const installed = [];
      try {
        for (const name of fs.readdirSync(liveRoot).filter(name => ![path.basename(pending), path.basename(old)].includes(name))) { fs.renameSync(path.join(liveRoot, name), path.join(old, name)); moved.push(name); }
        for (const name of fs.readdirSync(pending)) { fs.renameSync(path.join(pending, name), path.join(liveRoot, name)); installed.push(name); }
      } catch (error) {
        for (const name of installed) fs.rmSync(path.join(liveRoot, name), { recursive: true, force: true });
        for (const name of moved) fs.renameSync(path.join(old, name), path.join(liveRoot, name));
        throw error;
      }
      fs.rmSync(old, { recursive: true, force: true });
    } finally { fs.rmSync(pending, { recursive: true, force: true }); }
  }
  return { list, save, restore, liveHas: value => hasRecord(liveRoot, value) };
}

export function createQuickLoginClient({ token, base = 'http://127.0.0.1:6099/api', request = globalThis.fetch }) {
  let credential = '';
  async function post(endpoint, body, bearer = '') {
    const response = await request(`${base}${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    if (!response.ok || Number(result.code ?? 0) !== 0) throw new Error(result.message || `NapCat WebUI request failed (${response.status})`);
    return result;
  }
  return async value => {
    const uin = normalizeUin(value);
    if (!token) throw new Error('NapCat WebUI token is unavailable');
    if (!credential) {
      const result = await post('/auth/login', { hash: crypto.createHash('sha256').update(`${token}.napcat`).digest('hex') });
      credential = String(result?.data?.Credential || '');
      if (!credential) throw new Error('NapCat WebUI authentication failed');
    }
    try { await post('/QQLogin/SetQuickLogin', { uin }, credential); }
    catch (error) { credential = ''; throw error; }
    return { ok: true, uin, accepted: true };
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] !== '--restore') throw new Error('Only --restore is supported');
  createProfileStore({ liveRoot: process.env.NAPCAT_QQ_ROOT, root: process.env.NAPCAT_QUICK_LOGIN_ROOT }).restore(process.argv[3]);
}
