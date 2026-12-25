import type { Vrt2SitesApi } from '@shared/types'

declare global {
  const __APP_VERSION__: string

  interface Window {
    vrt2sites: Vrt2SitesApi
  }
}

export {}
