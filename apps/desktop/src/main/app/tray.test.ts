import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trayIconPath } from './tray';

const iconsDir = '/fake/icons';

describe('trayIconPath', () => {
  it('selects trayTemplate for idle state', () => {
    expect(trayIconPath(iconsDir, 'idle', false)).toBe(join(iconsDir, 'trayTemplate.png'));
    expect(trayIconPath(iconsDir, 'idle', true)).toBe(join(iconsDir, 'trayTemplate.png'));
  });

  it('selects trayActive for active state', () => {
    expect(trayIconPath(iconsDir, 'active', false)).toContain('trayActive');
    expect(trayIconPath(iconsDir, 'active', true)).toContain('trayActive');
  });

  it('selects trayAttention for attention state', () => {
    expect(trayIconPath(iconsDir, 'attention', false)).toContain('trayAttention');
    expect(trayIconPath(iconsDir, 'attention', true)).toContain('trayAttention');
  });

  it('never selects trayActive when state is attention', () => {
    expect(trayIconPath(iconsDir, 'attention', false)).not.toContain('trayActive');
    expect(trayIconPath(iconsDir, 'attention', true)).not.toContain('trayActive');
  });

  it('uses Light tone when shouldUseDarkColors is true', () => {
    expect(trayIconPath(iconsDir, 'active', true)).toContain('Light');
    expect(trayIconPath(iconsDir, 'attention', true)).toContain('Light');
  });

  it('uses Dark tone when shouldUseDarkColors is false', () => {
    expect(trayIconPath(iconsDir, 'active', false)).toContain('Dark');
    expect(trayIconPath(iconsDir, 'attention', false)).toContain('Dark');
  });
});
