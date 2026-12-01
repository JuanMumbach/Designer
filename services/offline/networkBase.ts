import { NetworkMonitor, NetworkStateSnapshot } from './types';

const DEFAULT_API_BASE_URL = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost:5111';
const DEFAULT_PROBE_TIMEOUT_MS = 4000;
const DEFAULT_BASE_RETRY_MS = 5000;
const DEFAULT_MAX_RETRY_MS = 30000;

export interface BaseNetworkMonitorOptions {
  initialDeviceOnline?: boolean;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
  probeTimeoutMs?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  verifyDeviceOnline?: () => Promise<boolean>;
}

export class BaseNetworkMonitor implements NetworkMonitor {
  private deviceOnline: boolean;
  private apiReachable = true;
  private listeners = new Set<(online: boolean) => void>();
  private stateListeners = new Set<(state: NetworkStateSnapshot) => void>();
  private inFlightProbe: Promise<boolean> | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private recoveryAttempts = 0;

  private readonly apiBaseUrl: string;
  private readonly fetchFn?: typeof fetch;
  private readonly probeTimeoutMs: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly verifyDeviceOnline?: () => Promise<boolean>;

  constructor(options: BaseNetworkMonitorOptions = {}) {
    this.deviceOnline = options.initialDeviceOnline ?? true;
    this.apiBaseUrl = options.apiBaseUrl ?? DEFAULT_API_BASE_URL;
    this.fetchFn = options.fetchFn;
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? DEFAULT_BASE_RETRY_MS;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_MS;
    this.verifyDeviceOnline = options.verifyDeviceOnline;
  }

  protected ensureInitialized(): void {}

  protected clearRecoveryTimer(): void {
    if (this.recoveryTimer !== null) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
  }

  protected scheduleRecoveryProbe(): void {
    if (this.recoveryTimer !== null || !this.deviceOnline || this.apiReachable) {
      return;
    }
    const delay = Math.min(
      this.maxRetryDelayMs,
      this.baseRetryDelayMs * Math.pow(2, this.recoveryAttempts)
    );
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      if (!this.deviceOnline || this.apiReachable) return;
      this.recoveryAttempts += 1;
      void this.checkReachability();
    }, delay);
  }

  private snapshot(): NetworkStateSnapshot {
    return {
      isOnline: this.deviceOnline && this.apiReachable,
      isDeviceOnline: this.deviceOnline,
      isApiReachable: this.apiReachable,
    };
  }

  protected notifyIfChanged(prev: NetworkStateSnapshot): void {
    const next = this.snapshot();
    if (prev.isOnline !== next.isOnline) {
      for (const listener of this.listeners) {
        listener(next.isOnline);
      }
    }
    if (
      prev.isOnline !== next.isOnline ||
      prev.isDeviceOnline !== next.isDeviceOnline ||
      prev.isApiReachable !== next.isApiReachable
    ) {
      for (const listener of this.stateListeners) {
        listener(next);
      }
    }
  }

  protected setDeviceOnline(value: boolean): void {
    const prev = this.snapshot();
    if (this.deviceOnline === value) return;
    this.deviceOnline = value;
    if (!value) {
      this.clearRecoveryTimer();
      this.notifyIfChanged(prev);
      return;
    }
    this.recoveryAttempts = 0;
    this.notifyIfChanged(prev);
    if (!this.apiReachable) {
      void this.checkReachability();
    }
  }

  getState(): NetworkStateSnapshot {
    this.ensureInitialized();
    return this.snapshot();
  }

  isOnline(): boolean {
    this.ensureInitialized();
    return this.deviceOnline && this.apiReachable;
  }

  isDeviceOnline(): boolean {
    this.ensureInitialized();
    return this.deviceOnline;
  }

  isApiReachable(): boolean {
    this.ensureInitialized();
    return this.apiReachable;
  }

  subscribe(listener: (online: boolean) => void): () => void {
    this.ensureInitialized();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeState(listener: (state: NetworkStateSnapshot) => void): () => void {
    this.ensureInitialized();
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  reportApiFailure(): void {
    this.ensureInitialized();
    const prev = this.snapshot();
    this.apiReachable = false;
    this.notifyIfChanged(prev);
    if (this.deviceOnline) {
      this.scheduleRecoveryProbe();
    }
  }

  reportApiSuccess(): void {
    this.ensureInitialized();
    const prev = this.snapshot();
    this.apiReachable = true;
    this.recoveryAttempts = 0;
    this.clearRecoveryTimer();
    this.notifyIfChanged(prev);
  }

  async checkReachability(): Promise<boolean> {
    this.ensureInitialized();
    if (this.inFlightProbe) return this.inFlightProbe;

    const probe = (async () => {
      if (this.verifyDeviceOnline) {
        const verified = await this.verifyDeviceOnline().catch(() => this.deviceOnline);
        if (verified !== this.deviceOnline) {
          const prev = this.snapshot();
          this.deviceOnline = verified;
          if (!verified) {
            this.clearRecoveryTimer();
          }
          this.notifyIfChanged(prev);
        }
      }
      if (!this.deviceOnline) {
        return false;
      }

      const fetchImpl = this.fetchFn ?? fetch;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller
        ? setTimeout(() => controller.abort(), this.probeTimeoutMs)
        : null;

      try {
        const res = await fetchImpl(`${this.apiBaseUrl}/api/health`, {
          method: 'HEAD',
          cache: 'no-store',
          signal: controller?.signal,
        });
        if (res.ok) {
          this.reportApiSuccess();
          return true;
        }
        this.reportApiFailure();
        return false;
      } catch {
        this.reportApiFailure();
        return false;
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    })();

    this.inFlightProbe = probe;
    try {
      return await probe;
    } finally {
      this.inFlightProbe = null;
    }
  }

  dispose(): void {
    this.clearRecoveryTimer();
    this.listeners.clear();
    this.stateListeners.clear();
  }
}
