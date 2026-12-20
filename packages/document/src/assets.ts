/**
 * Content-addressed asset storage shared by format importers and the future editor worker.
 * Pure Web APIs only: the in-memory store runs in Workers and tests; the IndexedDB store
 * persists blobs across crashes without touching the filesystem.
 */

import { cgError, sha256OfBytes } from '@canvas-gui/core/schema';

export interface StoredAsset {
  sha256: string;
  mime: string;
  byteLength: number;
  bytes: Uint8Array;
}

export interface AssetMetadata {
  sha256: string;
  mime: string;
  byteLength: number;
}

export interface AssetStore {
  put(bytes: Uint8Array, mime: string): Promise<StoredAsset>;
  get(sha256: string): Promise<StoredAsset | undefined>;
  has(sha256: string): Promise<boolean>;
  list(): Promise<AssetMetadata[]>;
  delete(sha256: string): Promise<boolean>;
}

export interface AssetStoreLimits {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

export const DEFAULT_ASSET_LIMITS = {
  maxEntryBytes: 256 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024
} as const;

const STAGE = 'document.assets';

function assertBytes(bytes: Uint8Array, mime: string, limits: Required<AssetStoreLimits>): void {
  if (!(bytes instanceof Uint8Array)) {
    throw cgError('UDD_ASSET_BYTES_INVALID', STAGE, 'Asset bytes must be a Uint8Array');
  }
  if (typeof mime !== 'string' || mime.length === 0) {
    throw cgError('UDD_ASSET_MIME_INVALID', STAGE, 'Asset mime must be a non-empty string');
  }
  if (bytes.byteLength > limits.maxEntryBytes) {
    throw cgError(
      'UDD_ASSET_TOO_LARGE',
      STAGE,
      `Asset exceeds ${limits.maxEntryBytes} bytes`,
      { details: { byteLength: bytes.byteLength } }
    );
  }
}

export class MemoryAssetStore implements AssetStore {
  private readonly entries = new Map<string, StoredAsset>();
  private readonly limits: Required<AssetStoreLimits>;
  private totalBytes = 0;

  constructor(limits: AssetStoreLimits = {}) {
    this.limits = {
      maxEntryBytes: limits.maxEntryBytes ?? DEFAULT_ASSET_LIMITS.maxEntryBytes,
      maxTotalBytes: limits.maxTotalBytes ?? DEFAULT_ASSET_LIMITS.maxTotalBytes
    };
  }

  async put(bytes: Uint8Array, mime: string): Promise<StoredAsset> {
    assertBytes(bytes, mime, this.limits);
    const sha256 = sha256OfBytes(bytes);
    const existing = this.entries.get(sha256);
    if (existing) return { ...existing, bytes: existing.bytes.slice() };
    if (this.totalBytes + bytes.byteLength > this.limits.maxTotalBytes) {
      throw cgError(
        'UDD_ASSET_STORE_FULL',
        STAGE,
        `Asset store exceeds ${this.limits.maxTotalBytes} bytes`,
        { details: { totalBytes: this.totalBytes, incoming: bytes.byteLength } }
      );
    }
    const copy = bytes.slice();
    const stored: StoredAsset = { sha256, mime, byteLength: copy.byteLength, bytes: copy };
    this.entries.set(sha256, stored);
    this.totalBytes += copy.byteLength;
    return { ...stored, bytes: copy.slice() };
  }

  async get(sha256: string): Promise<StoredAsset | undefined> {
    const stored = this.entries.get(sha256);
    return stored ? { ...stored, bytes: stored.bytes.slice() } : undefined;
  }

  async has(sha256: string): Promise<boolean> {
    return this.entries.has(sha256);
  }

  async list(): Promise<AssetMetadata[]> {
    return [...this.entries.values()]
      .map(({ sha256, mime, byteLength }) => ({ sha256, mime, byteLength }))
      .sort((a, b) => a.sha256.localeCompare(b.sha256));
  }

  async delete(sha256: string): Promise<boolean> {
    const stored = this.entries.get(sha256);
    if (!stored) return false;
    this.entries.delete(sha256);
    this.totalBytes -= stored.byteLength;
    return true;
  }
}

/**
 * IndexedDB-backed store. Construction is lazy; the database is opened on first operation.
 * Requires the standard `indexedDB` global (Window or Worker).
 */
export class IndexedDbAssetStore implements AssetStore {
  private dbPromise: Promise<IDBDatabase> | undefined;
  private readonly dbName: string;
  private readonly storeName: string;
  private readonly limits: Required<AssetStoreLimits>;

  constructor(options: AssetStoreLimits & { dbName?: string; storeName?: string } = {}) {
    this.dbName = options.dbName ?? 'canvas-gui-assets';
    this.storeName = options.storeName ?? 'assets';
    this.limits = {
      maxEntryBytes: options.maxEntryBytes ?? DEFAULT_ASSET_LIMITS.maxEntryBytes,
      maxTotalBytes: options.maxTotalBytes ?? DEFAULT_ASSET_LIMITS.maxTotalBytes
    };
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    if (!factory) {
      return Promise.reject(
        cgError('UDD_ASSET_IDB_UNAVAILABLE', STAGE, 'indexedDB is not available in this environment')
      );
    }
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(this.dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName, { keyPath: 'sha256' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(
          cgError('UDD_ASSET_IDB_OPEN_FAILED', STAGE, `Cannot open IndexedDB "${this.dbName}"`, {
            details: { error: request.error?.message }
          })
        );
    });
    return this.dbPromise;
  }

  private async request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(this.storeName, mode);
      const request = run(tx.objectStore(this.storeName));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(
          cgError('UDD_ASSET_IDB_FAILED', STAGE, `IndexedDB request failed`, {
            details: { error: request.error?.message }
          })
        );
    });
  }

  async put(bytes: Uint8Array, mime: string): Promise<StoredAsset> {
    assertBytes(bytes, mime, this.limits);
    const sha256 = sha256OfBytes(bytes);
    const existing = await this.get(sha256);
    if (existing) return existing;
    const total = (await this.list()).reduce((sum, entry) => sum + entry.byteLength, 0);
    if (total + bytes.byteLength > this.limits.maxTotalBytes) {
      throw cgError('UDD_ASSET_STORE_FULL', STAGE, `Asset store exceeds ${this.limits.maxTotalBytes} bytes`);
    }
    const copy = bytes.slice();
    const stored: StoredAsset = { sha256, mime, byteLength: copy.byteLength, bytes: copy };
    await this.request('readwrite', (store) => store.put(stored));
    return { ...stored, bytes: copy.slice() };
  }

  async get(sha256: string): Promise<StoredAsset | undefined> {
    const value = await this.request<StoredAsset | undefined>('readonly', (store) => store.get(sha256));
    if (!value) return undefined;
    const bytes = value.bytes instanceof Uint8Array ? value.bytes : new Uint8Array(value.bytes as ArrayBuffer);
    return { ...value, bytes: bytes.slice() };
  }

  async has(sha256: string): Promise<boolean> {
    const count = await this.request<number>('readonly', (store) => store.count(sha256));
    return count > 0;
  }

  async list(): Promise<AssetMetadata[]> {
    const values = await this.request<StoredAsset[]>('readonly', (store) => store.getAll());
    return values
      .map(({ sha256, mime, byteLength }) => ({ sha256, mime, byteLength }))
      .sort((a, b) => a.sha256.localeCompare(b.sha256));
  }

  async delete(sha256: string): Promise<boolean> {
    if (!(await this.has(sha256))) return false;
    await this.request('readwrite', (store) => store.delete(sha256));
    return true;
  }
}

export function createAssetStore(): AssetStore {
  return new MemoryAssetStore();
}
