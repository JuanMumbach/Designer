import { WebDexieLocalStore } from './localStore.web';
import {
  AssetCacheStats,
  AssetPrefetchItem,
  AssetPrefetchProgress,
  AssetPrefetchSummary,
  AssetStore,
  LocalStore,
  NetworkMonitor,
  normalizeUrlCacheKey,
} from './types';

const CACHE_NAME = 'designer-assets-v1';
const SYNTHETIC_ORIGIN = 'https://designer-assets.local';

function syntheticCacheUrl(cacheKey: string): string {
  return `${SYNTHETIC_ORIGIN}/${encodeURIComponent(cacheKey)}`;
}

export class WebCacheAssetStore implements AssetStore {
  private localStore: LocalStore;
  private networkMonitor: NetworkMonitor;
  private objectUrls = new Map<string, string>();
  private inFlight = new Map<string, Promise<string>>();
  private persistenceRequested = false;

  constructor(localStore: LocalStore, networkMonitor: NetworkMonitor) {
    this.localStore = localStore;
    this.networkMonitor = networkMonitor;
  }

  private async requestPersistenceOnce(): Promise<void> {
    if (this.persistenceRequested) return;
    this.persistenceRequested = true;
    try {
      await navigator.storage?.persist?.();
    } catch {}
  }

  private async openCache(): Promise<Cache | null> {
    if (typeof caches === 'undefined') return null;
    try {
      return await caches.open(CACHE_NAME);
    } catch {
      return null;
    }
  }

  private async readCachedResponse(cacheKey: string): Promise<Response | null> {
    const cache = await this.openCache();
    if (cache) {
      const match = await cache.match(syntheticCacheUrl(cacheKey));
      if (match) return match;
    }
    if (this.localStore instanceof WebDexieLocalStore) {
      const row = await this.localStore.getDb().fallbackBlobs.get(cacheKey);
      if (row) {
        const copy = new Uint8Array(row.bytes.byteLength);
        copy.set(row.bytes);
        return new Response(copy.buffer, {
          headers: { 'Content-Type': row.mimeType || 'application/octet-stream' },
        });
      }
    }
    return null;
  }

  private async writeCachedBlob(
    cacheKey: string,
    remoteUrl: string,
    blob: Blob,
    workspaceScopeKey?: string
  ): Promise<void> {
    const mimeType = blob.type || 'application/octet-stream';
    const cache = await this.openCache();
    if (cache) {
      await cache.put(
        syntheticCacheUrl(cacheKey),
        new Response(blob, {
          status: 200,
          headers: {
            'Content-Type': mimeType,
            'Content-Length': String(blob.size),
          },
        })
      );
    } else if (this.localStore instanceof WebDexieLocalStore) {
      const buffer = await blob.arrayBuffer();
      await this.localStore.getDb().fallbackBlobs.put({
        cacheKey,
        remoteUrl,
        mimeType,
        bytes: new Uint8Array(buffer),
      });
    }

    const existing = await this.localStore.getAssetIndexEntry(cacheKey);
    const scopes = new Set(existing?.workspaceScopes ?? []);
    if (workspaceScopeKey) scopes.add(workspaceScopeKey);
    await this.localStore.saveAssetIndexEntry({
      cacheKey,
      remoteUrl,
      mimeType,
      sizeBytes: blob.size,
      workspaceScopes: [...scopes],
      updatedAt: new Date().toISOString(),
    });
  }

  private getOrCreateObjectUrl(cacheKey: string, blob: Blob): string {
    const existing = this.objectUrls.get(cacheKey);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    this.objectUrls.set(cacheKey, url);
    return url;
  }

  async resolveAssetUri(
    remoteUrl: string,
    cacheKey?: string,
    workspaceScopeKey?: string
  ): Promise<string> {
    if (!remoteUrl) return '';
    if (
      remoteUrl.startsWith('blob:') ||
      remoteUrl.startsWith('data:') ||
      remoteUrl.startsWith('file://')
    ) {
      return remoteUrl;
    }

    const key = normalizeUrlCacheKey(remoteUrl, cacheKey);
    const activeBlobUrl = this.objectUrls.get(key);
    if (activeBlobUrl) {
      if (workspaceScopeKey) {
        const entry = await this.localStore.getAssetIndexEntry(key);
        if (entry && !entry.workspaceScopes.includes(workspaceScopeKey)) {
          await this.localStore.saveAssetIndexEntry({
            ...entry,
            workspaceScopes: [...entry.workspaceScopes, workspaceScopeKey],
          });
        }
      }
      return activeBlobUrl;
    }

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const task = (async () => {
      try {
        const cached = await this.readCachedResponse(key);
        if (cached) {
          const blob = await cached.blob();
          if (workspaceScopeKey) {
            const entry = await this.localStore.getAssetIndexEntry(key);
            if (entry && !entry.workspaceScopes.includes(workspaceScopeKey)) {
              await this.localStore.saveAssetIndexEntry({
                ...entry,
                workspaceScopes: [...entry.workspaceScopes, workspaceScopeKey],
              });
            }
          }
          return this.getOrCreateObjectUrl(key, blob);
        }

        if (!this.networkMonitor.isDeviceOnline()) {
          throw new Error(`Asset unavailable offline: ${remoteUrl}`);
        }

        try {
          const response = await fetch(remoteUrl);
          if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
          }
          const blob = await response.blob();
          await this.writeCachedBlob(key, remoteUrl, blob, workspaceScopeKey);
          return this.getOrCreateObjectUrl(key, blob);
        } catch (err) {
          const clean = remoteUrl.split('#')[0].split('?')[0].toLowerCase();
          const isModelOrFont =
            clean.endsWith('.glb') ||
            clean.endsWith('.gltf') ||
            clean.endsWith('.json') ||
            clean.endsWith('.ttf') ||
            remoteUrl.startsWith('/');
          if (this.networkMonitor.isDeviceOnline() && !isModelOrFont) {
            return remoteUrl;
          }
          throw err;
        }
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, task);
    return task;
  }

  async getAssetBytes(urlOrUri: string, cacheKey?: string): Promise<Uint8Array> {
    if (!urlOrUri) {
      throw new Error('Missing asset URI.');
    }
    const key = normalizeUrlCacheKey(urlOrUri, cacheKey);
    const cached = await this.readCachedResponse(key);
    if (cached) {
      return new Uint8Array(await cached.arrayBuffer());
    }
    if (urlOrUri.startsWith('blob:') || urlOrUri.startsWith('data:')) {
      const resp = await fetch(urlOrUri);
      if (!resp.ok) throw new Error(`Failed to read local asset (${resp.status}).`);
      return new Uint8Array(await resp.arrayBuffer());
    }
    if (!this.networkMonitor.isDeviceOnline()) {
      throw new Error(`Asset bytes unavailable offline: ${urlOrUri}`);
    }
    const response = await fetch(urlOrUri);
    if (!response.ok) {
      throw new Error(`Failed to fetch asset (${response.status}).`);
    }
    const blob = await response.blob();
    await this.writeCachedBlob(key, urlOrUri, blob);
    return new Uint8Array(await blob.arrayBuffer());
  }

  async putLocalAsset(
    cacheKey: string,
    bytes: Uint8Array,
    mimeType: string,
    workspaceScopeKey?: string
  ): Promise<string> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: mimeType });
    const prevUrl = this.objectUrls.get(cacheKey);
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
      this.objectUrls.delete(cacheKey);
    }
    await this.writeCachedBlob(cacheKey, syntheticCacheUrl(cacheKey), blob, workspaceScopeKey);
    return this.getOrCreateObjectUrl(cacheKey, blob);
  }

  async hasAsset(remoteUrl: string, cacheKey?: string): Promise<boolean> {
    const key = normalizeUrlCacheKey(remoteUrl, cacheKey);
    const cached = await this.readCachedResponse(key);
    return cached !== null;
  }

  async prefetchAssets(
    items: AssetPrefetchItem[],
    onProgress?: (progress: AssetPrefetchProgress) => void,
    signal?: AbortSignal
  ): Promise<AssetPrefetchSummary> {
    await this.requestPersistenceOnce();

    const unique = new Map<string, AssetPrefetchItem>();
    for (const item of items) {
      if (!item.remoteUrl || item.remoteUrl.startsWith('data:') || item.remoteUrl.startsWith('blob:')) {
        continue;
      }
      const key = normalizeUrlCacheKey(item.remoteUrl, item.cacheKey);
      if (!unique.has(key)) {
        unique.set(key, { ...item, cacheKey: key });
      }
    }

    const queue = [...unique.values()];
    const total = queue.length;
    let completed = 0;
    let downloaded = 0;
    let alreadyCached = 0;
    let failed = 0;
    let bytesDownloaded = 0;

    onProgress?.({ completed: 0, total, bytesDownloaded: 0, failedCount: 0 });
    if (total === 0) {
      return { total: 0, downloaded: 0, alreadyCached: 0, failed: 0, totalBytes: 0 };
    }

    let cursor = 0;
    const workerCount = Math.min(4, total);

    const runWorker = async () => {
      while (cursor < queue.length) {
        if (signal?.aborted) return;
        const item = queue[cursor++];
        const key = item.cacheKey!;
        try {
          const entry = await this.localStore.getAssetIndexEntry(key);
          const cached = await this.readCachedResponse(key);
          if (cached && entry) {
            if (item.workspaceScopeKey && !entry.workspaceScopes.includes(item.workspaceScopeKey)) {
              await this.localStore.saveAssetIndexEntry({
                ...entry,
                workspaceScopes: [...entry.workspaceScopes, item.workspaceScopeKey],
              });
            }
            alreadyCached += 1;
            bytesDownloaded += entry.sizeBytes;
          } else {
            const response = await fetch(item.remoteUrl, { signal });
            if (!response.ok) {
              throw new Error(`HTTP ${response.status}`);
            }
            const blob = await response.blob();
            await this.writeCachedBlob(key, item.remoteUrl, blob, item.workspaceScopeKey);
            downloaded += 1;
            bytesDownloaded += blob.size;
          }
        } catch {
          if (signal?.aborted) return;
          failed += 1;
        } finally {
          completed += 1;
          onProgress?.({ completed, total, bytesDownloaded, failedCount: failed });
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    const stats = await this.getCacheStats(queue[0]?.workspaceScopeKey);
    return {
      total,
      downloaded,
      alreadyCached,
      failed,
      totalBytes: stats.totalBytes,
    };
  }

  async getCacheStats(workspaceScopeKey?: string): Promise<AssetCacheStats> {
    const entries = await this.localStore.listAssetIndex(workspaceScopeKey);
    return {
      assetCount: entries.length,
      totalBytes: entries.reduce((sum, entry) => sum + entry.sizeBytes, 0),
    };
  }

  async clearWorkspaceAssets(
    workspaceScopeKey: string,
    preserveCacheKeys?: ReadonlySet<string>
  ): Promise<void> {
    const entries = await this.localStore.listAssetIndex(workspaceScopeKey);
    const cache = await this.openCache();
    for (const entry of entries) {
      if (preserveCacheKeys?.has(entry.cacheKey)) {
        continue;
      }
      const nextScopes = entry.workspaceScopes.filter((s) => s !== workspaceScopeKey);
      if (nextScopes.length > 0) {
        await this.localStore.saveAssetIndexEntry({ ...entry, workspaceScopes: nextScopes });
        continue;
      }
      await this.localStore.removeAssetIndexEntry(entry.cacheKey);
      if (cache) {
        await cache.delete(syntheticCacheUrl(entry.cacheKey));
      }
      if (this.localStore instanceof WebDexieLocalStore) {
        await this.localStore.getDb().fallbackBlobs.delete(entry.cacheKey);
      }
      const url = this.objectUrls.get(entry.cacheKey);
      if (url) {
        URL.revokeObjectURL(url);
        this.objectUrls.delete(entry.cacheKey);
      }
    }
  }
}
