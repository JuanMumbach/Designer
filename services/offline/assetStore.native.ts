import { fromByteArray, toByteArray } from 'base64-js';
import * as FileSystem from 'expo-file-system';
import {
  AssetCacheStats,
  AssetPrefetchItem,
  AssetPrefetchProgress,
  AssetPrefetchSummary,
  AssetStore,
  inferAssetExtension,
  LocalStore,
  NetworkMonitor,
  normalizeUrlCacheKey,
} from './types';

export interface NativeFileSystemAdapter {
  documentDirectory: string | null;
  getInfoAsync(uri: string): Promise<{ exists: boolean; size?: number }>;
  makeDirectoryAsync(uri: string, options?: { intermediates?: boolean }): Promise<void>;
  downloadAsync(uri: string, fileUri: string): Promise<{ uri: string; status?: number }>;
  moveAsync(options: { from: string; to: string }): Promise<void>;
  readAsStringAsync(uri: string, options?: { encoding?: 'base64' | 'utf8' }): Promise<string>;
  writeAsStringAsync(
    uri: string,
    contents: string,
    options?: { encoding?: 'base64' | 'utf8' }
  ): Promise<void>;
  deleteAsync(uri: string, options?: { idempotent?: boolean }): Promise<void>;
}

const defaultNativeFsAdapter: NativeFileSystemAdapter = {
  get documentDirectory() {
    return FileSystem.documentDirectory;
  },
  getInfoAsync: (uri) => FileSystem.getInfoAsync(uri),
  makeDirectoryAsync: (uri, options) => FileSystem.makeDirectoryAsync(uri, options),
  downloadAsync: (uri, fileUri) => FileSystem.downloadAsync(uri, fileUri),
  moveAsync: (options) => FileSystem.moveAsync(options),
  readAsStringAsync: (uri, options) =>
    FileSystem.readAsStringAsync(uri, {
      encoding:
        options?.encoding === 'base64'
          ? FileSystem.EncodingType.Base64
          : FileSystem.EncodingType.UTF8,
    }),
  writeAsStringAsync: (uri, contents, options) =>
    FileSystem.writeAsStringAsync(uri, contents, {
      encoding:
        options?.encoding === 'base64'
          ? FileSystem.EncodingType.Base64
          : FileSystem.EncodingType.UTF8,
    }),
  deleteAsync: (uri, options) => FileSystem.deleteAsync(uri, options),
};

export function createNativeAssetStore(
  localStore: LocalStore,
  networkMonitor: NetworkMonitor,
  fs: NativeFileSystemAdapter = defaultNativeFsAdapter
): AssetStore {
  const inFlight = new Map<string, Promise<string>>();
  let dirReady = false;

  const getAssetsDir = async (): Promise<string> => {
    const base = fs.documentDirectory ?? '';
    const dir = `${base}offline-assets/`;
    if (!dirReady && base) {
      const info = await fs.getInfoAsync(dir);
      if (!info.exists) {
        await fs.makeDirectoryAsync(dir, { intermediates: true });
      }
      dirReady = true;
    }
    return dir;
  };

  const ensureWorkspaceTag = async (cacheKey: string, workspaceScopeKey?: string) => {
    if (!workspaceScopeKey) return;
    const existing = await localStore.getAssetIndexEntry(cacheKey);
    if (existing && !existing.workspaceScopes.includes(workspaceScopeKey)) {
      await localStore.saveAssetIndexEntry({
        ...existing,
        workspaceScopes: [...existing.workspaceScopes, workspaceScopeKey],
      });
    }
  };

  const downloadToLocal = async (
    remoteUrl: string,
    cacheKey: string,
    workspaceScopeKey?: string
  ): Promise<{ localPath: string; sizeBytes: number; alreadyCached: boolean }> => {
    const existing = await localStore.getAssetIndexEntry(cacheKey);
    if (existing?.localPath) {
      const info = await fs.getInfoAsync(existing.localPath);
      if (info.exists && (info.size ?? existing.sizeBytes) > 0) {
        await ensureWorkspaceTag(cacheKey, workspaceScopeKey);
        return {
          localPath: existing.localPath,
          sizeBytes: info.size ?? existing.sizeBytes,
          alreadyCached: true,
        };
      }
    }

    const dir = await getAssetsDir();
    const ext = inferAssetExtension(remoteUrl);
    const localPath = `${dir}${cacheKey}${ext}`;
    const info = await fs.getInfoAsync(localPath);
    if (info.exists && (info.size ?? 0) > 0) {
      const scopes = new Set(existing?.workspaceScopes ?? []);
      if (workspaceScopeKey) scopes.add(workspaceScopeKey);
      const sizeBytes = info.size ?? existing?.sizeBytes ?? 0;
      await localStore.saveAssetIndexEntry({
        cacheKey,
        remoteUrl,
        localPath,
        mimeType: 'application/octet-stream',
        sizeBytes,
        workspaceScopes: [...scopes],
        updatedAt: new Date().toISOString(),
      });
      return { localPath, sizeBytes, alreadyCached: true };
    }

    if (!networkMonitor.isDeviceOnline()) {
      throw new Error(`Asset unavailable offline: ${remoteUrl}`);
    }

    const tempPath = `${localPath}.tmp_${Date.now()}`;
    try {
      const result = await fs.downloadAsync(remoteUrl, tempPath);
      if (result.status !== undefined && (result.status < 200 || result.status >= 300)) {
        throw new Error(`Download failed with HTTP ${result.status}`);
      }
      await fs.deleteAsync(localPath, { idempotent: true });
      await fs.moveAsync({ from: result.uri || tempPath, to: localPath });
      const movedInfo = await fs.getInfoAsync(localPath);
      const sizeBytes = movedInfo.size ?? 0;
      const scopes = new Set(existing?.workspaceScopes ?? []);
      if (workspaceScopeKey) scopes.add(workspaceScopeKey);
      await localStore.saveAssetIndexEntry({
        cacheKey,
        remoteUrl,
        localPath,
        mimeType: 'application/octet-stream',
        sizeBytes,
        workspaceScopes: [...scopes],
        updatedAt: new Date().toISOString(),
      });
      return { localPath, sizeBytes, alreadyCached: false };
    } catch (err) {
      await fs.deleteAsync(tempPath, { idempotent: true }).catch(() => {});
      throw err;
    }
  };

  return {
    async resolveAssetUri(
      remoteUrl: string,
      cacheKey?: string,
      workspaceScopeKey?: string
    ): Promise<string> {
      if (!remoteUrl) return '';
      if (
        remoteUrl.startsWith('file://') ||
        remoteUrl.startsWith('data:') ||
        remoteUrl.startsWith('blob:')
      ) {
        return remoteUrl;
      }
      const key = normalizeUrlCacheKey(remoteUrl, cacheKey);
      const pending = inFlight.get(key);
      if (pending) return pending;

      const task = (async () => {
        try {
          const result = await downloadToLocal(remoteUrl, key, workspaceScopeKey);
          return result.localPath;
        } finally {
          inFlight.delete(key);
        }
      })();
      inFlight.set(key, task);
      return task;
    },

    async getAssetBytes(urlOrUri: string, cacheKey?: string): Promise<Uint8Array> {
      if (!urlOrUri) throw new Error('Missing asset URI.');
      const targetUri = urlOrUri.startsWith('file://')
        ? urlOrUri
        : await this.resolveAssetUri(urlOrUri, cacheKey);
      const base64 = await fs.readAsStringAsync(targetUri, { encoding: 'base64' });
      return toByteArray(base64);
    },

    async putLocalAsset(
      cacheKey: string,
      bytes: Uint8Array,
      mimeType: string,
      workspaceScopeKey?: string
    ): Promise<string> {
      const dir = await getAssetsDir();
      const ext = inferAssetExtension('', mimeType);
      const safeKey = cacheKey.replace(/[^a-zA-Z0-9._-]/g, '_');
      const localPath = `${dir}${safeKey}${ext}`;
      await fs.writeAsStringAsync(localPath, fromByteArray(bytes), { encoding: 'base64' });
      const existing = await localStore.getAssetIndexEntry(cacheKey);
      const scopes = new Set(existing?.workspaceScopes ?? []);
      if (workspaceScopeKey) scopes.add(workspaceScopeKey);
      await localStore.saveAssetIndexEntry({
        cacheKey,
        remoteUrl: localPath,
        localPath,
        mimeType,
        sizeBytes: bytes.byteLength,
        workspaceScopes: [...scopes],
        updatedAt: new Date().toISOString(),
      });
      return localPath;
    },

    async hasAsset(remoteUrl: string, cacheKey?: string): Promise<boolean> {
      const key = normalizeUrlCacheKey(remoteUrl, cacheKey);
      const entry = await localStore.getAssetIndexEntry(key);
      if (!entry?.localPath) return false;
      const info = await fs.getInfoAsync(entry.localPath);
      return info.exists && (info.size ?? entry.sizeBytes) > 0;
    },

    async prefetchAssets(
      items: AssetPrefetchItem[],
      onProgress?: (progress: AssetPrefetchProgress) => void,
      signal?: AbortSignal
    ): Promise<AssetPrefetchSummary> {
      const unique = new Map<string, AssetPrefetchItem>();
      for (const item of items) {
        if (!item.remoteUrl || item.remoteUrl.startsWith('data:') || item.remoteUrl.startsWith('file://')) {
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
          try {
            const res = await downloadToLocal(
              item.remoteUrl,
              item.cacheKey!,
              item.workspaceScopeKey
            );
            if (res.alreadyCached) alreadyCached += 1;
            else downloaded += 1;
            bytesDownloaded += res.sizeBytes;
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
    },

    async getCacheStats(workspaceScopeKey?: string): Promise<AssetCacheStats> {
      const entries = await localStore.listAssetIndex(workspaceScopeKey);
      return {
        assetCount: entries.length,
        totalBytes: entries.reduce((sum, entry) => sum + entry.sizeBytes, 0),
      };
    },

    async clearWorkspaceAssets(
      workspaceScopeKey: string,
      preserveCacheKeys?: ReadonlySet<string>
    ): Promise<void> {
      const entries = await localStore.listAssetIndex(workspaceScopeKey);
      for (const entry of entries) {
        if (preserveCacheKeys?.has(entry.cacheKey)) {
          continue;
        }
        const nextScopes = entry.workspaceScopes.filter((s) => s !== workspaceScopeKey);
        if (nextScopes.length > 0) {
          await localStore.saveAssetIndexEntry({ ...entry, workspaceScopes: nextScopes });
          continue;
        }
        await localStore.removeAssetIndexEntry(entry.cacheKey);
        if (entry.localPath) {
          await fs.deleteAsync(entry.localPath, { idempotent: true });
        }
      }
    },
  };
}
