import axios from 'axios'
import { responseErrorMessage } from './api-error'

export function getMapleMarketErrorMessage(cause: unknown, fallback: string) {
  if (axios.isAxiosError(cause))
    return cause.response ? responseErrorMessage(cause) : fallback
  return cause instanceof Error ? cause.message : fallback
}
