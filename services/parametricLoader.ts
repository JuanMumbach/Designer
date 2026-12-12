import * as FileSystem from 'expo-file-system';
import { Platform } from 'react-native';
import { assetStore } from './offline';
import { ParametricModelDefinition, parseParametricDefinitionJson } from './parametricModel';

const definitionCache = new Map<string, ParametricModelDefinition>();

export async function readParametricJsonText(uri: string): Promise<string> {
  if (Platform.OS !== 'web' && uri.startsWith('file://')) {
    return FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.UTF8,
    });
  }
  if (uri.startsWith('http://') || uri.startsWith('https://') || uri.startsWith('memory://')) {
    const bytes = await assetStore.getAssetBytes(uri);
    return new TextDecoder('utf-8').decode(bytes);
  }
  const response = await fetch(uri);
  if (!response.ok) {
    throw new Error(`No se pudo cargar el modelo paramétrico (HTTP ${response.status}).`);
  }
  return response.text();
}

export async function loadParametricModelFromUri(uri: string): Promise<ParametricModelDefinition> {
  const cached = definitionCache.get(uri);
  if (cached) return structuredClone(cached);

  const text = await readParametricJsonText(uri);
  const definition = parseParametricDefinitionJson(text);
  definitionCache.set(uri, definition);
  return structuredClone(definition);
}

export function getCachedParametricDefinition(uri: string): ParametricModelDefinition | undefined {
  const cached = definitionCache.get(uri);
  return cached ? structuredClone(cached) : undefined;
}

export function clearParametricDefinitionCache(uri?: string): void {
  if (uri) {
    definitionCache.delete(uri);
    return;
  }
  definitionCache.clear();
}

export function serializeParametricDefinitionBytes(definition: ParametricModelDefinition): Uint8Array {
  const text = JSON.stringify(definition, null, 2);
  return new TextEncoder().encode(text);
}
