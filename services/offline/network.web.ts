import { BaseNetworkMonitor } from './networkBase';
import { NetworkMonitor } from './types';

function readNavigatorOnline(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

class WebNetworkMonitor extends BaseNetworkMonitor {
  private attached = false;

  constructor() {
    super({
      initialDeviceOnline: readNavigatorOnline(),
      verifyDeviceOnline: async () => readNavigatorOnline(),
    });
  }

  private syncNavigatorOnline(): void {
    if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
      this.setDeviceOnline(navigator.onLine);
    }
  }

  protected ensureInitialized(): void {
    if (!this.attached && typeof window !== 'undefined') {
      this.attached = true;
      window.addEventListener('online', () => {
        this.setDeviceOnline(true);
      });
      window.addEventListener('offline', () => {
        this.setDeviceOnline(false);
      });
      window.addEventListener('focus', () => {
        if (this.isDeviceOnline() && !this.isApiReachable()) {
          void this.checkReachability();
        }
      });
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (
            document.visibilityState === 'visible' &&
            this.isDeviceOnline() &&
            !this.isApiReachable()
          ) {
            void this.checkReachability();
          }
        });
      }
    }
    this.syncNavigatorOnline();
  }
}

export function createNetworkMonitor(): NetworkMonitor {
  return new WebNetworkMonitor();
}
