import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createProfileStore, normalizeUin } from './plugins/qq-miniapp-openauth/quick-login.mjs';

// Only the process group created here is ever signalled. No process scans,
// Docker socket, shell commands from HTTP input, or external PID files.
export function startSupervisor({ spawnChild = spawn, signalGroup = (pid, signal) => process.kill(-pid, signal),
  requestFile = process.env.NAPCAT_RESTART_REQUEST || '/app/napcat/config/quick-login-restart.json',
  store = createProfileStore({ liveRoot: process.env.NAPCAT_QQ_ROOT, root: process.env.NAPCAT_QUICK_LOGIN_ROOT }),
  args = process.argv.slice(2), env = process.env, onExit = code => process.exit(code), pollMs = 500 } = {}) {
  let child;
  let stopping = false;
  let replacing = false;
  let timer;
  async function stopChild() {
    const owned = child;
    if (!owned || owned.exitCode !== null || owned.signalCode) return;
    await new Promise((resolve, reject) => {
      const force = setTimeout(() => { try { signalGroup(owned.pid, 'SIGKILL'); } catch {} }, 10000);
      const deadline = setTimeout(() => { clearTimeout(force); reject(new Error('NapCat launcher did not confirm exit; refusing database restore')); }, 15000);
      owned.once('exit', () => {
        clearTimeout(force); clearTimeout(deadline);
        // The shell may exit before its children. Kill only its owned group
        // before restoring any QQ files (QQ must not outlive its launcher).
        try { signalGroup(owned.pid, 'SIGKILL'); } catch {}
        resolve();
      });
      try { signalGroup(owned.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    });
    const deadline = Date.now() + 5000;
    for (;;) {
      try { signalGroup(owned.pid, 0); }
      catch (error) { if (error.code === 'ESRCH') break; throw error; }
      if (Date.now() >= deadline) throw new Error('QQ process group is still alive; refusing database restore');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  function launch(uin = '') {
    if (uin) store.restore(uin);
    child = spawnChild('bash', ['/app/entrypoint.sh', ...args], {
      detached: true, stdio: 'inherit', env: { ...env, NAPCAT_QUICK_LOGIN_UIN: uin },
    });
    child.once('error', error => { console.error(`NapCat launcher failed: ${error.message}`); onExit(1); });
    child.once('exit', code => { if (!stopping && !replacing) { clearInterval(timer); onExit(code ?? 1); } });
  }
  async function check() {
    if (stopping || replacing || !fs.existsSync(requestFile)) return;
    replacing = true;
    try {
      const request = JSON.parse(fs.readFileSync(requestFile, 'utf8'));
      const uin = normalizeUin(request.uin);
      if (!store.list().some(profile => profile.uin === uin)) throw new Error('Saved profile is unavailable');
      fs.unlinkSync(requestFile);
      await stopChild();
      if (!stopping) launch(uin);
    } catch (error) {
      console.error(`NapCat channel restart failed: ${error.message}`);
      // Do not expose snapshot credentials or retry a failed restore endlessly.
      try { fs.unlinkSync(requestFile); } catch {}
      clearInterval(timer); onExit(1);
    } finally { replacing = false; }
  }
  async function stop() { stopping = true; clearInterval(timer); await stopChild(); }
  // A request from a previous container lifetime must not override an operator's startup choice.
  for (const file of [requestFile, `${requestFile}.pending`]) {
    try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  launch(env.NAPCAT_QUICK_LOGIN_UIN || '');
  timer = setInterval(() => { void check(); }, pollMs);
  return { check, stop };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const supervisor = startSupervisor();
  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => {
    void supervisor.stop().then(() => process.exit(0), error => { console.error(error.message); process.exit(1); });
  });
}
