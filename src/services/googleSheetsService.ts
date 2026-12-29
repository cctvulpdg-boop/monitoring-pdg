import { DashboardData } from '../types.ts';
import {
  aggregateFromParsed,
  AggregationParams,
  ParsedDataset,
  parseSheetsSnapshot,
  RawSheetsSnapshot,
} from '../lib/aggregateDataset.ts';
import { parseCsvTextPure } from './sheetParserService.ts';
import {
  acquireAllSheets,
  computeSnapshotSignature,
  FetchBatchResult,
  getSnapshotFromCache,
  hasMeaningfulRows,
  hydrateFromIndexedDb,
  resetXlsxBackoff,
  triggerAppsScriptSync as triggerAppsScriptSyncImpl,
} from './sheetFetchService.ts';
import { stripBom } from '../lib/dataRules.ts';

/**
 * Facade tipis yang mengorkestrasi:
 * - sheetFetchService.ts  (fetch XLSX/GViz, retry, cache IndexedDB, Apps Script sync)
 * - sheetParserService.ts (parsing CSV & snapshot + indeks Map)
 * - woAggregation.ts / poAggregation.ts / ratingAggregation.ts (via aggregateDataset.ts)
 * - csvWorker.ts          (eksekusi parsing CSV & agregasi di luar main thread)
 */
export class GoogleSheetsService {
  private static readonly STALE_THRESHOLD_MS = 5 * 60_000;

  // Generation-aware in-flight deduplication so force-refresh supersedes hanging requests
  private static fetchGeneration = 0;
  private static inFlightFetch: { gen: number; promise: Promise<FetchBatchResult> } | null = null;

  // Cache for raw snapshot & parsed dataset (parse ONCE per snapshot signature)
  private static rawDataCache: {
    data: RawSheetsSnapshot;
    signature: string;
    timestamp: number;
    staleSheets: string[];
    syncWarning?: string;
    fromCache: boolean;
  } | null = null;
  private static parsedDataCache: ParsedDataset | null = null;
  private static workerSyncedSignature: string | null = null;

  // Dedicated worker for off-main-thread CSV parsing and dataset aggregation
  private static csvWorker: Worker | null = null;
  private static csvWorkerFailed = false;
  private static csvWorkerSeq = 0;
  private static csvWorkerPending = new Map<
    number,
    {
      resolve: (res: { rows?: any[][]; data?: DashboardData; ok?: boolean }) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private static getOrCreateCsvWorker(): Worker | null {
    if (this.csvWorkerFailed || typeof Worker === 'undefined') return null;
    if (this.csvWorker) return this.csvWorker;
    try {
      const worker = new Worker(new URL('./csvWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (
        event: MessageEvent<{ id: number; rows?: any[][]; data?: DashboardData; ok?: boolean; error?: string }>
      ) => {
        const { id, rows, data, ok, error } = event.data || {};
        const pending = this.csvWorkerPending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.csvWorkerPending.delete(id);
        if (error) {
          pending.reject(new Error(error));
        } else {
          pending.resolve({ rows, data, ok });
        }
      };
      worker.onerror = () => {
        this.csvWorkerFailed = true;
        this.workerSyncedSignature = null;
        this.csvWorkerPending.forEach((p) => {
          clearTimeout(p.timer);
          p.reject(new Error('CSV worker failed'));
        });
        this.csvWorkerPending.clear();
        worker.terminate();
        this.csvWorker = null;
      };
      this.csvWorker = worker;
      return worker;
    } catch {
      this.csvWorkerFailed = true;
      return null;
    }
  }

  private static postToWorker(
    message: Record<string, any>,
    timeoutMs = 20_000
  ): Promise<{ rows?: any[][]; data?: DashboardData; ok?: boolean }> | null {
    const worker = this.getOrCreateCsvWorker();
    if (!worker) return null;
    return new Promise((resolve, reject) => {
      const id = ++this.csvWorkerSeq;
      const timer = setTimeout(() => {
        this.csvWorkerPending.delete(id);
        reject(new Error('Worker timeout'));
      }, timeoutMs);
      this.csvWorkerPending.set(id, { resolve, reject, timer });
      try {
        worker.postMessage({ ...message, id });
      } catch (err: any) {
        clearTimeout(timer);
        this.csvWorkerPending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private static parseCsvText = async (csvText: string): Promise<any[][]> => {
    const cleaned = stripBom(csvText);
    if (!cleaned.trim()) return [];

    if (cleaned.length > 20_000) {
      const workerPromise = this.postToWorker({ type: 'parseCsv', csvText: cleaned }, 15_000);
      if (workerPromise) {
        try {
          const res = await workerPromise;
          if (Array.isArray(res.rows)) return res.rows;
        } catch {
          // Fall through cleanly to main-thread Papa.parse
        }
      }
    }

    return parseCsvTextPure(cleaned);
  };

  private static async aggregateWithCache(
    raw: RawSheetsSnapshot,
    signature: string,
    params: AggregationParams
  ): Promise<DashboardData> {
    const needsWorkerSync = this.workerSyncedSignature !== signature;

    const workerPromise = this.postToWorker({
      type: 'aggregate',
      signature,
      rawSheets: needsWorkerSync ? raw : undefined,
      params,
    });

    if (workerPromise) {
      try {
        const res = await workerPromise;
        if (res.data) {
          this.workerSyncedSignature = signature;
          return res.data;
        }
      } catch (err: any) {
        const msg = err?.message || '';
        if (msg.startsWith('Struktur tab')) {
          throw err;
        }
        if (msg === 'CACHE_MISS') {
          try {
            const retryRes = await this.postToWorker({
              type: 'aggregate',
              signature,
              rawSheets: raw,
              params,
            });
            if (retryRes?.data) {
              this.workerSyncedSignature = signature;
              return retryRes.data;
            }
          } catch (retryErr: any) {
            if ((retryErr?.message || '').startsWith('Struktur tab')) {
              throw retryErr;
            }
          }
        }
      }
    }

    if (!this.parsedDataCache || this.parsedDataCache.signature !== signature) {
      this.parsedDataCache = parseSheetsSnapshot(raw, signature);
    }
    return aggregateFromParsed(this.parsedDataCache, params);
  }

  static triggerAppsScriptSync(): Promise<boolean> {
    return triggerAppsScriptSyncImpl();
  }

  static getCachedTimestamp(): number {
    return this.rawDataCache?.timestamp || 0;
  }

  /**
   * Tampilkan data cache terakhir dari IndexedDB lebih dulu tanpa request jaringan.
   */
  static async getCachedDashboardData(
    startDate?: string,
    endDate?: string,
    selectedUlp?: string
  ): Promise<DashboardData | null> {
    await hydrateFromIndexedDb();
    const cachedSnapshot = getSnapshotFromCache();
    if (!cachedSnapshot) return null;

    const { snapshot, coreTimestamp: dataTimestamp } = cachedSnapshot;
    const isStale = Date.now() - dataTimestamp > this.STALE_THRESHOLD_MS;
    const signature = computeSnapshotSignature(snapshot);

    if (!this.rawDataCache) {
      this.rawDataCache = {
        data: snapshot,
        signature,
        timestamp: dataTimestamp,
        staleSheets: [],
        syncWarning: undefined,
        fromCache: true,
      };
    }

    try {
      return await this.aggregateWithCache(snapshot, signature, {
        startDate,
        endDate,
        selectedUlp,
        dataTimestamp,
        fromCache: true,
        isStale,
      });
    } catch {
      return null;
    }
  }

  /**
   * Hitung ulang filter ULP / tanggal dari cache (di Web Worker) tanpa fetch ulang.
   */
  static async reaggregateFromCache(
    startDate?: string,
    endDate?: string,
    selectedUlp?: string
  ): Promise<DashboardData | null> {
    const cached = this.rawDataCache;
    if (!cached) return null;
    const hasCore = hasMeaningfulRows(cached.data.woRows) || hasMeaningfulRows(cached.data.poRows);
    if (!hasCore) return null;

    const isStale = cached.staleSheets.length > 0 || Date.now() - cached.timestamp > this.STALE_THRESHOLD_MS;
    return this.aggregateWithCache(cached.data, cached.signature, {
      startDate,
      endDate,
      selectedUlp,
      staleSheets: cached.staleSheets,
      syncWarning: cached.syncWarning,
      dataTimestamp: cached.timestamp,
      fromCache: cached.fromCache,
      isStale,
    });
  }

  static async fetchData(
    startDate?: string,
    endDate?: string,
    selectedUlp?: string,
    bypassCache = false
  ): Promise<DashboardData> {
    const now = Date.now();
    let snapshot: RawSheetsSnapshot;
    let signature: string;
    let staleSheets: string[] = [];
    let syncWarning: string | undefined;
    let dataTimestamp = now;
    let fromCache = false;

    const canUseRawCache =
      !bypassCache &&
      this.rawDataCache &&
      !this.rawDataCache.fromCache &&
      now - this.rawDataCache.timestamp < 30_000 &&
      (hasMeaningfulRows(this.rawDataCache.data.woRows) || hasMeaningfulRows(this.rawDataCache.data.poRows));

    if (canUseRawCache && this.rawDataCache) {
      snapshot = this.rawDataCache.data;
      signature = this.rawDataCache.signature;
      staleSheets = this.rawDataCache.staleSheets;
      syncWarning = this.rawDataCache.syncWarning;
      dataTimestamp = this.rawDataCache.timestamp;
      fromCache = this.rawDataCache.fromCache;
    } else {
      if (bypassCache) {
        this.fetchGeneration++;
        this.inFlightFetch = null;
        resetXlsxBackoff();
      }

      if (!this.inFlightFetch) {
        const gen = this.fetchGeneration;
        const promise = acquireAllSheets(
          bypassCache,
          () => gen === this.fetchGeneration,
          this.parseCsvText
        ).finally(() => {
          if (this.inFlightFetch && this.inFlightFetch.gen === gen) {
            this.inFlightFetch = null;
          }
        });
        this.inFlightFetch = { gen, promise };
      }

      const activeGen = this.inFlightFetch.gen;
      const result = await this.inFlightFetch.promise;
      snapshot = result.data;
      signature = computeSnapshotSignature(snapshot);
      staleSheets = result.staleSheets;
      syncWarning = result.syncWarning;
      dataTimestamp = Date.now();
      fromCache = false;

      if (activeGen === this.fetchGeneration && (hasMeaningfulRows(snapshot.woRows) || hasMeaningfulRows(snapshot.poRows))) {
        this.rawDataCache = {
          data: snapshot,
          signature,
          timestamp: dataTimestamp,
          staleSheets,
          syncWarning,
          fromCache: false,
        };
      }
    }

    const isStale = staleSheets.length > 0 || Date.now() - dataTimestamp > this.STALE_THRESHOLD_MS;

    return this.aggregateWithCache(snapshot, signature, {
      startDate,
      endDate,
      selectedUlp,
      staleSheets,
      syncWarning,
      dataTimestamp,
      fromCache,
      isStale,
    });
  }
}
