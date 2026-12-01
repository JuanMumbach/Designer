import NetInfo, { NetInfoState } from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import { BaseNetworkMonitor } from './networkBase';
import { NetworkMonitor } from './types';

function stateIsOnline(state: NetInfoState): boolean {
  if (state.isConnected === false) return false;
  if (state.isInternetReachable === false) return false;
  return state.isConnected === true;
}

class NativeNetworkMonitor extends BaseNetworkMonitor {
  private subscribed = false;

  constructor() {
    super({
      initialDeviceOnline: true,
      verifyDeviceOnline: async () => {
        const state = await NetInfo.fetch();
        return stateIsOnline(state);
      },
    });
  }

  protected ensureInitialized(): void {
    if (this.subscribed) return;
    this.subscribed = true;
    NetInfo.fetch()
      .then((state) => {
        this.setDeviceOnline(stateIsOnline(state));
      })
      .catch(() => {});
    NetInfo.addEventListener((state) => {
      this.setDeviceOnline(stateIsOnline(state));
    });
    AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && this.isDeviceOnline() && !this.isApiReachable()) {
        void this.checkReachability();
      }
    });
  }
}

export function createNetworkMonitor(): NetworkMonitor {
  return new NativeNetworkMonitor();
}
