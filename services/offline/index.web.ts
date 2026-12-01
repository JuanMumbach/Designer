import { InMemoryAssetStore, InMemoryLocalStore } from './inMemoryStore';
import { WebCacheAssetStore } from './assetStore.web';
import { WebDexieLocalStore } from './localStore.web';
import { createNetworkMonitor } from './network.web';
import { AssetStore, LocalStore, NetworkMonitor } from './types';

export const networkMonitor: NetworkMonitor = createNetworkMonitor();

const hasIndexedDb = typeof indexedDB !== 'undefined';

export const localStore: LocalStore = hasIndexedDb
  ? new WebDexieLocalStore()
  : new InMemoryLocalStore();

export const assetStore: AssetStore = hasIndexedDb
  ? new WebCacheAssetStore(localStore, networkMonitor)
  : new InMemoryAssetStore();
