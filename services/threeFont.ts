import { Asset } from 'expo-asset';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { assetStore } from './offline';

const APP_SHELL_SCOPE = '__app_shell__';

export interface BundledAssetSpec {
  cacheKey: string;
  moduleId: number;
}

export const BUNDLED_FONT_ASSET: BundledAssetSpec = {
  cacheKey: 'bundled_font_spacemono_v1',
  moduleId: require('../assets/fonts/SpaceMono-Regular.ttf'),
};

export const BUNDLED_3D_UI_ASSETS = {
  moveMarker: {
    cacheKey: 'bundled_ui_move_marker_v1',
    moduleId: require('../assets/images/move-marker.png'),
  },
  deleteIcon: {
    cacheKey: 'bundled_ui_delete_icon_v1',
    moduleId: require('../assets/images/delete-icon.png'),
  },
  editIcon: {
    cacheKey: 'bundled_ui_edit_icon_v1',
    moduleId: require('../assets/images/edit-icon.png'),
  },
  duplicateIcon: {
    cacheKey: 'bundled_ui_duplicate_icon_v1',
    moduleId: require('../assets/images/duplicate-icon.png'),
  },
  eyeIcon: {
    cacheKey: 'bundled_ui_eye_icon_v1',
    moduleId: require('../assets/images/eye-icon.png'),
  },
  menuIcon: {
    cacheKey: 'bundled_ui_menu_icon_v1',
    moduleId: require('../assets/images/menu-icon.png'),
  },
  menuPanel: {
    cacheKey: 'bundled_ui_menu_panel_v1',
    moduleId: require('../assets/images/menu-panel.png'),
  },
} as const;

const resolvedUriCache = new Map<string, string>();
const inFlightResolutions = new Map<string, Promise<string | undefined>>();

export async function resolveBundledAssetUri(spec: BundledAssetSpec): Promise<string | undefined> {
  const existing = resolvedUriCache.get(spec.cacheKey);
  if (existing) return existing;

  const pending = inFlightResolutions.get(spec.cacheKey);
  if (pending) return pending;

  const task = (async (): Promise<string | undefined> => {
    try {
      const asset = Asset.fromModule(spec.moduleId);
      if (Platform.OS !== 'web') {
        if (!asset.localUri) {
          await asset.downloadAsync().catch(() => {});
        }
        const nativeUri = asset.localUri ?? asset.uri;
        if (nativeUri) {
          resolvedUriCache.set(spec.cacheKey, nativeUri);
        }
        return nativeUri || undefined;
      }

      const rawUri = asset.localUri ?? asset.uri;
      if (!rawUri) return undefined;
      if (rawUri.startsWith('blob:') || rawUri.startsWith('data:')) {
        resolvedUriCache.set(spec.cacheKey, rawUri);
        return rawUri;
      }

      const cachedUri = await assetStore.resolveAssetUri(rawUri, spec.cacheKey, APP_SHELL_SCOPE);
      if (cachedUri) {
        resolvedUriCache.set(spec.cacheKey, cachedUri);
        return cachedUri;
      }
      return undefined;
    } catch {
      return undefined;
    } finally {
      inFlightResolutions.delete(spec.cacheKey);
    }
  })();

  inFlightResolutions.set(spec.cacheKey, task);
  return task;
}

export async function preloadBundled3dAssets(): Promise<void> {
  const allSpecs: BundledAssetSpec[] = [
    BUNDLED_FONT_ASSET,
    ...Object.values(BUNDLED_3D_UI_ASSETS),
  ];
  await Promise.all(allSpecs.map((spec) => resolveBundledAssetUri(spec)));
}

export function getBundledThreeFontUri(): string | undefined {
  const cached = resolvedUriCache.get(BUNDLED_FONT_ASSET.cacheKey);
  if (cached) return cached;
  if (Platform.OS !== 'web') {
    try {
      const asset = Asset.fromModule(BUNDLED_FONT_ASSET.moduleId);
      return asset.localUri ?? asset.uri;
    } catch {
      return undefined;
    }
  }
  void resolveBundledAssetUri(BUNDLED_FONT_ASSET);
  return undefined;
}

export function useBundledThreeFontUri(): string | undefined {
  const [fontUri, setFontUri] = useState<string | undefined>(() =>
    resolvedUriCache.get(BUNDLED_FONT_ASSET.cacheKey)
  );

  useEffect(() => {
    if (fontUri) return;
    let active = true;
    resolveBundledAssetUri(BUNDLED_FONT_ASSET).then((uri) => {
      if (active && uri) {
        setFontUri(uri);
      }
    });
    return () => {
      active = false;
    };
  }, [fontUri]);

  return fontUri;
}
