import { join } from 'node:path';
import { nativeImage, nativeTheme, Tray } from 'electron';

export type TrayState = 'idle' | 'active' | 'attention';

export function trayIconPath(
  iconsDir: string,
  state: TrayState,
  shouldUseDarkColors: boolean,
): string {
  if (state === 'idle') return join(iconsDir, 'trayTemplate.png');
  const tone = shouldUseDarkColors ? 'Light' : 'Dark';
  if (state === 'attention') return join(iconsDir, `trayAttention${tone}.png`);
  return join(iconsDir, `trayActive${tone}.png`);
}

export class AppTray {
  private readonly tray: Tray;
  private state: TrayState = 'idle';

  constructor(
    private readonly iconsDir: string,
    onClick: (bounds: Electron.Rectangle) => void,
  ) {
    this.tray = new Tray(this.icon());
    this.tray.setToolTip('Melro');
    this.tray.on('click', () => onClick(this.tray.getBounds()));
    nativeTheme.on('updated', () => this.refresh());
  }

  setState(state: TrayState): void {
    if (state === this.state) return;
    this.state = state;
    this.refresh();
  }

  private refresh() {
    this.tray.setImage(this.icon());
  }

  private icon() {
    return nativeImage.createFromPath(
      trayIconPath(this.iconsDir, this.state, nativeTheme.shouldUseDarkColors),
    );
  }
}
