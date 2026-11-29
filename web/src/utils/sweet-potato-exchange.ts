interface ExchangeInput {
  goodsId: number
  count: number
  expectedUnitPrice: number
}

interface ExchangeJob {
  requestId: string
  status: 'pending' | 'completed' | 'failed' | 'unknown'
  result?: any
  error?: string
}

interface ExchangeHttp {
  post: (url: string, body: any, config: any) => Promise<{ data: any }>
  get: (url: string, config: any) => Promise<{ data: any }>
}

interface ExchangeOptions {
  signal?: AbortSignal
  requestId?: string
  pollIntervalMs?: number
  waitTimeoutMs?: number
}

const JOB_PATH = '/api/activity/sweet-potato/exchange-jobs'
const UNCERTAIN_MESSAGE = '兑换结果暂未确认，请先刷新余额和剩余限购次数核对，勿重复提交'

function uncertain(detail?: string) {
  return new Error(detail ? `${UNCERTAIN_MESSAGE}（${detail}）` : UNCERTAIN_MESSAGE)
}

function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('兑换查询已取消'))
      return
    }
    const cancel = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      reject(new Error('兑换查询已取消'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

/** One submission per intent. All retries after acceptance are read-only. */
export async function submitSweetPotatoExchange(
  http: ExchangeHttp,
  accountId: string | number,
  input: ExchangeInput,
  options: ExchangeOptions = {},
) {
  const requestId = options.requestId || globalThis.crypto?.randomUUID?.()
    || `exchange-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  const config = {
    headers: { 'x-account-id': String(accountId) },
    timeout: 15_000,
    skipErrorToast: true,
    signal: options.signal,
  }
  const readJob = async (id: string): Promise<ExchangeJob> => {
    const { data } = await http.get(`${JOB_PATH}?requestId=${encodeURIComponent(id)}`, config)
    if (data?.ok !== true || !data.job || data.job.requestId !== id)
      throw uncertain()
    return data.job
  }
  let job: ExchangeJob
  try {
    const { data } = await http.post(JOB_PATH, { ...input, requestId }, config)
    if (data?.ok !== true || !data.job || data.job.requestId !== requestId)
      throw uncertain(data?.error)
    job = data.job
  }
  catch (cause: any) {
    if (options.signal?.aborted)
      throw cause
    const status = Number(cause?.response?.status || 0)
    // Rejoining another intent must never announce it as this new purchase.
    if (status === 409)
      throw uncertain(cause?.response?.data?.error || '已有兑换正在处理或等待核对')
    if (status >= 400 && status < 500 && status !== 408)
      throw new Error(cause?.response?.data?.error || cause.message || '兑换提交失败')
    try {
      // A lost acceptance response does not justify a second POST.
      job = await readJob(requestId)
    }
    catch {
      throw uncertain()
    }
  }
  const deadline = Date.now() + (options.waitTimeoutMs ?? 190_000)
  while (job.status === 'pending') {
    if (Date.now() >= deadline)
      throw uncertain('后台仍可能继续处理')
    await pause(options.pollIntervalMs ?? 1000, options.signal)
    try {
      job = await readJob(requestId)
    }
    catch (cause: any) {
      if (options.signal?.aborted)
        throw cause
      if ([401, 403, 404].includes(Number(cause?.response?.status || 0)))
        throw uncertain()
      // Short read failures can be retried; the mutation is never repeated.
    }
  }
  if (job.status === 'completed' && job.result?.ok === true && job.result.changed === true)
    return job.result
  if (job.status === 'failed')
    throw new Error(job.error || '兑换未完成')
  throw uncertain(job.error)
}
