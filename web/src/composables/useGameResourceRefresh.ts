import { onMounted, onUnmounted } from 'vue'
import api from '@/api'

export function useGameResourceRefresh(refresh: () => void | Promise<void>, ready: () => boolean) {
  let lastVersion = ''
  let timer: ReturnType<typeof setInterval>
  let inFlight: AbortController | null = null
  let disposed = false

  async function check() {
    if (disposed || document.hidden || inFlight || !ready())
      return
    const controller = new AbortController()
    inFlight = controller
    try {
      const { data } = await api.get('/api/game-resources/version', {
        signal: controller.signal,
        skipErrorToast: true,
      })
      if (disposed || document.hidden || !ready() || !data.resourceVersion)
        return
      if (lastVersion !== data.resourceVersion) {
        await refresh()
        lastVersion = data.resourceVersion
      }
    }
    catch { /* Retry on the next visible poll. */ }
    finally {
      inFlight = null
    }
  }

  onMounted(() => {
    timer = setInterval(check, 30000)
    document.addEventListener('visibilitychange', check)
  })
  onUnmounted(() => {
    disposed = true
    inFlight?.abort()
    clearInterval(timer)
    document.removeEventListener('visibilitychange', check)
  })
}
