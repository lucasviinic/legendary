import type { SessionStatus } from '@melro/contracts';

export type StatusBarMode = 'bar' | 'pulsing-notice' | 'hidden';

export function statusBarMode(status: SessionStatus, showStatusBar: boolean): StatusBarMode {
  if (!showStatusBar) return 'hidden';
  return 'bar';
}
