import type { ApiV2 } from '@shared/contracts'

declare global {
  interface Window {
    readonly yxin: ApiV2
  }
}
