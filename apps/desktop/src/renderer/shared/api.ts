import type { MelroApi } from '@melro/contracts';

declare global {
  interface Window {
    melro: MelroApi;
  }
}

export const api = (): MelroApi => window.melro;
