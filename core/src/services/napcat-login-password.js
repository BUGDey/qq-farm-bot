const crypto = require('node:crypto');

function loginError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}
function requireOwner(owner) {
  if (!String(owner || '').trim()) throw loginError('未登录', 401);
}
function credentials(body) {
  const uin = String(body?.uin || '').trim();
  const password = body?.password;
  if (!/^\d{5,20}$/.test(uin)) throw loginError('请输入正确的 QQ 账号');
  if (typeof password !== 'string' || !password || password.length > 128) throw loginError('请输入正确的 QQ 密码');
  return { uin, passwordMd5: crypto.createHash('md5').update(password, 'utf8').digest('hex') };
}
function applyPasswordResult(task, result) {
  const data = result || {};
  task.challenge = {
    needCaptcha: data.needCaptcha === true,
    proofWaterUrl: String(data.proofWaterUrl || data.captchaUrl || ''),
    captchaUrl: String(data.proofWaterUrl || data.captchaUrl || ''),
    sid: String(data.sid || ''),
    needNewDevice: data.needNewDevice === true,
    jumpUrl: String(data.jumpUrl || ''),
    newDevicePullQrCodeSig: String(data.newDevicePullQrCodeSig || ''),
    needPhoneConfirm: data.needPhoneConfirm === true,
  };
  task.status = data.needCaptcha ? 'captcha' : data.needNewDevice ? 'device' : 'password_pending';
  task.error = '';
}
function ownedSavedAccounts(owner, accounts, profiles) {
  requireOwner(owner);
  const saved = new Map();
  for (const profile of Array.isArray(profiles) ? profiles : []) {
    const uin = String(profile?.uin || '');
    saved.set(uin, Math.max(saved.get(uin) || 0, Number(profile?.updatedAt) || 0));
  }
  const seen = new Set();
  return (Array.isArray(accounts) ? accounts : [])
    .filter(a => String(a?.username || '').trim() === owner && String(a?.loginType || '').toLowerCase() === 'napcat_open_auth')
    .map(a => ({ accountId: String(a.id || ''), uin: String(a.uin || a.qq || '').trim(), name: String(a.name || '').trim(), nameExplicit: a.nameExplicit === true, avatar: String(a.avatar || ''), updatedAt: saved.get(String(a.uin || a.qq || '').trim()) || 0 }))
    .filter(a => a.accountId && /^\d{5,20}$/.test(a.uin) && a.updatedAt > 0)
    .filter(a => { if (seen.has(a.uin)) return false; seen.add(a.uin); return true; })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

module.exports = { loginError, requireOwner, credentials, applyPasswordResult, ownedSavedAccounts };
