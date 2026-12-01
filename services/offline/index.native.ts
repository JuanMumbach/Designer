import { createNativeAssetStore } from './assetStore.native';
import { createNativeLocalStore } from './localStore.native';
import { createNetworkMonitor } from './network.native';
import { AssetStore, LocalStore, NetworkMonitor } from './types';

export const networkMonitor: NetworkMonitor = createNetworkMonitor();
export const localStore: LocalStore = createNativeLocalStore();
export const assetStore: AssetStore = createNativeAssetStore(localStore, networkMonitor);
