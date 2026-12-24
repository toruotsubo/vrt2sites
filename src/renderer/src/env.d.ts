import type { Vrt2SitesApi } from '@shared/types'

declare global {
  interface Window {
    vrt2sites: Vrt2SitesApi
  }
}

export {}
