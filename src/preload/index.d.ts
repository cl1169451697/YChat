import type { ApiV3 } from '@shared/contracts'

declare global {
  interface Window {
    readonly yxin: ApiV3
  }
}
