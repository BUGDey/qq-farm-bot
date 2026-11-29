const { getAuthorizedAccountId, requireConnectedAccount } = require('./admin-activity-route-helpers');

const ROUTE = '/api/activity/sweet-potato/exchange-jobs';
const RETAIN_MS = 15 * 60 * 1000;
const UNKNOWN_HOLD_MS = 5 * 60 * 1000;
const MAX_JOBS = 256;
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,96}$/.test(value);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const UNKNOWN_ERROR = '兑换结果待核对，请只读刷新活动状态，勿重复兑换';

// Only receipt fields consumed by the activity page cross the HTTP boundary.
function receiptView(result) {
  const view = { ok: true, changed: true };
  for (const key of ['goodsId', 'count', 'cost', 'coinBalance', 'exchanged', 'remaining']) {
    if (Number.isSafeInteger(result[key]) || (key === 'remaining' && result[key] === null)) view[key] = result[key];
  }
  if (typeof result.message === 'string') view.message = result.message.slice(0, 500);
  if (Array.isArray(result.items)) view.items = result.items.slice(0, 100).map(item => ({
    id: Number.isSafeInteger(item?.id) ? item.id : 0,
    count: Number.isSafeInteger(item?.count) ? item.count : 0,
    ...(typeof item?.name === 'string' ? { name: item.name.slice(0, 200) } : {}),
  }));
  return view;
}

function registerSweetPotatoExchangeJobs({ app, provider, getAccountIdFromRequest, canAccessAccount, sendProviderError, now = Date.now }) {
  const jobs = new Map();
  const context = { getAccountIdFromRequest, canAccessAccount };
  const keyFor = (accountId, requestId) => JSON.stringify([String(accountId), requestId]);
  const view = job => job ? { requestId: job.requestId, status: job.status,
    ...(job.result ? { result: job.result } : {}), ...(job.error ? { error: job.error } : {}) } : null;
  const prune = () => {
    const time = now();
    for (const [key, job] of jobs) {
      // An actual in-flight mutation must never be forgotten by a TTL or capacity eviction.
      if (job.status !== 'pending' && time - job.finishedAt >= RETAIN_MS) jobs.delete(key);
    }
  };
  const execute = async job => {
    try {
      const result = await provider.operateSweetPotato(job.accountId, 'exchange', { ...job.params });
      const validReceipt = result?.ok === true && result.changed === true
        && result.goodsId === job.params.goodsId && result.count === job.params.count
        && result.cost === job.params.count * job.params.expectedUnitPrice
        && Number.isSafeInteger(result.coinBalance) && result.coinBalance >= 0
        && Number.isSafeInteger(result.exchanged) && result.exchanged >= job.params.count
        && (result.remaining === null || (Number.isSafeInteger(result.remaining) && result.remaining >= 0));
      if (validReceipt) {
        job.result = receiptView(result);
        job.status = 'completed';
      } else {
        // Missing/negative acknowledgments do not prove that the game mutation failed.
        job.status = 'unknown';
        job.error = UNKNOWN_ERROR;
      }
    } catch {
      job.status = 'unknown';
      job.error = UNKNOWN_ERROR;
    } finally {
      job.finishedAt = now();
    }
  };

  app.get(ROUTE, (req, res) => {
    const accountId = getAuthorizedAccountId(req, res, context);
    if (!accountId) return;
    if (req.query?.requestId !== undefined && !validId(req.query.requestId)) {
      return res.status(400).json({ ok: false, error: '兑换请求标识无效' });
    }
    prune();
    let job = null;
    if (req.query?.requestId !== undefined) job = jobs.get(keyFor(accountId, req.query.requestId));
    else for (const candidate of jobs.values()) if (candidate.accountId === String(accountId)) job = candidate;
    // Reading a submitted receipt does not require an online worker or a game RPC.
    return res.json({ ok: true, job: view(job) });
  });

  app.post(ROUTE, (req, res) => {
    const accountId = getAuthorizedAccountId(req, res, context);
    if (!accountId) return;
    const { requestId, goodsId, count, expectedUnitPrice } = req.body || {};
    if (!validId(requestId) || ![goodsId, count, expectedUnitPrice, count * expectedUnitPrice].every(positiveInteger)) {
      return res.status(400).json({ ok: false, error: '兑换参数无效' });
    }
    try {
      if (!requireConnectedAccount(res, provider, accountId, '活动操作失败: 账号未运行')) return;
      prune();
      const params = { goodsId, count, expectedUnitPrice };
      const existing = jobs.get(keyFor(accountId, requestId));
      if (existing) {
        if (Object.keys(params).some(key => params[key] !== existing.params[key])) {
          return res.status(409).json({ ok: false, error: '同一兑换请求的参数不能变更', job: view(existing) });
        }
        return res.status(202).json({ ok: true, job: view(existing) });
      }
      const blocked = [...jobs.values()].find(job => job.accountId === String(accountId) &&
        (job.status === 'pending' || (job.status === 'unknown' && now() - job.finishedAt < UNKNOWN_HOLD_MS)));
      if (blocked) return res.status(409).json({ ok: false, error: '已有兑换请求正在处理或待核对', job: view(blocked) });
      if (jobs.size >= MAX_JOBS) return res.status(503).json({ ok: false, error: '兑换任务已满，请稍后查询已有结果' });
      const job = { accountId: String(accountId), requestId, params, status: 'pending' };
      jobs.set(keyFor(accountId, requestId), job);
      // Defer execution until the short HTTP response is built. No automatic retry.
      Promise.resolve().then(() => execute(job)).catch(() => {
        job.status = 'unknown'; job.error = UNKNOWN_ERROR; job.finishedAt = now();
      });
      return res.status(202).json({ ok: true, job: view(job) });
    } catch (error) {
      return sendProviderError(res, error);
    }
  });
}

module.exports = { registerSweetPotatoExchangeJobs };
