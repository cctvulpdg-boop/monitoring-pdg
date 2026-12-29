import { DashboardData, OfficerPerformance, CCTVUsage, OfficerRating, KPRating, ULPRating, ReguPerformance } from "../types.ts";
import Papa from "papaparse";
import { getAllStoredSheets, putStoredSheetsBatch, StoredSheetRecord } from "./sheetCacheDb.ts";

type SheetKey = "WO" | "PO" | "PETUGAS" | "ULP" | "POSKO" | "RATING" | "CCTV_DATA" | "REGU" | "ANOMALI";

interface SheetConfig {
  key: SheetKey;
  sheetName: string;
  aliases: string[];
  required: boolean;
  cacheTtlMs: number;
}

interface RawSheetsSnapshot {
  woRows: any[][];
  poRows: any[][];
  petugasRows: any[][];
  ulpRows: any[][];
  poskoRows: any[][];
  ratingRows: any[][];
  cctvDataRows: any[][];
  reguRows: any[][];
  anomaliRows: any[][];
}

interface FetchBatchResult {
  data: RawSheetsSnapshot;
  staleSheets: string[];
  syncWarning?: string;
}

const SHEET_CONFIGS: SheetConfig[] = [
  { key: "WO", sheetName: "WO", aliases: ["WO", "DATA WO", "WORK ORDER"], required: true, cacheTtlMs: 30_000 },
  { key: "PO", sheetName: "PO", aliases: ["PO", "DATA PO"], required: true, cacheTtlMs: 30_000 },
  { key: "PETUGAS", sheetName: "PETUGAS", aliases: ["PETUGAS", "DATA PETUGAS", "OFFICER"], required: true, cacheTtlMs: 10 * 60_000 },
  { key: "ULP", sheetName: "ULP", aliases: ["ULP", "DATA ULP", "UNIT"], required: true, cacheTtlMs: 10 * 60_000 },
  { key: "POSKO", sheetName: "POSKO", aliases: ["POSKO", "DATA POSKO", "KP"], required: true, cacheTtlMs: 10 * 60_000 },
  { key: "RATING", sheetName: "RATING", aliases: ["RATING", "DATA RATING"], required: false, cacheTtlMs: 60_000 },
  { key: "CCTV_DATA", sheetName: "CCTV_DATA", aliases: ["CCTV_DATA", "CCTV DATA", "CCTV"], required: false, cacheTtlMs: 60_000 },
  { key: "REGU", sheetName: "REGU", aliases: ["REGU", "DATA REGU", "TIM"], required: false, cacheTtlMs: 10 * 60_000 },
  { key: "ANOMALI", sheetName: "ANOMALI", aliases: ["ANOMALI", "DATA ANOMALI"], required: false, cacheTtlMs: 60_000 },
];

const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
const DAY_NAME_REGEX = /^(senin|selasa|rabu|kamis|jum['’]?at|sabtu|minggu|sen|sel|rab|kam|jum|sab|min|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)[,\s]+/i;

export class GoogleSheetsService {
  private static SPREADSHEET_ID = "1k1EH5iAhbDhp1Ns4sBiE9uJmWdf_-Y1GdBSU5O89nk4";
  private static petugasCache: { rows: any[][]; fetchedAt: number } | null = null;
  private static ulpCache: { rows: any[][]; fetchedAt: number } | null = null;

  // Per-sheet known-good memory cache
  private static sheetCache = new Map<SheetKey, { rows: any[][]; fetchedAt: number; signature: string }>();
  private static idbHydrated = false;
  private static idbHydratePromise: Promise<void> | null = null;

  // Track XLSX endpoint availability so we don't stall every poll if CORS/publish blocks it
  private static xlsxDisabledUntil = 0;

  // Generation-aware in-flight deduplication so force-refresh supersedes hanging requests
  private static fetchGeneration = 0;
  private static inFlightFetch: { gen: number; promise: Promise<FetchBatchResult> } | null = null;

  // Cache for raw snapshot to make filtering smoother
  private static rawDataCache: {
    data: RawSheetsSnapshot;
    timestamp: number;
    staleSheets: string[];
    syncWarning?: string;
  } | null = null;

  // Dedicated CSV worker for off-main-thread parsing (with safe main-thread fallback)
  private static csvWorker: Worker | null = null;
  private static csvWorkerFailed = false;
  private static csvWorkerSeq = 0;
  private static csvWorkerPending = new Map<number, {
    resolve: (rows: any[][]) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  private static stripBom(text: string): string {
    if (!text) return "";
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  }

  private static sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private static normalizeSheetTitle(name: string): string {
    return String(name || "")
      .replace(/^\uFEFF/, "")
      .toUpperCase()
      .replace(/[_\s-]+/g, "")
      .trim();
  }

  private static cleanHeaderCell(val: any): string {
    return String(val ?? "")
      .replace(/^\uFEFF/, "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  private static isValidHtmlOrErrorResponse(text: string): boolean {
    if (!text) return true;
    const sample = text.slice(0, 1500).trim().toLowerCase();
    return (
      sample.startsWith("<!doctype html") ||
      sample.startsWith("<html") ||
      sample.includes("<head>") ||
      sample.includes("google-signin") ||
      sample.includes("accounts.google.com/servicelogin") ||
      sample.includes("google.visualization.query.setresponse")
    );
  }

  private static computeRowsSignature(rows: any[][]): string {
    if (!rows || rows.length === 0) return "empty";
    const firstNonEmpty = rows.find((r) => Array.isArray(r) && r.some((c) => String(c ?? "").trim() !== "")) || [];
    const headerSig = firstNonEmpty.slice(0, 20).map((c) => String(c ?? "").trim()).join("|");
    const sampleRow = rows.length > 1 && Array.isArray(rows[1])
      ? rows[1].slice(0, 12).map((c) => String(c ?? "").trim()).join("|")
      : "";
    const tailRow = rows.length > 2 && Array.isArray(rows[rows.length - 1])
      ? rows[rows.length - 1].slice(0, 8).map((c) => String(c ?? "").trim()).join("|")
      : "";
    return `${rows.length}::${headerSig}::${sampleRow}::${tailRow}`;
  }

  private static hasMeaningfulRows(rows: any[][] | undefined | null): rows is any[][] {
    return Array.isArray(rows) && rows.length > 0 && rows.some((r) => Array.isArray(r) && r.some((c) => String(c ?? "").trim() !== ""));
  }

  private static isValidCachedRowsForSheet(key: SheetKey, rows: any[][]): boolean {
    if (!this.hasMeaningfulRows(rows)) return false;
    if (key === "WO" || key === "PO") {
      return rows.length > 1;
    }
    return true;
  }

  private static async hydrateFromIndexedDb(): Promise<void> {
    if (this.idbHydrated) return;
    if (!this.idbHydratePromise) {
      this.idbHydratePromise = (async () => {
        try {
          const records = await getAllStoredSheets();
          for (const rec of records) {
            const key = rec.sheetName.toUpperCase() as SheetKey;
            if (!SHEET_CONFIGS.some((c) => c.key === key)) continue;
            if (Array.isArray(rec.rows) && this.hasMeaningfulRows(rec.rows) && !this.sheetCache.has(key)) {
              this.sheetCache.set(key, {
                rows: rec.rows,
                fetchedAt: rec.fetchedAt || 0,
                signature: this.computeRowsSignature(rec.rows),
              });
              if (key === "PETUGAS" && rec.rows.length > 1 && !this.petugasCache) {
                this.petugasCache = { rows: rec.rows, fetchedAt: rec.fetchedAt || 0 };
              }
              if (key === "ULP" && rec.rows.length > 1 && !this.ulpCache) {
                this.ulpCache = { rows: rec.rows, fetchedAt: rec.fetchedAt || 0 };
              }
            }
          }
        } catch {
          // Non-fatal: IndexedDB may be disabled in private mode / restricted iframes
        } finally {
          this.idbHydrated = true;
          this.idbHydratePromise = null;
        }
      })();
    }
    return this.idbHydratePromise;
  }

  private static persistUpdatedSheets(entries: Array<{ key: SheetKey; rows: any[][]; fetchedAt: number }>): void {
    if (entries.length === 0) return;
    const records: StoredSheetRecord[] = entries.map((e) => ({
      sheetName: e.key,
      rows: e.rows,
      etag: this.computeRowsSignature(e.rows),
      fetchedAt: e.fetchedAt,
    }));
    // Fire-and-forget so UI isn't blocked by IndexedDB I/O
    putStoredSheetsBatch(records).catch(() => {});
  }

  private static getOrCreateCsvWorker(): Worker | null {
    if (this.csvWorkerFailed || typeof Worker === "undefined") return null;
    if (this.csvWorker) return this.csvWorker;
    try {
      const worker = new Worker(new URL("./csvWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<{ id: number; rows?: any[][]; error?: string; errors?: string[] }>) => {
        const { id, rows, error } = event.data || {};
        const pending = this.csvWorkerPending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.csvWorkerPending.delete(id);
        if (error) {
          pending.reject(new Error(error));
        } else {
          pending.resolve(Array.isArray(rows) ? rows : []);
        }
      };
      worker.onerror = () => {
        this.csvWorkerFailed = true;
        this.csvWorkerPending.forEach((p) => {
          clearTimeout(p.timer);
          p.reject(new Error("CSV worker failed"));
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

  private static async parseCsvText(csvText: string): Promise<any[][]> {
    const cleaned = this.stripBom(csvText);
    if (!cleaned.trim()) return [];

    // Use worker only for larger CSV payloads to avoid worker messaging overhead on tiny sheets
    if (cleaned.length > 80_000) {
      const worker = this.getOrCreateCsvWorker();
      if (worker) {
        try {
          const rows = await new Promise<any[][]>((resolve, reject) => {
            const id = ++this.csvWorkerSeq;
            const timer = setTimeout(() => {
              this.csvWorkerPending.delete(id);
              reject(new Error("CSV worker timeout"));
            }, 15_000);
            this.csvWorkerPending.set(id, { resolve, reject, timer });
            worker.postMessage({ id, csvText: cleaned });
          });
          return rows;
        } catch {
          // Fall through cleanly to main-thread Papa.parse
        }
      }
    }

    return new Promise<any[][]>((resolve, reject) => {
      Papa.parse(cleaned, {
        header: false,
        skipEmptyLines: "greedy",
        complete: (results) => {
          resolve(Array.isArray(results.data) ? (results.data as any[][]) : []);
        },
        error: (error: any) => reject(error instanceof Error ? error : new Error(String(error))),
      });
    });
  }

  private static isDateNumberFormat(fmt?: string): boolean {
    if (!fmt) return false;
    // Remove quoted literal strings and bracketed metadata like [Red], [$Rp-421]
    const stripped = fmt
      .replace(/"[^"]*"/g, "")
      .replace(/\\./g, "")
      .replace(/\[[^\]]*\]/g, "")
      .toLowerCase();
    return /[ymdhs]/.test(stripped) && !/^[0#.,%e+-\s/()]+$/.test(stripped);
  }

  private static formatSerialToIso(serial: number, ssf: any): string {
    const parsed = ssf?.parse_date_code ? ssf.parse_date_code(serial) : null;
    if (!parsed || !parsed.y || !parsed.m || !parsed.d) {
      const totalSeconds = Math.round((serial - 25569) * 86400);
      const dUtc = new Date(totalSeconds * 1000);
      const y = dUtc.getUTCFullYear();
      const m = String(dUtc.getUTCMonth() + 1).padStart(2, "0");
      const d = String(dUtc.getUTCDate()).padStart(2, "0");
      const hh = String(dUtc.getUTCHours()).padStart(2, "0");
      const mm = String(dUtc.getUTCMinutes()).padStart(2, "0");
      const ss = String(dUtc.getUTCSeconds()).padStart(2, "0");
      return hh === "00" && mm === "00" && ss === "00"
        ? `${y}-${m}-${d}`
        : `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
    }
    const y = String(parsed.y).padStart(4, "0");
    const m = String(parsed.m).padStart(2, "0");
    const d = String(parsed.d).padStart(2, "0");
    const hh = String(parsed.H || 0).padStart(2, "0");
    const mm = String(parsed.M || 0).padStart(2, "0");
    const ss = String(Math.round(parsed.S || 0)).padStart(2, "0");
    return hh === "00" && mm === "00" && ss === "00"
      ? `${y}-${m}-${d}`
      : `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
  }

  private static extractWorksheetRows(worksheet: any, XLSX: any): any[][] {
    if (!worksheet || !worksheet["!ref"]) return [];
    const range = XLSX.utils.decode_range(worksheet["!ref"]);
    const rows: any[][] = [];

    for (let r = range.s.r; r <= range.e.r; r++) {
      const row: any[] = [];
      let hasContent = false;
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = worksheet[addr];
        if (!cell || cell.t === "z" || cell.t === "e") {
          row.push("");
          continue;
        }

        let value = "";
        if (cell.t === "s") {
          value = this.stripBom(String(cell.v ?? "")).replace(/\r/g, "");
        } else if (cell.t === "b") {
          value = cell.v ? "TRUE" : "FALSE";
        } else if (cell.t === "d" && cell.v instanceof Date && !isNaN(cell.v.getTime())) {
          const dt = cell.v;
          const y = dt.getFullYear();
          const m = String(dt.getMonth() + 1).padStart(2, "0");
          const d = String(dt.getDate()).padStart(2, "0");
          const hh = String(dt.getHours()).padStart(2, "0");
          const mm = String(dt.getMinutes()).padStart(2, "0");
          const ss = String(dt.getSeconds()).padStart(2, "0");
          value = hh === "00" && mm === "00" && ss === "00"
            ? `${y}-${m}-${d}`
            : `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
        } else if (cell.t === "n" && typeof cell.v === "number") {
          if (cell.v >= 36526 && cell.v <= 73050 && this.isDateNumberFormat(cell.z)) {
            value = this.formatSerialToIso(cell.v, XLSX.SSF);
          } else if (typeof cell.w === "string" && /^0\d+$/.test(cell.w.trim())) {
            // Preserve leading-zero numeric IDs (e.g., kode posko / no laporan)
            value = cell.w.trim();
          } else if (typeof cell.w === "string" && this.isDateNumberFormat(cell.z) && cell.v < 1) {
            value = cell.w.trim();
          } else {
            value = String(cell.v);
          }
        } else {
          value = String(cell.w ?? cell.v ?? "");
        }

        if (value.trim() !== "") hasContent = true;
        row.push(value);
      }

      if (hasContent) {
        rows.push(row);
      }
    }

    return rows;
  }

  /**
   * Primary fetch strategy: download the entire workbook once via /export?format=xlsx.
   * Advantages:
   * - 1 atomic HTTP request (consistent snapshot across WO/PO/PETUGAS/ULP/POSKO/REGU)
   * - Exact sheet names (eliminates gviz's silent fallback to sheet 0 for missing tabs)
   * - No gviz mixed-type column dropping
   * - Unambiguous date extraction (eliminates DD/MM vs MM/DD flip-flops)
   */
  private static async fetchWorkbookViaXlsx(bypassCache: boolean): Promise<Partial<Record<SheetKey, any[][]>> | null> {
    if (!bypassCache && Date.now() < this.xlsxDisabledUntil) {
      return null;
    }

    const cacheBust = bypassCache ? `&_t=${Date.now()}` : "";
    const url = `https://docs.google.com/spreadsheets/d/${this.SPREADSHEET_ID}/export?format=xlsx${cacheBust}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30_000);

    try {
      const response = await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
        redirect: "follow",
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        // Avoid stalling every 30s background poll on non-retryable responses (e.g. 401/403/404)
        if (!RETRYABLE_STATUS_CODES.has(response.status)) {
          this.xlsxDisabledUntil = Date.now() + 5 * 60_000;
        }
        return null;
      }

      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("text/html")) {
        this.xlsxDisabledUntil = Date.now() + 5 * 60_000;
        return null;
      }

      const buffer = await response.arrayBuffer();
      if (!buffer || buffer.byteLength < 100) {
        return null;
      }

      // Check ZIP magic bytes ("PK") — XLSX files are ZIP archives
      const magic = new Uint8Array(buffer, 0, 2);
      if (magic[0] !== 0x50 || magic[1] !== 0x4b) {
        this.xlsxDisabledUntil = Date.now() + 5 * 60_000;
        return null;
      }

      const XLSX = await import("xlsx");
      const workbook = XLSX.read(buffer, {
        type: "array",
        cellStyles: false,
        cellFormula: false,
        cellNF: true,
        cellText: true,
        cellDates: false,
      });

      if (!workbook || !Array.isArray(workbook.SheetNames) || workbook.SheetNames.length === 0) {
        return null;
      }

      const availableMap = new Map<string, string>();
      for (const name of workbook.SheetNames) {
        availableMap.set(this.normalizeSheetTitle(name), name);
      }

      const result: Partial<Record<SheetKey, any[][]>> = {};
      for (const config of SHEET_CONFIGS) {
        // Exact match first, then alias match
        let matchedName = workbook.SheetNames.find(
          (n) => n.trim().toUpperCase() === config.sheetName.toUpperCase()
        );
        if (!matchedName) {
          for (const alias of config.aliases) {
            const found = availableMap.get(this.normalizeSheetTitle(alias));
            if (found) {
              matchedName = found;
              break;
            }
          }
        }

        if (matchedName && workbook.Sheets[matchedName]) {
          result[config.key] = this.extractWorksheetRows(workbook.Sheets[matchedName], XLSX);
        } else if (!config.required) {
          // Confirmed absent in workbook — safe empty array (do NOT keep stale wrong-sheet data)
          result[config.key] = [];
        }
      }

      // Sanity check: at least one core sheet (WO or PO) must be present and non-empty
      const hasCoreData =
        this.hasMeaningfulRows(result.WO) ||
        this.hasMeaningfulRows(result.PO);

      if (!hasCoreData) {
        return null;
      }

      // Re-enable XLSX if it succeeded
      this.xlsxDisabledUntil = 0;
      return result;
    } catch {
      clearTimeout(timeoutId);
      // Likely CORS blocked or transient network abort; back off briefly before retrying XLSX
      this.xlsxDisabledUntil = Date.now() + 2 * 60_000;
      return null;
    }
  }

  /**
   * Fetch a single sheet via Google Visualization CSV with retry + exponential backoff.
   * Returns `null` on failure (distinct from `[]` for legitimately empty sheet).
   */
  private static async fetchSheetCsvWithRetry(
    sheetName: string | null,
    bypassCache: boolean,
    maxAttempts = 3
  ): Promise<{ rows: any[][]; signature: string } | null> {
    const queryBase = sheetName
      ? `tqx=out:csv&headers=0&sheet=${encodeURIComponent(sheetName)}`
      : `tqx=out:csv&headers=0`;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const cacheBust = bypassCache || attempt > 1 ? `&_t=${Date.now()}_${attempt}` : "";
      const url = `https://docs.google.com/spreadsheets/d/${this.SPREADSHEET_ID}/gviz/tq?${queryBase}${cacheBust}`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), attempt === 1 ? 20_000 : 28_000);

      try {
        const response = await fetch(url, {
          cache: "no-store",
          signal: controller.signal,
          headers: {
            Accept: "text/csv,text/plain;q=0.9,*/*;q=0.8",
          },
        });
        clearTimeout(timeoutId);

        if (!response.ok) {
          if (RETRYABLE_STATUS_CODES.has(response.status) && attempt < maxAttempts) {
            const backoff = 450 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
            await this.sleep(backoff);
            continue;
          }
          return null;
        }

        const csvText = await response.text();
        if (this.isValidHtmlOrErrorResponse(csvText)) {
          if (attempt < maxAttempts) {
            const backoff = 500 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
            await this.sleep(backoff);
            continue;
          }
          return null;
        }

        const rows = await this.parseCsvText(csvText);
        const signature = this.computeRowsSignature(rows);
        return { rows, signature };
      } catch {
        clearTimeout(timeoutId);
        if (attempt < maxAttempts) {
          const backoff = 450 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
          await this.sleep(backoff);
          continue;
        }
      }
    }

    return null;
  }

  private static async runWithConcurrency<T, R>(
    items: T[],
    limit: number,
    workerFn: (item: T) => Promise<R>
  ): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let cursor = 0;

    const runWorker = async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await workerFn(items[idx]);
      }
    };

    const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
    await Promise.all(workers);
    return results;
  }

  private static looksLikeWoOrPoSheet(rows: any[][]): boolean {
    if (!rows || rows.length === 0) return false;
    const { colIndices } = this.findHeaderAndCols(rows, ["no laporan", "no tugas", "apkt status", "rpt", "rct"]);
    const matchedCount = colIndices.filter((i) => i !== -1).length;
    return matchedCount >= 2;
  }

  private static async fetchSheetsViaCsvFallback(
    configsToFetch: SheetConfig[],
    bypassCache: boolean
  ): Promise<{ fetched: Partial<Record<SheetKey, { rows: any[][]; signature: string }>>; failedKeys: SheetKey[] }> {
    const fetched: Partial<Record<SheetKey, { rows: any[][]; signature: string }>> = {};
    const failedKeys: SheetKey[] = [];

    // Only fetch default first tab signature when we actually need to validate an optional sheet
    // (avoids downloading the largest tab twice on routine 30s WO/PO refreshes)
    const needsOptionalCheck = configsToFetch.some((c) => !c.required);
    const defaultTab = needsOptionalCheck ? await this.fetchSheetCsvWithRetry(null, bypassCache, 2) : null;
    const defaultTabSignature = defaultTab?.signature || "";

    // Fetch required sheets first (WO, PO, PETUGAS, ULP, POSKO), then optional sheets, max 3 concurrent
    const ordered = [...configsToFetch].sort((a, b) => Number(b.required) - Number(a.required));

    await this.runWithConcurrency(ordered, 3, async (cfg) => {
      let result = await this.fetchSheetCsvWithRetry(cfg.sheetName, bypassCache, cfg.required ? 3 : 2);

      // If missing or silently fell back to tab 0 for an optional sheet, verify against known tab signatures
      if (result && !cfg.required) {
        const knownWoSig = fetched.WO?.signature || this.sheetCache.get("WO")?.signature || "";
        const knownPoSig = fetched.PO?.signature || this.sheetCache.get("PO")?.signature || "";
        const matchesDefault = Boolean(defaultTabSignature && result.signature === defaultTabSignature);
        const matchesCoreWo = Boolean(knownWoSig && result.signature === knownWoSig);
        const matchesCorePo = Boolean(knownPoSig && result.signature === knownPoSig);
        const looksWrong =
          (cfg.key === "REGU" || cfg.key === "ANOMALI" || cfg.key === "CCTV_DATA") &&
          this.looksLikeWoOrPoSheet(result.rows);

        if (matchesDefault || matchesCoreWo || matchesCorePo || looksWrong) {
          // Optional sheet likely does not exist (gviz returned tab 0 instead)
          result = { rows: [], signature: "absent" };
        }
      }

      if (!result) {
        // For core sheets whose name might match tab 0, allow fallback if required and matches default tab header
        failedKeys.push(cfg.key);
        return;
      }

      if (cfg.required && result.rows.length === 0) {
        failedKeys.push(cfg.key);
        return;
      }

      fetched[cfg.key] = result;
    });

    return { fetched, failedKeys };
  }

  private static async acquireAllSheets(bypassCache: boolean, generation: number): Promise<FetchBatchResult> {
    await this.hydrateFromIndexedDb();
    const now = Date.now();
    const toPersist: Array<{ key: SheetKey; rows: any[][]; fetchedAt: number }> = [];
    const staleSheets: string[] = [];
    let anyNetworkSucceeded = false;

    // 1. Try single-request XLSX workbook first (atomic, exact tab names, no gviz mixed-type loss)
    const xlsxResult = await this.fetchWorkbookViaXlsx(bypassCache);
    if (xlsxResult) {
      anyNetworkSucceeded = true;
      for (const cfg of SHEET_CONFIGS) {
        const incoming = xlsxResult[cfg.key];
        if (incoming !== undefined && (this.isValidCachedRowsForSheet(cfg.key, incoming) || !cfg.required)) {
          const sig = this.computeRowsSignature(incoming);
          if (generation === this.fetchGeneration) {
            this.sheetCache.set(cfg.key, { rows: incoming, fetchedAt: now, signature: sig });
            if (cfg.key === "PETUGAS" && incoming.length > 1) {
              this.petugasCache = { rows: incoming, fetchedAt: now };
            }
            if (cfg.key === "ULP" && incoming.length > 1) {
              this.ulpCache = { rows: incoming, fetchedAt: now };
            }
          }
          if (this.hasMeaningfulRows(incoming)) {
            toPersist.push({ key: cfg.key, rows: incoming, fetchedAt: now });
          }
        } else {
          // Required sheet missing/empty in workbook — keep last known good if available
          if (this.sheetCache.has(cfg.key)) {
            staleSheets.push(cfg.key);
          }
        }
      }
    } else {
      // 2. Fallback: resilient per-sheet GViz CSV with concurrency limit, retry & wrong-sheet detection
      const configsToFetch = SHEET_CONFIGS.filter((cfg) => {
        if (bypassCache) return true;
        const cached = this.sheetCache.get(cfg.key);
        if (!cached || !this.isValidCachedRowsForSheet(cfg.key, cached.rows)) {
          // Allow optional absent sheets to stay cached briefly
          if (!cfg.required && cached && cached.signature === "absent" && now - cached.fetchedAt < cfg.cacheTtlMs) {
            return false;
          }
          return true;
        }
        return now - cached.fetchedAt >= cfg.cacheTtlMs;
      });

      const { fetched, failedKeys } = await this.fetchSheetsViaCsvFallback(configsToFetch, bypassCache);
      const failedSet = new Set(failedKeys);

      for (const cfg of configsToFetch) {
        const item = fetched[cfg.key];
        if (item && !failedSet.has(cfg.key)) {
          anyNetworkSucceeded = true;
          if (generation === this.fetchGeneration) {
            this.sheetCache.set(cfg.key, { rows: item.rows, fetchedAt: now, signature: item.signature });
            if (cfg.key === "PETUGAS" && item.rows.length > 1) {
              this.petugasCache = { rows: item.rows, fetchedAt: now };
            }
            if (cfg.key === "ULP" && item.rows.length > 1) {
              this.ulpCache = { rows: item.rows, fetchedAt: now };
            }
          }
          if (this.hasMeaningfulRows(item.rows)) {
            toPersist.push({ key: cfg.key, rows: item.rows, fetchedAt: now });
          }
        } else {
          // Preserve last known good data on failure — never poison caches with []
          if (cfg.required) {
            staleSheets.push(cfg.key);
          }
        }
      }
    }

    if (generation === this.fetchGeneration && toPersist.length > 0) {
      this.persistUpdatedSheets(toPersist);
    }

    const getRows = (key: SheetKey): any[][] => this.sheetCache.get(key)?.rows || [];
    const data: RawSheetsSnapshot = {
      woRows: getRows("WO"),
      poRows: getRows("PO"),
      petugasRows: getRows("PETUGAS"),
      ulpRows: getRows("ULP"),
      poskoRows: getRows("POSKO"),
      ratingRows: getRows("RATING"),
      cctvDataRows: getRows("CCTV_DATA"),
      reguRows: getRows("REGU"),
      anomaliRows: getRows("ANOMALI"),
    };

    const hasAnyCore = this.hasMeaningfulRows(data.woRows) || this.hasMeaningfulRows(data.poRows);
    if (!hasAnyCore && !anyNetworkSucceeded) {
      throw new Error(
        "Gagal membaca Google Sheets (koneksi terputus, timeout, atau spreadsheet belum dipublikasikan/dibagikan)."
      );
    }

    const syncWarning = staleSheets.length > 0
      ? `Sebagian sheet gagal diperbarui (${staleSheets.join(", ")}). Menampilkan data tersimpan terakhir.`
      : undefined;

    return { data, staleSheets, syncWarning };
  }

  private static cleanName(name: any): string {
    return String(name || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  private static normalizeForMatch(str: string): string {
    return String(str || "").toUpperCase().replace(/[^A-Z0-9]/g, "").trim();
  }

  private static parseNumericValue(value: any): number | null {
    if (value === null || value === undefined) return null;
    if (typeof value === "number") return isNaN(value) ? null : value;

    let s = String(value).replace(/\u00a0/g, " ").trim();
    if (!s || s === "-" || s.toLowerCase() === "null") return null;

    // Remove trailing units like "menit", "mnt", "min"
    s = s.replace(/\s*(menit|mnt|min|m)$/i, "").replace(/\s+/g, "");
    if (!s) return null;

    const hasComma = s.includes(",");
    const hasDot = s.includes(".");

    if (hasComma && hasDot) {
      // Whichever separator appears last is the decimal separator
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
        s = s.replace(/\./g, "").replace(",", ".");
      } else {
        s = s.replace(/,/g, "");
      }
    } else if (hasComma) {
      // Single comma with Indonesian decimal format (e.g., "30,5" or "12,34")
      const commaCount = (s.match(/,/g) || []).length;
      if (commaCount === 1) {
        s = s.replace(",", ".");
      } else {
        s = s.replace(/,/g, "");
      }
    }

    const num = parseFloat(s);
    return isNaN(num) || !isFinite(num) ? null : num;
  }

  private static isSaneYear(year: number): boolean {
    const maxYear = new Date().getFullYear() + 2;
    return year >= 2000 && year <= maxYear;
  }

  private static parseSheetDate(dateStr: string): Date | null {
    if (!dateStr) return null;

    let cleanStr = String(dateStr).replace(/^\uFEFF/, "").trim();
    if (!cleanStr || cleanStr === "-") return null;

    // 0. Handle Excel/Google Sheets serial dates strictly in 2000–2100 range (36526..73050)
    const normalizedSerial = cleanStr.replace(",", ".");
    if (/^\d{5}(\.\d+)?$/.test(normalizedSerial)) {
      const serial = parseFloat(normalizedSerial);
      if (serial >= 36526 && serial <= 73050) {
        const totalSeconds = Math.round((serial - 25569) * 86400);
        const dUtc = new Date(totalSeconds * 1000);
        return new Date(
          dUtc.getUTCFullYear(),
          dUtc.getUTCMonth(),
          dUtc.getUTCDate(),
          dUtc.getUTCHours(),
          dUtc.getUTCMinutes(),
          dUtc.getUTCSeconds()
        );
      }
      return null;
    }

    // 1. Handle Google Sheets JSON date format: Date(2026,3,11,14,30,0)
    if (cleanStr.startsWith("Date(")) {
      const matches = cleanStr.match(/\d+/g);
      if (matches && matches.length >= 3) {
        const y = parseInt(matches[0], 10);
        if (!this.isSaneYear(y)) return null;
        return new Date(
          y,
          parseInt(matches[1], 10),
          parseInt(matches[2], 10),
          matches[3] ? parseInt(matches[3], 10) : 0,
          matches[4] ? parseInt(matches[4], 10) : 0,
          matches[5] ? parseInt(matches[5], 10) : 0
        );
      }
    }

    // 1b. Handle ISO-8601 strings (e.g., 2026-04-03T14:30:00.000Z or 2026-04-03T14:30:00+07:00)
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(cleanStr)) {
      const isoDate = new Date(cleanStr);
      if (!isNaN(isoDate.getTime()) && this.isSaneYear(isoDate.getFullYear())) {
        return isoDate;
      }
    }

    // 2. Remove ONLY actual leading day names (never strip month names like "April", "Mar", "Mei")
    cleanStr = cleanStr
      .replace(DAY_NAME_REGEX, "")
      .replace(/[,()\\]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    if (!cleanStr) return null;

    // 3. Try to isolate time (e.g., "19:44:56", "10:00 PM", "10.00.00")
    let timePart: string | undefined;

    const timeMatch =
      cleanStr.match(/\s+(\d{1,2}[:.]\d{1,2}(?:[:.]\d{1,2})?(?:\s*(?:[AaPp][Mm]))?)(?:\s*[a-zA-Z]{2,})?$/) ||
      cleanStr.match(/(\d{1,2}:\d{1,2}(?:[:.]\d{1,2})?(?:\s*(?:[AaPp][Mm]))?)(?:\s*[a-zA-Z]{2,})?$/);

    if (timeMatch) {
      const fullMatch = timeMatch[0];
      timePart = timeMatch[1];
      if (timePart) {
        cleanStr = cleanStr.replace(fullMatch, "").trim();
      }
    }

    // 4. Extract numeric / month parts from the remaining date string
    const dateParts = cleanStr.split(/[-/. ]+/).filter((p) => p.length > 0);

    let d = 1, m = 1, y = 1970;
    const months: Record<string, number> = {
      jan: 0, januari: 0, january: 0, "01": 0,
      feb: 1, februari: 1, february: 1, "02": 1,
      mar: 2, maret: 2, march: 2, mrt: 2, "03": 2,
      apr: 3, april: 3, "04": 3,
      mei: 4, may: 4, "05": 4,
      jun: 5, juni: 5, june: 5, "06": 5,
      jul: 6, juli: 6, july: 6, "07": 6,
      agu: 7, agustus: 7, aug: 7, august: 7, agt: 7, "08": 7, agh: 7,
      sep: 8, sept: 8, september: 8, "09": 8,
      okt: 9, oktober: 9, oct: 9, october: 9, "10": 9,
      nov: 10, november: 10, "11": 10,
      des: 11, desember: 11, dec: 11, december: 11, "12": 11,
    };

    if (dateParts.length >= 3) {
      const p1 = dateParts[0].toLowerCase();
      const p2 = dateParts[1].toLowerCase();
      const p3 = dateParts[2].toLowerCase();

      // Case 1: YYYY MM DD
      if (p1.length === 4 && /^\d{4}$/.test(p1)) {
        y = parseInt(p1, 10);
        if (months[p2] !== undefined) {
          m = months[p2] + 1;
          d = parseInt(p3, 10);
        } else {
          m = parseInt(p2, 10);
          d = parseInt(p3, 10);
        }
      }
      // Case 2: DD MM YYYY or MM DD YYYY
      else {
        y = parseInt(p3, 10);
        if (p3.length === 2 && /^\d{2}$/.test(p3)) {
          y = (y > 70 ? 1900 : 2000) + y;
        }

        if (months[p1] !== undefined) {
          m = months[p1] + 1;
          d = parseInt(p2, 10);
        } else if (months[p2] !== undefined) {
          m = months[p2] + 1;
          d = parseInt(p1, 10);
        } else {
          d = parseInt(p1, 10);
          m = parseInt(p2, 10);
        }
      }

      // Hybrid swap if month > 12
      if (m > 12 && d <= 12) {
        const tmp = m;
        m = d;
        d = tmp;
      }

      if (!this.isSaneYear(y)) return null;

      let hh = 0, mm = 0, ss = 0;
      if (timePart) {
        const isPM = /pm/i.test(timePart);
        const isAM = /am/i.test(timePart);
        const tParts = timePart.replace(/[apm\s]/ig, "").split(/[:.]+/).filter((x) => x.length > 0);
        if (tParts.length >= 2) {
          hh = parseInt(tParts[0], 10);
          mm = parseInt(tParts[1], 10);
          ss = tParts[2] ? parseInt(tParts[2], 10) : 0;
          if (hh < 12 && isPM) hh += 12;
          if (hh === 12 && isAM) hh = 0;
        }
      } else if (dateParts.length >= 5) {
        const ph = parseInt(dateParts[3], 10);
        const pm = parseInt(dateParts[4], 10);
        const ps = dateParts[5] ? parseInt(dateParts[5], 10) : 0;
        if (!isNaN(ph) && !isNaN(pm) && ph >= 0 && ph < 24 && pm >= 0 && pm < 60) {
          hh = ph;
          mm = pm;
          ss = ps;
        }
      }

      if (!isNaN(d) && !isNaN(m) && !isNaN(y) && m > 0 && m <= 12 && d > 0 && d <= 31) {
        const date = new Date(y, m - 1, d, hh, mm, ss);
        if (!isNaN(date.getTime()) && date.getMonth() === m - 1 && date.getDate() === d) {
          return date;
        }
      }
    }

    // Default JS Date parsing fallback (strictly guarded by sane year range)
    const dObj = new Date(dateStr);
    if (!isNaN(dObj.getTime()) && this.isSaneYear(dObj.getFullYear())) {
      return dObj;
    }

    return null;
  }

  private static countDataRows(rows: any[][], headerIdx: number): number {
    if (!rows || rows.length <= headerIdx + 1) return 0;
    let count = 0;
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const row = rows[i];
      if (Array.isArray(row) && row.some((cell) => cell !== undefined && String(cell).trim() !== "")) {
        count++;
      }
    }
    return count;
  }

  private static findLatestDateDynamic(rows: any[][], headerIdx: number, preferredColIdx: number): string {
    if (!rows || rows.length <= headerIdx + 1) return "-";
    let latest: Date | null = null;

    if (preferredColIdx !== -1) {
      for (let i = headerIdx + 1; i < rows.length; i++) {
        const row = rows[i];
        if (!Array.isArray(row) || row.length <= preferredColIdx) continue;
        const val = String(row[preferredColIdx] || "").trim();
        if (!val) continue;
        const parsed = this.parseSheetDate(val);
        if (parsed && !isNaN(parsed.getTime())) {
          if (!latest || parsed.getTime() > latest.getTime()) {
            latest = parsed;
          }
        }
      }
    }

    if (!latest) {
      for (let i = headerIdx + 1; i < rows.length; i++) {
        const row = rows[i];
        if (!Array.isArray(row)) continue;
        for (let j = 0; j < row.length; j++) {
          const val = String(row[j] || "").trim();
          if (!val || val.length > 30 || val.length < 5) continue;
          const parsed = this.parseSheetDate(val);
          if (parsed && !isNaN(parsed.getTime())) {
            if (!latest || parsed.getTime() > latest.getTime()) {
              latest = parsed;
            }
          }
        }
      }
    }

    if (latest) {
      const d = latest.getDate().toString().padStart(2, "0");
      const m = (latest.getMonth() + 1).toString().padStart(2, "0");
      const y = latest.getFullYear();
      return `${d}/${m}/${y}`;
    }
    return "-";
  }

  private static findLatestDateDynamicFromFiltered(rows: any[][], colIdx: number): string {
    if (!rows || rows.length === 0 || colIdx === -1) return "-";
    let latest: Date | null = null;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length <= colIdx) continue;
      const val = String(row[colIdx] || "").trim();
      if (!val) continue;
      const parsed = this.parseSheetDate(val);
      if (parsed && !isNaN(parsed.getTime())) {
        if (!latest || parsed.getTime() > latest.getTime()) {
          latest = parsed;
        }
      }
    }

    if (latest) {
      const d = latest.getDate().toString().padStart(2, "0");
      const m = (latest.getMonth() + 1).toString().padStart(2, "0");
      const y = latest.getFullYear();
      return `${d}/${m}/${y}`;
    }
    return "-";
  }

  private static matchHeaderColumn(row: string[], target: string): number {
    const t = target.toLowerCase().trim();
    // 1. Exact match always wins
    const exactIdx = row.indexOf(t);
    if (exactIdx !== -1) return exactIdx;

    if (t === "nama petugas" || t === "name") {
      let idx = row.findIndex((h) => h.includes("nama") && h.includes("petugas"));
      if (idx !== -1) return idx;
      idx = row.findIndex((h) => h === "petugas" || h === "nama petugas" || h === "name" || h === "nama");
      if (idx !== -1) return idx;
      return row.findIndex(
        (h) => h.includes("nama") && !h.includes("regu") && !h.includes("pelapor") && !h.includes("ulp") && !h.includes("posko") && !h.includes("unit")
      );
    }
    if (t === "cctv") {
      return row.findIndex((h) => h === "cctv" || h.includes("cctv"));
    }
    if (t === "ulp id" || t === "ulpid") {
      return row.findIndex((h) => h === "ulpid" || h === "ulp_id" || h === "ulp id");
    }
    if (t === "ulp") {
      let idx = row.findIndex((h) => h === "ulp" || h === "nama ulp" || h === "unit");
      if (idx !== -1) return idx;
      idx = row.findIndex((h) => h.includes("ulp") && !h.includes("id"));
      if (idx !== -1) return idx;
      return row.findIndex((h) => h === "posko" || (h.includes("posko") && !h.includes("id")));
    }
    if (t === "kantor") {
      return row.findIndex((h) => h === "kantor" || h.includes("kantor"));
    }
    if (t === "unit") {
      return row.findIndex((h) => h === "unit" || (h.includes("unit") && !h.includes("id")));
    }
    if (t === "tgl lapor") {
      return row.findIndex((h) => h === "tgl lapor" || h.includes("tgl lapor") || h.includes("tanggal lapor"));
    }
    if (t === "tgl lap") {
      return row.findIndex((h) => h === "tgl lap" || h.includes("tgl lap"));
    }
    if (t === "tgl") {
      let idx = row.findIndex((h) => h === "tgl" || h === "tanggal" || h === "date");
      if (idx !== -1) return idx;
      idx = row.findIndex((h) => h.includes("tgl lap") || h.includes("tanggal lap"));
      if (idx !== -1) return idx;
      return row.findIndex((h) => h.includes("tanggal") || h.includes("date") || h.includes("tgl"));
    }
    if (t === "tanggal") {
      let idx = row.findIndex((h) => h === "tanggal" || h === "tgl" || h === "date");
      if (idx !== -1) return idx;
      return row.findIndex((h) => h.includes("tanggal") || h.includes("date") || h.includes("tgl"));
    }
    if (t === "no laporan" || t === "no tugas") {
      return row.findIndex(
        (h) =>
          (h.includes("no") && (h.includes("lap") || h.includes("tug"))) ||
          h === "id" ||
          h.includes("laporan id") ||
          h.includes("id laporan") ||
          h.includes("task id") ||
          h.includes("id tugas")
      );
    }
    if (t === "apkt status" || t === "status apkt") {
      return row.findIndex((h) => h.includes("status") && h.includes("apkt"));
    }
    if (t === "nama regu") {
      return row.findIndex((h) => h === "nama regu" || h === "regu" || h.includes("regu") || h.includes("team"));
    }
    if (t === "rating") {
      return row.findIndex((h) => h === "rating" || h.includes("bintang") || h.includes("skor") || h.startsWith("star"));
    }
    if (t === "check in petugas") {
      return row.findIndex((h) => h.includes("check in") && h.includes("petugas"));
    }
    if (t === "tgl penugasan regu") {
      return row.findIndex((h) => h === "tgl penugasan regu" || (h.includes("tgl") && (h.includes("penugasan") || h.includes("assign"))));
    }
    if (t === "tgl dalam perjalanan") {
      return row.findIndex((h) => h === "tgl dalam perjalanan" || (h.includes("tgl") && h.includes("perjalanan")));
    }
    if (t === "tgl nyala") {
      return row.findIndex((h) => h === "tgl nyala" || (h.includes("tgl") && h.includes("nyala")));
    }
    if (t === "check out petugas") {
      return row.findIndex((h) => h.includes("check out") && h.includes("petugas"));
    }
    if (t === "tgl pengerjaan") {
      return row.findIndex((h) => h.includes("tgl") && h.includes("pengerjaan"));
    }
    if (t === "tgl selesai") {
      return row.findIndex((h) => h.includes("tgl") && h.includes("selesai"));
    }
    if (t === "sumber laporan" || t === "sumber lapor") {
      return row.findIndex((h) => h.includes("sumber") && (h.includes("lapor") || h.includes("src")));
    }
    if (t === "rpt") {
      return row.findIndex((h) => h === "rpt" || h.includes("rpt"));
    }
    if (t === "rct") {
      return row.findIndex((h) => h === "rct" || h.includes("rct"));
    }
    if (t === "poskoid" || t === "posko_id") {
      return row.findIndex((h) => h === "poskoid" || h === "posko_id" || h === "posko id");
    }
    if (t === "posko") {
      return row.findIndex((h) => h === "posko" || (h.includes("posko") && !h.includes("id")));
    }

    return -1;
  }

  private static findHeaderAndCols(rows: any[][], targets: string[]) {
    if (!rows || rows.length === 0) return { headerRowIdx: -1, colIndices: targets.map(() => -1) };
    let bestRowIdx = -1;
    let bestIndices = targets.map(() => -1);
    let maxMatches = 0;

    const scanLimit = Math.min(rows.length, 30);
    for (let r = 0; r < scanLimit; r++) {
      if (!Array.isArray(rows[r])) continue;
      const row = rows[r].map((h: any) => this.cleanHeaderCell(h));
      const nonEmptyCells = row.filter((c) => c !== "").length;
      if (nonEmptyCells === 0) continue;

      const indices = targets.map((target) => this.matchHeaderColumn(row, target));
      const matchedIndices = new Set(indices.filter((i) => i !== -1));
      const matches = matchedIndices.size;

      if (matches > maxMatches) {
        maxMatches = matches;
        bestRowIdx = r;
        bestIndices = indices;
      }
      if (matches === targets.length) break;
    }

    return maxMatches > 0
      ? { headerRowIdx: bestRowIdx, colIndices: bestIndices }
      : { headerRowIdx: -1, colIndices: targets.map(() => -1) };
  }

  private static isValidRegu(ulpName: string, reguValue: string): boolean {
    const ulpToReguMap: Record<string, string> = {
      PADANG: "PADANG",
      SIJUNJUNG: "SIJUNJUNG",
      SAWAHLUNTO: "SAWAH LUNTO",
      SILUNGKANG: "SILUNGKANG",
      MUARALABUH: "MUARA LABUH",
      SITIUNG: "SITIUNG",
      SINGKARAK: "SINGKARAK",
      KAYUARO: "KAYU ARO",
      SUNGAIRUMBAI: "SUNGAI RUMBAI",
    };
    const nUlp = this.normalizeForMatch(ulpName);
    const nRegu = this.normalizeForMatch(reguValue);
    const expectedRegu = ulpToReguMap[nUlp];
    if (!expectedRegu) return true;
    return nRegu === this.normalizeForMatch(expectedRegu);
  }

  static async triggerAppsScriptSync(): Promise<boolean> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5_000);
    try {
      const url =
        (import.meta as any).env?.VITE_APPS_SCRIPT_URL ||
        "https://script.google.com/macros/s/AKfycbwE-W6RAONGfJFCchZFL6FjBFpK25S1tA6cJQhdrVjkz5eLIYcR2rWCFdriakC7tpakmw/exec";
      await fetch(url, {
        method: "GET",
        mode: "no-cors",
        cache: "no-store",
        signal: controller.signal,
      });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  static async fetchData(startDate?: string, endDate?: string, selectedUlp?: string, bypassCache = false): Promise<DashboardData> {
    const allRegusInUlp = new Map<string, Set<string>>(); // ULP -> Set of Regus

    const now = Date.now();
    let woRows: any[][],
      poRows: any[][],
      petugasRows: any[][],
      ulpRows: any[][],
      poskoRows: any[][],
      ratingRows: any[][],
      cctvDataRows: any[][] = [],
      reguRows: any[][] = [],
      anomaliRows: any[][] = [];
    let staleSheets: string[] = [];
    let syncWarning: string | undefined;
    const woOverSlaRptList: any[][] = [];

    // 1. DATA ACQUISITION (Memory Cache, IndexedDB-backed resilience, atomic XLSX or resilient GViz CSV)
    const canUseRawCache =
      !bypassCache &&
      this.rawDataCache &&
      now - this.rawDataCache.timestamp < 30_000 &&
      (this.hasMeaningfulRows(this.rawDataCache.data.woRows) || this.hasMeaningfulRows(this.rawDataCache.data.poRows));

    if (canUseRawCache) {
      const cached = this.rawDataCache!.data;
      woRows = cached.woRows;
      poRows = cached.poRows;
      petugasRows = cached.petugasRows;
      ulpRows = cached.ulpRows;
      poskoRows = cached.poskoRows;
      ratingRows = cached.ratingRows;
      cctvDataRows = cached.cctvDataRows || [];
      reguRows = cached.reguRows || [];
      anomaliRows = cached.anomaliRows || [];
      staleSheets = this.rawDataCache!.staleSheets;
      syncWarning = this.rawDataCache!.syncWarning;
    } else {
      if (bypassCache) {
        // Bump generation so a stale hanging request cannot overwrite this fresh sync
        this.fetchGeneration++;
        this.inFlightFetch = null;
        this.rawDataCache = null;
        this.xlsxDisabledUntil = 0;
      }

      if (!this.inFlightFetch) {
        const gen = this.fetchGeneration;
        const promise = this.acquireAllSheets(bypassCache, gen).finally(() => {
          if (this.inFlightFetch && this.inFlightFetch.gen === gen) {
            this.inFlightFetch = null;
          }
        });
        this.inFlightFetch = { gen, promise };
      }

      const activeGen = this.inFlightFetch.gen;
      const result = await this.inFlightFetch.promise;
      woRows = result.data.woRows;
      poRows = result.data.poRows;
      petugasRows = result.data.petugasRows;
      ulpRows = result.data.ulpRows;
      poskoRows = result.data.poskoRows;
      ratingRows = result.data.ratingRows;
      cctvDataRows = result.data.cctvDataRows || [];
      reguRows = result.data.reguRows || [];
      anomaliRows = result.data.anomaliRows || [];
      staleSheets = result.staleSheets;
      syncWarning = result.syncWarning;

      if (activeGen === this.fetchGeneration && (this.hasMeaningfulRows(woRows) || this.hasMeaningfulRows(poRows))) {
        this.rawDataCache = {
          data: result.data,
          timestamp: Date.now(),
          staleSheets,
          syncWarning,
        };
      }
    }

    const validRegusSet = new Set<string>();
    // Data pendukung tabel REKAPITULASI KINERJA PER REGU dan kolom REGU
    type Stat = { total: number; cctv: number };
    const allWoRows: any[][] = [];
    const allPoRows: any[][] = [];
    const reguWoStats = new Map<string, Stat>();
    const reguPoStats = new Map<string, Stat>();
    const reguUlpCounts = new Map<string, Map<string, number>>();
    const officerReguCounts = new Map<string, Map<string, number>>();
    const reguDisplayMap = new Map<string, string>();
    const reguSheetUlpId = new Map<string, string>();

    if (reguRows && reguRows.length > 0) {
      const { headerRowIdx: reguHeaderIdx, colIndices: reguCols } = this.findHeaderAndCols(reguRows, ["nama regu", "name", "ulp id", "ulp"]);
      const reguDataStart = reguHeaderIdx !== -1 ? reguHeaderIdx + 1 : 0;
      const nameIdx = reguCols[0] !== -1 ? reguCols[0] : reguCols[1];
      const ulpIdIdx = reguCols[2] !== -1 ? reguCols[2] : reguCols[3];

      if (nameIdx !== -1) {
        reguRows.slice(reguDataStart).forEach((row) => {
          if (!Array.isArray(row)) return;
          const rawName = String(row[nameIdx] || "").trim();
          if (!rawName) return;
          const display = rawName.toUpperCase().replace(/\s+/g, " ");
          const key = display.replace(/\s+/g, "");
          if (!key || key === "NAMAREGU" || key === "REGU" || key === "NAME") return;
          validRegusSet.add(key);
          reguDisplayMap.set(key, display);
          if (ulpIdIdx !== -1 && row[ulpIdIdx] !== undefined) {
            reguSheetUlpId.set(key, String(row[ulpIdIdx] || "").trim());
          }
        });
      } else {
        // Fallback when REGU sheet has a single list column without header
        reguRows.slice(reguDataStart).forEach((row) => {
          if (!Array.isArray(row)) return;
          const val = String(row[0] || "").trim();
          if (!val) return;
          const upper = val.toUpperCase();
          if (upper === "NAMA REGU" || upper === "REGU" || upper === "ID" || upper === "NO" || upper === "NAMA_REGU") return;
          validRegusSet.add(upper.replace(/\s+/g, ""));
        });
      }
    }
    const hasValidRegus = validRegusSet.size > 0;

    const bump = (map: Map<string, Map<string, number>>, key: string, sub: string) => {
      if (!map.has(key)) map.set(key, new Map());
      const inner = map.get(key)!;
      inner.set(sub, (inner.get(sub) || 0) + 1);
    };
    const mostFrequent = (counts?: Map<string, number>) =>
      counts ? [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] : undefined;

    const addReguRow = (stats: Map<string, Stat>, regu: string, raw: string, officerKey: string, ulp: string, isCctv: boolean) => {
      if (!regu || regu === "UNKNOWN" || regu === "NAMAREGU") return;
      if (!reguDisplayMap.has(regu)) reguDisplayMap.set(regu, raw.toUpperCase().replace(/\s+/g, " ").trim());
      const s = stats.get(regu) || { total: 0, cctv: 0 };
      stats.set(regu, { total: s.total + 1, cctv: s.cctv + (isCctv ? 1 : 0) });
      bump(reguUlpCounts, regu, ulp);
      if (officerKey) bump(officerReguCounts, officerKey, reguDisplayMap.get(regu)!);
    };

    const dynamicUlpsList: string[] = [];
    const ulpMap = new Map<string, string>();
    const { headerRowIdx: ulpHeaderIdx, colIndices: ulpCols } = this.findHeaderAndCols(ulpRows, ["id", "name"]);
    if (ulpCols[0] !== -1 && ulpCols[1] !== -1) {
      ulpRows.slice(ulpHeaderIdx + 1).forEach(row => {
        const id = String(row[ulpCols[0]] || "").trim();
        const name = String(row[ulpCols[1]] || "").trim();
        if (id && name) ulpMap.set(id, name);
      });
    }

    if (ulpCols[1] !== -1) {
      ulpRows.slice(ulpHeaderIdx + 1).forEach(row => {
        const name = String(row[ulpCols[1]] || "").trim();
        if (name && name.toLowerCase() !== "name" && name.toLowerCase() !== "nama") {
          const uNameCap = name.toUpperCase()
            .replace(/^POSKO ULP\s+/i, "")
            .replace(/^ULP\s+/i, "")
            .replace(/^POSKO\s+/i, "")
            .trim();
          if (uNameCap && !dynamicUlpsList.includes(uNameCap)) {
            dynamicUlpsList.push(uNameCap);
          }
        }
      });
    }

    const ULP_LIST_FROM_SHEET = dynamicUlpsList.length > 0 
      ? dynamicUlpsList 
      : ["PADANG", "SIJUNJUNG", "SAWAHLUNTO", "SILUNGKANG", "MUARALABUH", "SITIUNG", "SINGKARAK", "KAYUARO", "SUNGAIRUMBAI"];

    const ALLOWED_REGUS = ULP_LIST_FROM_SHEET;
    const ALLOWED_REGUS_NORMALIZED = ALLOWED_REGUS.map(x => x.replace(/\s+/g, "").toUpperCase());
    
    // Parse Poskos directly from the POSKO sheet
    const dynamicPoskosList: string[] = [];
    const poskoToUlpIdMap = new Map<string, string>();
    const { headerRowIdx: poskoHeaderIdx, colIndices: poskoCols } = this.findHeaderAndCols(poskoRows, ["posko", "poskoid", "ulp_id"]);
    if (poskoCols[0] !== -1) {
      poskoRows.slice(poskoHeaderIdx + 1).forEach(row => {
        const poskoRawName = String(row[poskoCols[0]] || "").trim();
        const poskoName = this.normalizeForMatch(poskoRawName);
        const ulpId = String(row[poskoCols[1]] !== undefined ? row[poskoCols[1]] : (row[poskoCols[2]] || "")).trim();
        if (poskoName && ulpId) poskoToUlpIdMap.set(poskoName, ulpId);

        if (poskoRawName && poskoRawName.toLowerCase() !== "posko" && !poskoRawName.toLowerCase().includes("nama")) {
          const pNameCap = poskoRawName.toUpperCase()
            .replace(/^POSKO ULP\s+/i, "")
            .replace(/^ULP\s+/i, "")
            .replace(/^POSKO\s+/i, "")
            .trim();
          if (pNameCap && !dynamicPoskosList.includes(pNameCap)) {
            dynamicPoskosList.push(pNameCap);
          }
        }
      });
    }

    const isUp3Regu = (r: string) => {
      if (!r) return false;
      const standardized = r.toUpperCase()
        .replace(/^POSKO ULP\s+/i, "")
        .replace(/^ULP\s+/i, "")
        .replace(/^POSKO\s+/i, "")
        .replace(/\s+/g, "")
        .trim();
      return ALLOWED_REGUS_NORMALIZED.includes(standardized);
    };

    const standardizeUlpName = (name: any) => {
      if (!name) return "";
      return String(name).toUpperCase()
        .replace(/^POSKO ULP\s+/i, "")
        .replace(/^ULP\s+/i, "")
        .replace(/^POSKO\s+/i, "")
        .trim();
    };

    const { headerRowIdx: petugasHeaderIdx, colIndices: petugasCols } = this.findHeaderAndCols(petugasRows, ["name", "ulpId", "ulp"]);
    const officers: { name: string; ulpId: string; directUlp: string }[] = [];
    if (petugasCols[0] !== -1) {
      petugasRows.slice(petugasHeaderIdx + 1).forEach(row => {
        const name = String(row[petugasCols[0]] || "").trim();
        const ulpId = petugasCols[1] !== -1 ? String(row[petugasCols[1]] || "").trim() : "";
        const directUlp = petugasCols[2] !== -1 ? String(row[petugasCols[2]] || "").trim() : "";
        if (name && name.toLowerCase() !== "name" && name.toLowerCase() !== "nama") {
          officers.push({ name, ulpId, directUlp });
        }
      });
    }

    const getCanonicalUlpName = (name: string) => {
      if (!name) return "";
      const u = name.toUpperCase().trim();
      const normalizedU = u.replace(/\s+/g, "");
      
      for (const su of ULP_LIST_FROM_SHEET) {
        const normalizedSu = su.replace(/\s+/g, "");
        if (u.includes(su) || normalizedU.includes(normalizedSu) || normalizedSu.includes(normalizedU)) {
          return su;
        }
      }
      return name;
    };

    const officerToUlp = new Map<string, string>();
    const officerToName = new Map<string, string>();
    officers.forEach(o => {
      let ulpName = (ulpMap.get(o.ulpId) || o.directUlp || "Unknown");
      let standardized = standardizeUlpName(ulpName);
      ulpName = getCanonicalUlpName(standardized);
      const nKey = this.cleanName(o.name);
      officerToUlp.set(nKey, ulpName);
      officerToName.set(nKey, o.name);
    });

    const allUlpsOrder = ULP_LIST_FROM_SHEET;
    let allUlps = Array.from(new Set(officers.map(o => {
      let ulpName = (ulpMap.get(o.ulpId) || o.directUlp || "Unknown");
      let standardized = standardizeUlpName(ulpName);
      return getCanonicalUlpName(standardized);
    }))).filter(u => u !== "UNKNOWN" && isUp3Regu(u))
    .sort((a, b) => {
      const idxA = allUlpsOrder.indexOf(a);
      const idxB = allUlpsOrder.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.localeCompare(b);
    });

    if (allUlps.length === 0) {
      allUlps = ULP_LIST_FROM_SHEET;
    }

    const getExpectedRegu = (ulpName: string) => {
      return getCanonicalUlpName(ulpName);
    };

    // 2. Date ranges
    const sDate = startDate ? (() => { const [y, m, d] = startDate.split('-').map(Number); return new Date(y, m - 1, d); })() : null;
    const eDate = endDate ? (() => { const [y, m, d] = endDate.split('-').map(Number); const date = new Date(y, m - 1, d); date.setHours(23, 59, 59, 999); return date; })() : null;
    const isWithinRange = (date: Date | null) => {
      if (!sDate && !eDate) return true;
      if (!date) return false;
      const dTime = date.getTime();
      return (!sDate || dTime >= sDate.getTime()) && (!eDate || dTime <= eDate.getTime());
    };

    // 3. Aggregate WO data
    const woTargets = [
      "nama petugas", "cctv", "tgl", "no laporan", "nama regu", 
      "ulp", "tgl pengerjaan", "tgl selesai", "sumber lapor", "pelapor", 
      "shift", "rpt", "rct", "durasi wo", "posko", "rating", "poskoid", "apkt status",
      "check in petugas", "tgl penugasan regu", "tgl dalam perjalanan", "tgl nyala", "check out petugas",
      "tgl lapor", "tgl lap"
    ];
    const { headerRowIdx: woHeaderIdx, colIndices: woCols } = this.findHeaderAndCols(woRows, woTargets);
    const woNameIdx = woCols[0] !== -1 ? woCols[0] : 10;
    const woCctvIdx = woCols[1] !== -1 ? woCols[1] : 42;
    const woDateIdx = woCols[2] !== -1 ? woCols[2] : (woCols[19] !== -1 ? woCols[19] : (woCols[6] !== -1 ? woCols[6] : 2)); 
    const woIdIdx = woCols[3] !== -1 ? woCols[3] : 13;
    const woReguIdx = woCols[4] !== -1 ? woCols[4] : 9;
    const woUlpIdx = woCols[5];
    const woTglPengerjaanIdx = woCols[6];
    const woTglSelesaiIdx = woCols[7];
    const woSourceIdx = woCols[8];
    const woReporterIdx = woCols[9];
    const woShiftIdx = woCols[10];
    const woRptIdx = woCols[11];
    const woRctIdx = woCols[12];
    const woDurasiWoIdx = woCols[13];
    const woPoskoIdx = woCols[14];
    const woRatingIdx = woCols[15];
    const woPoskoidIdx = woCols[16];
    const woApktStatusIdx = woCols[17] !== -1 ? woCols[17] : 39;
    const woCheckInIdx = woCols[18];
    const woTglPenugasanIdx = woCols[19];
    const woTglPerjalananIdx = woCols[20];
    const woTglNyalaIdx = woCols[21];
    const woCheckOutIdx = woCols[22];
    const woTglLapIdx = woCols[24];
    const woTglLaporIdx = woTglLapIdx !== -1 ? woTglLapIdx : (woCols[23] !== -1 ? woCols[23] : woDateIdx);

    const dateTimeIndices = [
      woDateIdx, woTglPengerjaanIdx, woTglSelesaiIdx, 
      woCheckInIdx, woTglPenugasanIdx, woTglPerjalananIdx, 
      woTglNyalaIdx, woCheckOutIdx, woTglLaporIdx
    ].filter(idx => idx !== -1);

    const formatDateTime = (date: Date | null) => {
      if (!date) return "";
      const d = date.getDate().toString().padStart(2, '0');
      const m = (date.getMonth() + 1).toString().padStart(2, '0');
      const y = date.getFullYear();
      const h = date.getHours().toString().padStart(2, '0');
      const min = date.getMinutes().toString().padStart(2, '0');
      const s = date.getSeconds().toString().padStart(2, '0');
      return `${d}/${m}/${y} ${h}:${min}:${s}`;
    };

    const woDataStart = woHeaderIdx !== -1 ? woHeaderIdx + 1 : 0;
    
    if (woReguIdx !== -1) {
      woRows.slice(woDataStart).forEach(row => {
        const regu = String(row[woReguIdx] || "").trim();
        if (regu && regu !== "Unknown" && regu.toLowerCase() !== "nama regu") {
          let rUlp = "Unknown";
          if (woUlpIdx !== -1 && woUlpIdx < row.length) {
            rUlp = getCanonicalUlpName(standardizeUlpName(String(row[woUlpIdx] || "")));
          } else if (woPoskoidIdx !== -1 && woPoskoidIdx < row.length) {
            const pId = String(row[woPoskoidIdx] || "").trim();
            rUlp = pId ? getCanonicalUlpName(standardizeUlpName(ulpMap.get(pId) || "")) : "Unknown";
          } else if (woPoskoIdx !== -1 && woPoskoIdx < row.length) {
            const pName = this.normalizeForMatch(String(row[woPoskoIdx] || ""));
            const uId = poskoToUlpIdMap.get(pName);
            rUlp = uId ? getCanonicalUlpName(standardizeUlpName(ulpMap.get(uId) || "")) : "Unknown";
          }
          if (rUlp !== "Unknown") {
            const rUlpCanonical = getCanonicalUlpName(standardizeUlpName(rUlp));
            if (!allRegusInUlp.has(rUlpCanonical)) {
              allRegusInUlp.set(rUlpCanonical, new Set());
            }
            allRegusInUlp.get(rUlpCanonical)!.add(regu);
          }
        }
      });
    }

    // Aggregator for unique reports
    const uniqueWoMap = new Map<string, {
      id: string;
      rpt: number;
      rct: number;
      isCctv: boolean;
      name: string;
      ulp: string;
      posko: string;
      date: Date | null;
      dateRaw: string;
      shift: string;
      source: string;
      rating: number | null;
      ratingStr: string;
      durasiWo: number;
      regu: string;
      isPlnMobile: boolean;
      isWithinUlp: boolean;
      apktStatus: string;
      rawRow: any[];
    }>();

    const rawWoRowsFull: any[][] = [];
    const officerRptOverSlaCount = new Map<string, number>();
    const officerRctOverSlaCount = new Map<string, number>();
    const officerWoRawStats = new Map<string, { total: number; cctv: number }>();
    const ulpWoRawStats = new Map<string, { total: number; cctv: number }>();

    woRows.slice(woDataStart).forEach((row) => {
      if (!Array.isArray(row) || row.length < 3) return;
      
      const rawReportId = String(woIdIdx !== -1 ? (row[woIdIdx] || "") : (row[13] || "")).trim();
      const reportId = this.normalizeForMatch(rawReportId);
      if (!reportId) return;

      const reguValue = woReguIdx !== -1 && woReguIdx < row.length ? String(row[woReguIdx] || "").trim() : "";
      const cleanRegu = reguValue.toUpperCase()
        .replace(/^POSKO ULP\s+/g, "")
        .replace(/^ULP\s+/g, "")
        .replace(/^POSKO\s+/g, "")
        .replace(/\s+/g, "")
        .trim();
      const normRegu = reguValue.toUpperCase().replace(/\s+/g, "");
      if (hasValidRegus && !validRegusSet.has(normRegu)) return;

      const rowDateRaw = woDateIdx !== -1 && woDateIdx < row.length ? String(row[woDateIdx] || "").trim() : "";
      const rowDate = this.parseSheetDate(rowDateRaw);
      if (!isWithinRange(rowDate)) return;

      const nameRaw = woNameIdx !== -1 && woNameIdx < row.length ? String(row[woNameIdx] || "").trim() : "";
      const nameKey = this.cleanName(nameRaw);
      const properName = nameKey ? (officerToName.get(nameKey) || nameRaw) : nameRaw;
      
      const woPoskoValue = woPoskoIdx !== -1 && woPoskoIdx < row.length ? String(row[woPoskoIdx] || "").trim() : "";
      const normalizedPosko = this.normalizeForMatch(woPoskoValue);
      const poskoidFromMapping = poskoToUlpIdMap.get(normalizedPosko);
      const poskoidRaw = woPoskoidIdx !== -1 && woPoskoidIdx < row.length ? String(row[woPoskoidIdx] || "").trim() : "";
      const finalPoskoid = poskoidFromMapping || poskoidRaw;
      
      let ulpNameLookup = finalPoskoid ? ulpMap.get(finalPoskoid) : "";
      if (ulpNameLookup) ulpNameLookup = standardizeUlpName(ulpNameLookup);
      
      const ulpNameFromWo = (woUlpIdx !== -1 && woUlpIdx < row.length && row[woUlpIdx]) 
        ? standardizeUlpName(String(row[woUlpIdx]))
        : "";

      const officerUlp = nameKey ? officerToUlp.get(nameKey) : "";
      const ulpName = officerUlp || ulpNameLookup || ulpNameFromWo || "Unknown";
      const poskoName = woPoskoValue || ulpName;

      const standardizedDisplayUlp = getCanonicalUlpName(standardizeUlpName(ulpName));
      const standardizedDisplayPosko = getCanonicalUlpName(standardizeUlpName(poskoName));
      
      const targetUlpFilter = selectedUlp && selectedUlp !== "ALL" ? getCanonicalUlpName(standardizeUlpName(selectedUlp)) : null;
      const isWithinUlp = !targetUlpFilter || standardizedDisplayUlp === targetUlpFilter || standardizedDisplayPosko === targetUlpFilter;

      const cctvVal = row.length > woCctvIdx ? String(row[woCctvIdx] || "").trim().toUpperCase() : "";
      const isCctv = cctvVal.includes("CCTV");

      let rpt = -1;
      if (woRptIdx !== -1 && row[woRptIdx] !== undefined) {
        const val = this.parseNumericValue(row[woRptIdx]);
        if (val !== null) rpt = val;
      }

      let rctVal = -1;
      if (woRctIdx !== -1 && row[woRctIdx] !== undefined) {
        const val = this.parseNumericValue(row[woRctIdx]);
        if (val !== null) rctVal = val;
      }

      const sourceRaw = woSourceIdx !== -1 && woSourceIdx < row.length ? String(row[woSourceIdx] || "").trim().toUpperCase() : "";
      const ratingStr = woRatingIdx !== -1 && woRatingIdx < row.length ? String(row[woRatingIdx] || "").trim() : "";
      const ratingVal = ratingStr === "" || isNaN(parseInt(ratingStr)) ? null : parseInt(ratingStr);
      const isPlnMobile = sourceRaw.includes("PLN MOBILE") || sourceRaw === "PLN_MOBILE" || ratingVal !== null;
      const apktStatus = woApktStatusIdx !== -1 && woApktStatusIdx < row.length ? String(row[woApktStatusIdx] || "").trim().toUpperCase() : "";
      const isSelesai = apktStatus === "SELESAI";
      
      let durasiWo = rpt;
      if (woDurasiWoIdx !== -1 && row[woDurasiWoIdx] !== undefined) {
        const val = this.parseNumericValue(row[woDurasiWoIdx]);
        if (val !== null) durasiWo = val;
      }

      // Format date/time columns for raw output
      const rowToProcess = [...row];
      if (woNameIdx !== -1 && woNameIdx < rowToProcess.length) {
        rowToProcess[woNameIdx] = properName;
      }
      if (woUlpIdx !== -1) {
        while (rowToProcess.length <= woUlpIdx) rowToProcess.push("");
        rowToProcess[woUlpIdx] = standardizedDisplayUlp;
      }
      if (isCctv && woCctvIdx !== -1) {
        while (rowToProcess.length <= woCctvIdx) rowToProcess.push("");
        rowToProcess[woCctvIdx] = "CCTV";
      }
      dateTimeIndices.forEach(idx => {
        if (idx < rowToProcess.length) {
          const val = String(rowToProcess[idx] || "").trim();
          if (val) {
            const parsed = this.parseSheetDate(val);
            if (parsed) rowToProcess[idx] = formatDateTime(parsed);
          }
        }
      });

      // Performance stats (count all reports as requested)
      const nameKeyForProper = this.cleanName(properName);
      if (nameKeyForProper && nameKeyForProper !== "NAMAPETUGAS" && nameKeyForProper !== "NAME") {
        const raw = officerWoRawStats.get(nameKeyForProper) || { total: 0, cctv: 0 };
        officerWoRawStats.set(nameKeyForProper, { total: raw.total + 1, cctv: raw.cctv + (isCctv ? 1 : 0) });
      }

      // Add to Over SLA RPT list (include duplicates for the table specifically)
      const isUp3 = allUlps.includes(standardizedDisplayUlp);

      if (isUp3) {
        allWoRows.push(rowToProcess);
        addReguRow(reguWoStats, cleanRegu, reguValue, nameKeyForProper, standardizedDisplayUlp, isCctv);

        const raw = ulpWoRawStats.get(standardizedDisplayUlp) || { total: 0, cctv: 0 };
        ulpWoRawStats.set(standardizedDisplayUlp, { total: raw.total + 1, cctv: raw.cctv + (isCctv ? 1 : 0) });
      }

      const tglLaporVal = rowToProcess[woTglLaporIdx] || rowToProcess[woDateIdx] || rowDateRaw;

      if (isWithinUlp && isUp3 && isSelesai) {
        if (rpt >= 30) {
          woOverSlaRptList.push([
            rawReportId.toUpperCase(),
            tglLaporVal,
            properName,
            Math.round(rpt * 100) / 100,
            rctVal >= 0 ? Math.round(rctVal * 100) / 100 : '-',
            durasiWo
          ]);
          officerRptOverSlaCount.set(properName, (officerRptOverSlaCount.get(properName) || 0) + 1);
        }
        if (rctVal >= 45) {
          officerRctOverSlaCount.set(properName, (officerRctOverSlaCount.get(properName) || 0) + 1);
        }
      }

      const existing = uniqueWoMap.get(reportId);
      if (existing) {
        if (rpt > existing.rpt) {
          existing.rpt = rpt;
          if (woRptIdx !== -1 && woRptIdx < existing.rawRow.length) existing.rawRow[woRptIdx] = rpt;
        }
        if (rctVal > existing.rct) {
          existing.rct = rctVal;
          if (woRctIdx !== -1 && woRctIdx < existing.rawRow.length) existing.rawRow[woRctIdx] = rctVal;
        }
        if (isCctv) {
          existing.isCctv = true;
          if (woCctvIdx !== -1 && woCctvIdx < existing.rawRow.length) existing.rawRow[woCctvIdx] = "CCTV";
        }
        if (durasiWo > existing.durasiWo) {
          existing.durasiWo = durasiWo;
          if (woDurasiWoIdx !== -1 && woDurasiWoIdx < existing.rawRow.length) existing.rawRow[woDurasiWoIdx] = durasiWo;
        }
        // Prefer row with rating if existing doesn't have one
        if (existing.rating === null && ratingVal !== null) {
          existing.rating = ratingVal;
          existing.ratingStr = ratingStr;
          if (woRatingIdx !== -1 && woRatingIdx < existing.rawRow.length) existing.rawRow[woRatingIdx] = ratingStr;
        }
        // Prefer PLN Mobile source if existing is something else
        if (!existing.isPlnMobile && isPlnMobile) {
          existing.isPlnMobile = true;
          existing.source = sourceRaw;
          if (woSourceIdx !== -1 && woSourceIdx < existing.rawRow.length) existing.rawRow[woSourceIdx] = sourceRaw;
        }
      } else {
        uniqueWoMap.set(reportId, {
          id: rawReportId.toUpperCase(),
          rpt,
          rct: rctVal,
          isCctv,
          name: properName,
          ulp: standardizedDisplayUlp,
          posko: poskoName,
          date: rowDate,
          dateRaw: rowDateRaw,
          shift: String(row[woShiftIdx] || 'null').toUpperCase().trim(),
          source: sourceRaw,
          rating: ratingVal,
          ratingStr,
          durasiWo,
          regu: cleanRegu,
          isPlnMobile,
          isWithinUlp,
          apktStatus,
          rawRow: rowToProcess
        });
      }
    });

    uniqueWoMap.forEach((wo) => {
      if (wo.isWithinUlp) {
        rawWoRowsFull.push(wo.rawRow);
      }
    });

    const globalWoReports = new Map<string, boolean>();
    const ulpWoReports = new Map<string, Map<string, boolean>>();
    const officerRatingStats = new Map<string, { totalWo: number; r5: number; r34: number; r12: number; noR: number; regu: string; ulp: string; displayName: string; }>();
    const kpRatingStats = new Map<string, { totalWo: number; r5: number; r34: number; r12: number; noR: number; ulp: string; reguName: string; }>();

    const filteredWoRows: any[][] = [];
    const allPoskosSet = new Set<string>(dynamicPoskosList);

    let highestRpt = 0, highestRct = 0, totalRpt = 0, totalRct = 0, rptCount = 0, rctCount = 0;
    // woOverSlaRptList, officerRptOverSlaCount, officerRctOverSlaCount are now populated in the first pass
    const shiftMap = new Map<string, number>();
    const rptOver30Ids = new Set<string>();
    const rptOver45Ids = new Set<string>();

    let totalRatingWo = 0, totalRating5 = 0, totalRating34 = 0, totalRating12 = 0, totalNoRating = 0;
    const totalWoPlnMobileList: any[][] = [];
    const rating5List: any[][] = [];
    const rating34List: any[][] = [];
    const rating12List: any[][] = [];
    const noRatingList: any[][] = [];

    // Pre-populate KP STATS with all regus per ULP to prevent Regu collisions across different ULPs
    allRegusInUlp.forEach((regusSet, uName) => {
      const standardizedRUlp = getCanonicalUlpName(standardizeUlpName(uName));
      const targetUlpFilter = selectedUlp && selectedUlp !== "ALL" ? getCanonicalUlpName(standardizeUlpName(selectedUlp)) : null;
      if (!targetUlpFilter || standardizedRUlp === targetUlpFilter) {
        regusSet.forEach(rName => {
          const kpKey = `${standardizedRUlp}_${rName}`;
          kpRatingStats.set(kpKey, { totalWo: 0, r5: 0, r34: 0, r12: 0, noR: 0, ulp: uName, reguName: rName });
        });
      }
    });

    const ulpWoReportsAll = new Map<string, Map<string, boolean>>();
    const ulpWoReportsOverSla = new Map<string, Map<string, boolean>>();

    // Process Unique WO Data for stats
    let totalSlaGangguan = 0;
    uniqueWoMap.forEach((wo) => {
      if (wo.posko) allPoskosSet.add(wo.posko.toUpperCase().trim());
      
      const standardizedRowUlp = getCanonicalUlpName(standardizeUlpName(wo.ulp));
      const targetUlp = allUlps.find(u => u === standardizedRowUlp);
      const isUp3 = !!targetUlp;
      const isSelesai = wo.apktStatus === "SELESAI";

      // Override for CCTV logic: summary cards on CCTV tab should respect ULP-based filter
      const targetUlpFilter = selectedUlp && selectedUlp !== "ALL" ? getCanonicalUlpName(standardizeUlpName(selectedUlp)) : null;
      const isCctvFiltered = !targetUlpFilter || (targetUlp === targetUlpFilter);

      if (isUp3 && isCctvFiltered) {
        globalWoReports.set(wo.id, wo.isCctv);
      }

      if (targetUlp) {
        if (!ulpWoReportsAll.has(targetUlp)) ulpWoReportsAll.set(targetUlp, new Map());
        ulpWoReportsAll.get(targetUlp)!.set(wo.id, wo.isCctv);

        // Aggregate Over SLA stats strictly by ULP mapping for charts
        if (isSelesai && wo.rpt >= 30) {
          if (!ulpWoReportsOverSla.has(targetUlp)) ulpWoReportsOverSla.set(targetUlp, new Map());
          ulpWoReportsOverSla.get(targetUlp)!.set(wo.id, wo.isCctv);
        }
      }

      // 2. Original isWithinUlp logic for SLA only (ratings processed via PO)
      if (wo.isWithinUlp) {
        if (isSelesai) {
          totalSlaGangguan++;
          if (wo.rpt >= 30) rptOver30Ids.add(wo.id);
          if (wo.rct >= 45) rptOver45Ids.add(wo.id);

          if (wo.rpt >= 0) {
            if (wo.rpt > highestRpt) highestRpt = wo.rpt;
            totalRpt += wo.rpt;
            rptCount++;
          }
          if (wo.rct >= 0) {
            if (wo.rct > highestRct) highestRct = wo.rct;
            totalRct += wo.rct;
            rctCount++;
          }
          shiftMap.set(wo.shift, (shiftMap.get(wo.shift) || 0) + 1);
        }
      }

      if (isUp3 && isCctvFiltered && isSelesai) {
        filteredWoRows.push([...wo.rawRow]);
      }

    });

    // 3. Aggregate WO Performance
    const ulpWoStatsMap = new Map<string, { total: number; cctv: number }>();
    ulpWoReportsAll.forEach((reports, ulp) => {
      let t = 0, c = 0;
      reports.forEach(hasCctv => {
        t++;
        if (hasCctv) c++;
      });
      ulpWoStatsMap.set(ulp, { total: t, cctv: c });
    });

    const ulpWoOverSlaStatsMap = new Map<string, { total: number; cctv: number }>();
    ulpWoReportsOverSla.forEach((reports, ulp) => {
      let t = 0, c = 0;
      reports.forEach(hasCctv => {
        t++;
        if (hasCctv) c++;
      });
      ulpWoOverSlaStatsMap.set(ulp, { total: t, cctv: c });
    });

    // Calculate overall WO summary counters
    let totalWoCount = 0;
    let totalWoCctvCount = 0;
    globalWoReports.forEach(hasCctv => {
      totalWoCount++;
      if (hasCctv) totalWoCctvCount++;
    });

    // 4. Aggregate PO data
    const poTargets = [
      "nama petugas", "cctv", "tgl", "no tugas", "nama regu", 
      "ulp", "posko", "rating", "sumber laporan", "sumber lapor", "sumber"
    ];
    const { headerRowIdx: poHeaderIdx, colIndices: poCols } = this.findHeaderAndCols(poRows, poTargets);
    const poNameIdx = poCols[0] !== -1 ? poCols[0] : 10;
    const poCctvIdx = poCols[1] !== -1 ? poCols[1] : 24;
    const poDateIdx = poCols[2] !== -1 ? poCols[2] : 25; 
    const poIdIdx = poCols[3] !== -1 ? poCols[3] : 4;
    const poReguIdx = poCols[4] !== -1 ? poCols[4] : 8;
    const poUlpIdx = poCols[5];
    const poPoskoIdx = poCols[6];
    const poRatingIdx = poCols[7];
    const poSourceIdx = poCols[8] !== -1 ? poCols[8] : (poCols[9] !== -1 ? poCols[9] : poCols[10]);

    const globalPoTasks = new Map<string, boolean>();
    const officerPoTasks = new Map<string, Map<string, boolean>>();
    const ulpPoTasks = new Map<string, Map<string, boolean>>();
    const officerPoRawStats = new Map<string, { total: number; cctv: number }>();
    const ulpPoRawStats = new Map<string, { total: number; cctv: number }>();
    const filteredPoRows: any[][] = [];

    const poDataStart = poHeaderIdx !== -1 ? poHeaderIdx + 1 : 0;
    poRows.slice(poDataStart).forEach((row) => {
      if (!Array.isArray(row) || row.length <= poDateIdx) return;
      const rowDate = this.parseSheetDate(String(row[poDateIdx] || "").trim());
      if (!isWithinRange(rowDate)) return;

      const nameKey = this.cleanName(row[poNameIdx]);
      if (!nameKey || nameKey === "NAMAPETUGAS" || nameKey === "NAME") return;
      
      const properName = officerToName.get(nameKey) || String(row[poNameIdx] || "").trim();
      const nameKeyForProper = this.cleanName(properName);
      
      const poPoskoValue = poPoskoIdx !== -1 ? String(row[poPoskoIdx] || "").trim() : "";
      const normalizedPoPosko = this.normalizeForMatch(poPoskoValue);
      const poskoidFromPoMapping = poskoToUlpIdMap.get(normalizedPoPosko);
      
      let ulpNameLookup = poskoidFromPoMapping ? ulpMap.get(poskoidFromPoMapping) : "";
      if (ulpNameLookup) {
        ulpNameLookup = ulpNameLookup.toUpperCase().replace(/^POSKO ULP\s+/i, "").trim();
      }
      
      let ulpNameFromPo = (poUlpIdx !== -1 && row[poUlpIdx]) 
        ? String(row[poUlpIdx]).toUpperCase().replace(/^POSKO ULP\s+/i, "").trim() 
        : "";

      let ulpName = officerToUlp.get(nameKey) || ulpNameLookup || ulpNameFromPo || "Unknown";
      let poskoName = poPoskoValue || ulpName;

      const reguValue = String(row[poReguIdx] || "").trim();
      const cleanRegu = reguValue.toUpperCase()
        .replace(/^POSKO ULP\s+/g, "")
        .replace(/^ULP\s+/g, "")
        .replace(/^POSKO\s+/g, "")
        .replace(/\s+/g, "")
        .trim();

      if (hasValidRegus && !validRegusSet.has(cleanRegu)) return;

      const standardizedDisplayUlp = getCanonicalUlpName(standardizeUlpName(ulpName));
      const targetUlp = allUlps.find(u => u === standardizedDisplayUlp);

      const targetUlpFilter = selectedUlp && selectedUlp !== "ALL" ? getCanonicalUlpName(standardizeUlpName(selectedUlp)) : null;
      const isFilteredForCctvTab = !targetUlpFilter || (targetUlp === targetUlpFilter);

      const isUp3 = !!targetUlp;
      const taskId = String(row[poIdIdx] || "").trim();
      if (!taskId) return;

      const cctvVal = row.length > poCctvIdx ? String(row[poCctvIdx] || "").trim().toUpperCase() : "";
      const isCctv = cctvVal.includes("CCTV");

      if (targetUlp) {
        const fullRow = [...row];
        if (poNameIdx < fullRow.length) fullRow[poNameIdx] = properName;
        allPoRows.push(fullRow);
        addReguRow(reguPoStats, cleanRegu, reguValue, nameKeyForProper, targetUlp, isCctv);
      }

      if (isUp3 && isFilteredForCctvTab && targetUlp) {
        const poRowProcessed = [...row];
        if (poNameIdx !== -1 && poNameIdx < poRowProcessed.length) {
          poRowProcessed[poNameIdx] = properName;
        }
        if (poUlpIdx !== -1) {
          while (poRowProcessed.length <= poUlpIdx) poRowProcessed.push("");
          poRowProcessed[poUlpIdx] = standardizedDisplayUlp;
        }
        filteredPoRows.push(poRowProcessed);
        globalPoTasks.set(taskId, (globalPoTasks.get(taskId) || false) || isCctv);
      }
      
      if (targetUlp) {
        if (!ulpPoTasks.has(targetUlp)) ulpPoTasks.set(targetUlp, new Map());
        ulpPoTasks.get(targetUlp)!.set(taskId, (ulpPoTasks.get(targetUlp)!.get(taskId) || false) || isCctv);

        const stats = ulpPoRawStats.get(targetUlp) || { total: 0, cctv: 0 };
        ulpPoRawStats.set(targetUlp, { total: stats.total + 1, cctv: stats.cctv + (isCctv ? 1 : 0) });
      }

      if (!officerPoTasks.has(nameKeyForProper)) officerPoTasks.set(nameKeyForProper, new Map());
      officerPoTasks.get(nameKeyForProper)!.set(taskId, (officerPoTasks.get(nameKeyForProper)!.get(taskId) || false) || isCctv);
      
      const raw = officerPoRawStats.get(nameKeyForProper) || { total: 0, cctv: 0 };
      officerPoRawStats.set(nameKeyForProper, { total: raw.total + 1, cctv: raw.cctv + (isCctv ? 1 : 0) });

    });

    // Populate Rating statistics from deduplicated WO items
    uniqueWoMap.forEach((po) => {
      if (po.isWithinUlp) {
        if (po.isPlnMobile) {
          totalRatingWo++;
          const rowDetail = [po.id, po.dateRaw || "-", po.name || "-", po.ulp || "-", po.ratingStr || "-", po.source || "-"];
          totalWoPlnMobileList.push(rowDetail);
          if (po.rating === null || po.ratingStr === "") { totalNoRating++; noRatingList.push(rowDetail); }
          else if (po.rating === 5) { totalRating5++; rating5List.push(rowDetail); }
          else if (po.rating === 4 || po.rating === 3) { totalRating34++; rating34List.push(rowDetail); }
          else if (po.rating === 2 || po.rating === 1) { totalRating12++; rating12List.push(rowDetail); }
        }

        const kpRegu = po.regu || "Unknown";
        if (kpRegu !== "Unknown" && kpRegu !== "UNKNOWN") {
          const standardizedRowUlp = getCanonicalUlpName(standardizeUlpName(po.ulp));
          const kpKey = `${standardizedRowUlp}_${kpRegu}`;
          const kStats = kpRatingStats.get(kpKey) || { totalWo: 0, r5: 0, r34: 0, r12: 0, noR: 0, ulp: po.ulp, reguName: kpRegu };
          if (po.isPlnMobile) {
            kStats.totalWo++;
            if (po.rating === null || po.ratingStr === "") kStats.noR++;
            else if (po.rating === 5) kStats.r5++;
            else if (po.rating === 4 || po.rating === 3) kStats.r34++;
            else if (po.rating === 2 || po.rating === 1) kStats.r12++;
          }
          if (po.ulp && (!kStats.ulp || kStats.ulp === "" || kStats.ulp === "Unknown")) kStats.ulp = po.ulp;
          kpRatingStats.set(kpKey, kStats);
        }

        const nameKey = this.cleanName(po.name);
        if (nameKey && nameKey !== "NAMAPETUGAS" && nameKey !== "NAME") {
          const rStats = officerRatingStats.get(nameKey) || { totalWo: 0, r5: 0, r34: 0, r12: 0, noR: 0, regu: po.regu, ulp: po.ulp, displayName: po.name };
          if (po.isPlnMobile) {
            rStats.totalWo++;
            if (po.rating === null || po.ratingStr === "") rStats.noR++;
            else if (po.rating === 5) rStats.r5++;
            else if (po.rating === 4 || po.rating === 3) rStats.r34++;
            else if (po.rating === 2 || po.rating === 1) rStats.r12++;
          }
          officerRatingStats.set(nameKey, rStats);
        }
      }
    });

    // Calculate PO Stats
    let totalPoCount = 0;
    let totalPoCctvCount = 0;
    globalPoTasks.forEach(hasCctv => {
      totalPoCount++;
      if (hasCctv) totalPoCctvCount++;
    });

    const poStatsMap = new Map<string, { total: number; cctv: number }>();
    officerPoTasks.forEach((tasks, name) => {
      let t = 0, c = 0;
      tasks.forEach(hasCctv => {
        t++;
        if (hasCctv) c++;
      });
      poStatsMap.set(name, { total: t, cctv: c });
    });

    const ulpPoStatsMap = new Map<string, { total: number; cctv: number }>();
    ulpPoTasks.forEach((tasks, ulp) => {
      let t = 0, c = 0;
      tasks.forEach(hasCctv => {
        t++;
        if (hasCctv) c++;
      });
      ulpPoStatsMap.set(ulp, { total: t, cctv: c });
    });

    // 5. Build output objects
    const calculatePercent = (num: number, den: number) => den === 0 ? "0%" : `${Math.round((num / den) * 100)}%`;

    const mappedCctvUsage: CCTVUsage[] = officers
      .filter(officer => {
        let ulpName = (ulpMap.get(officer.ulpId) || officer.directUlp || "Unknown");
        ulpName = ulpName.replace(/^POSKO ULP\s+/i, "").trim();
        return isUp3Regu(ulpName);
      })
      .map((officer, index) => {
        const nameKey = this.cleanName(officer.name);
        // Use raw stats for officers as requested: "Untuk Kinerja Petugas tetap tidak berdasarkan ID Unik"
        const woStats = officerWoRawStats.get(nameKey) || { total: 0, cctv: 0 };
        const poStats = officerPoRawStats.get(nameKey) || { total: 0, cctv: 0 };
        
        let ulpName = (ulpMap.get(officer.ulpId) || officer.directUlp || "Unknown");
        ulpName = ulpName.replace(/^POSKO ULP\s+/i, "").trim();

        return {
          no: index + 1,
          namaPetugas: officer.name,
          regu: mostFrequent(officerReguCounts.get(nameKey)) || "-",
          ulp: ulpName,
          jumlahWoTotal: woStats.total,
          totalWoPakaiCctv: woStats.cctv,
          persenWo: calculatePercent(woStats.cctv, woStats.total),
          jumlahPoTotal: poStats.total,
          totalPoPakaiCctv: poStats.cctv,
          persenPo: calculatePercent(poStats.cctv, poStats.total),
          persenPenggunaanCctv: calculatePercent(woStats.cctv + poStats.cctv, woStats.total + poStats.total)
        };
      });

    // 6. Sort by Total PO Pakai CCTV descending
    mappedCctvUsage.sort((a, b) => b.totalPoPakaiCctv - a.totalPoPakaiCctv);

    // 7. Aggregate ULP Performance using Unique WO and PO counts per ULP
    // allUlps already defined above
    const ulpPerformance = allUlps.map(ulp => {
      const woStats = ulpWoStatsMap.get(ulp) || { total: 0, cctv: 0 };
      const poStats = ulpPoStatsMap.get(ulp) || { total: 0, cctv: 0 };
      
      return {
        ulp,
        jumlahWoTotal: woStats.total,
        totalWoPakaiCctv: woStats.cctv,
        persenWo: calculatePercent(woStats.cctv, woStats.total),
        jumlahPoTotal: poStats.total,
        totalPoPakaiCctv: poStats.cctv,
        persenPo: calculatePercent(poStats.cctv, poStats.total),
        persenPenggunaanCctv: calculatePercent(woStats.cctv + poStats.cctv, woStats.total + poStats.total)
      };
    });

    // Sort ULP by predefined order
    ulpPerformance.sort((a, b) => {
      const idxA = allUlpsOrder.indexOf(a.ulp);
      const idxB = allUlpsOrder.indexOf(b.ulp);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      return a.ulp.localeCompare(b.ulp);
    });

    const reguKeys = new Set<string>([...reguDisplayMap.keys(), ...reguWoStats.keys(), ...reguPoStats.keys()]);
    const reguPerformance: ReguPerformance[] = [...reguKeys].map(key => {
      const wo = reguWoStats.get(key) || { total: 0, cctv: 0 };
      const po = reguPoStats.get(key) || { total: 0, cctv: 0 };
      const sheetId = reguSheetUlpId.get(key) || "";
      const sheetUlp = sheetId ? getCanonicalUlpName(standardizeUlpName(ulpMap.get(sheetId) || sheetId)) : "";
      return {
        regu: reguDisplayMap.get(key) || key,
        ulp: mostFrequent(reguUlpCounts.get(key)) || sheetUlp || "Unknown",
        jumlahWoTotal: wo.total,
        totalWoPakaiCctv: wo.cctv,
        persenWo: calculatePercent(wo.cctv, wo.total),
        jumlahPoTotal: po.total,
        totalPoPakaiCctv: po.cctv,
        persenPo: calculatePercent(po.cctv, po.total),
        persenPenggunaanCctv: calculatePercent(wo.cctv + po.cctv, wo.total + po.total)
      };
    });

    const { headerRowIdx: cctvHeaderIdx, colIndices: cctvCols } = this.findHeaderAndCols(cctvDataRows, ["tgl", "tanggal", "date", "tgl lapor"]);
    const cctvDateIdx = cctvCols[0] !== -1 ? cctvCols[0] : (cctvCols[1] !== -1 ? cctvCols[1] : (cctvCols[2] !== -1 ? cctvCols[2] : (cctvCols[3] !== -1 ? cctvCols[3] : 0)));
    
    const { colIndices: cctvUlpCols } = this.findHeaderAndCols(cctvDataRows, ["ulp", "unit", "kantor"]);
    const cctvUlpIdx = cctvUlpCols[0] !== -1 ? cctvUlpCols[0] : (cctvUlpCols[1] !== -1 ? cctvUlpCols[1] : cctvUlpCols[2]);

    const cctvDataStart = cctvHeaderIdx !== -1 ? cctvHeaderIdx + 1 : 0;
    const targetUlpFilter = selectedUlp && selectedUlp !== "ALL" ? getCanonicalUlpName(standardizeUlpName(selectedUlp)) : null;

    const filteredCctvRows = cctvDataRows.slice(cctvDataStart).filter(row => {
      if (!row || row.length <= cctvDateIdx) return false;
      const rowDate = this.parseSheetDate(String(row[cctvDateIdx] || "").trim());
      if (!isWithinRange(rowDate)) return false;

      if (targetUlpFilter && cctvUlpIdx !== -1 && cctvUlpIdx < row.length) {
        const rowUlp = getCanonicalUlpName(standardizeUlpName(String(row[cctvUlpIdx] || "")));
        if (rowUlp !== targetUlpFilter) return false;
      }
      return true;
    });

    const cctvRowsCountVal = filteredCctvRows.length;
    const cctvLastDateVal = this.findLatestDateDynamicFromFiltered(filteredCctvRows, cctvDateIdx);

    const woRowsCountVal = rawWoRowsFull.length;
    const woLastDateVal = this.findLatestDateDynamicFromFiltered(rawWoRowsFull, woTglLaporIdx);

    const poRowsCountVal = filteredPoRows.length;
    const poLastDateVal = this.findLatestDateDynamicFromFiltered(filteredPoRows, poDateIdx);

    // Process Anomali Sheet if available, or synthesize anomali list
    const finalAnomaliList: any[][] = [];
    if (anomaliRows && anomaliRows.length > 1) {
      const { headerRowIdx: anomaliHeaderIdx, colIndices: anomaliCols } = this.findHeaderAndCols(anomaliRows, [
        "no tugas", "tgl lapor", "nama petugas", "ulp", "jenis", "deskripsi"
      ]);
      const aDataStart = anomaliHeaderIdx !== -1 ? anomaliHeaderIdx + 1 : 1;
      anomaliRows.slice(aDataStart).forEach(row => {
        if (!Array.isArray(row) || row.length === 0) return;
        const rowUlp = String((anomaliCols[3] !== -1 ? row[anomaliCols[3]] : row[3]) || "").trim();
        const standardizedRowUlp = getCanonicalUlpName(standardizeUlpName(rowUlp));
        if (targetUlpFilter && standardizedRowUlp !== targetUlpFilter) return;

        const rowDateStr = String((anomaliCols[1] !== -1 ? row[anomaliCols[1]] : row[1]) || "").trim();
        const rowDate = this.parseSheetDate(rowDateStr);
        if (rowDate && !isWithinRange(rowDate)) return;

        finalAnomaliList.push(row);
      });
    }

    // If Sheet ANOMALI has no matching data, synthesize from WO, PO, Rating
    if (finalAnomaliList.length === 0) {
      // WO Anomalies (Without CCTV & Over SLA)
      uniqueWoMap.forEach(wo => {
        if (!wo.isWithinUlp) return;
        if (targetUlpFilter && getCanonicalUlpName(standardizeUlpName(wo.ulp)) !== targetUlpFilter) return;

        if (!wo.isCctv) {
          finalAnomaliList.push([wo.id, wo.dateRaw || "-", wo.name || "-", wo.ulp || "-", "CCTV", "WO Tanpa CCTV", wo.rpt >= 0 ? wo.rpt : "-", wo.rct >= 0 ? wo.rct : "-"]);
        }
        if (wo.rpt >= 30 || wo.rct >= 180) {
          finalAnomaliList.push([wo.id, wo.dateRaw || "-", wo.name || "-", wo.ulp || "-", "Laporan Pekerjaan Selesai", `WO Over SLA (RPT: ${wo.rpt}m, RCT: ${wo.rct}m)`, wo.rpt >= 0 ? wo.rpt : "-", wo.rct >= 0 ? wo.rct : "-"]);
        }
      });

      // PO Anomalies (Without CCTV)
      filteredPoRows.forEach(row => {
        const taskId = String(row[poIdIdx] || row[0] || "-").trim();
        const officer = String(row[poNameIdx] || "Tidak Terisi").trim();
        const ulp = String(row[poUlpIdx] || "Tidak Terisi").trim();
        const cctvVal = String(row[poCctvIdx] || "").toUpperCase();
        const isCctv = cctvVal.includes("CCTV");
        const tgl = String(row[poDateIdx] || row[1] || "-").trim();

        if (targetUlpFilter && getCanonicalUlpName(standardizeUlpName(ulp)) !== targetUlpFilter) return;

        if (!isCctv) {
          finalAnomaliList.push([taskId, tgl, officer, ulp, "CCTV", "PO Tanpa CCTV", "-", "-"]);
        }
      });

      // Low Rating Anomalies
      rating12List.forEach(row => {
        const ulp = String(row[3] || "Tidak Terisi").trim();
        if (targetUlpFilter && getCanonicalUlpName(standardizeUlpName(ulp)) !== targetUlpFilter) return;

        finalAnomaliList.push([
          String(row[0] || row[1] || "-"),
          String(row[1] || "-"),
          String(row[2] || "Tidak Terisi"),
          ulp,
          "Laporan Pekerjaan Selesai",
          "Rating Pelayanan Rendah (1-2 Stars)",
          "-",
          "-"
        ]);
      });
    }

    return {
      anomaliList: finalAnomaliList,
      totalAnomali: finalAnomaliList.length,
      summary: {
        totalBaca: totalWoCount,
        totalValid: totalWoCctvCount,
        tidakValid: totalWoCount - totalWoCctvCount,
        totalPo: totalPoCount,
        totalPoCctv: totalPoCctvCount,
        lastSync: new Date().toLocaleTimeString('id-ID'),
        dataAktif: totalPoCount,
        cctvRowsCount: cctvRowsCountVal,
        cctvLastDate: cctvLastDateVal,
        woRowsCount: woRowsCountVal,
        woLastDate: woLastDateVal,
        poRowsCount: poRowsCountVal,
        poLastDate: poLastDateVal,
        syncWarning,
        staleSheets,
      },
      allUlps,
      allPoskos: Array.from(allPoskosSet).sort(),
      overSla: {
        totalGangguan: totalSlaGangguan,
        highestRpt: Math.round(highestRpt * 100) / 100,
        highestRct: Math.round(highestRct * 100) / 100,
        countRptOver30: rptOver30Ids.size,
        countRptOver45: rptOver45Ids.size,
        avgRpt: rptCount > 0 ? Math.round((totalRpt / rptCount) * 100) / 100 : 0,
        avgRct: rctCount > 0 ? Math.round((totalRct / rctCount) * 100) / 100 : 0,
        woOverSlaRptList: woOverSlaRptList
          .sort((a, b) => (b[5] as number) - (a[5] as number)) // Sort by durasiWo
          .map(row => row.slice(0, 5)) // Remove durasiWo from output
          .slice(0, 50),
        shiftDistribution: Array.from(shiftMap.entries()).map(([name, value]) => ({ name, value })),
        officerOverSlaRpt: Array.from(officerRptOverSlaCount.entries())
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10),
        officerOverSlaRct: Array.from(officerRctOverSlaCount.entries())
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10),
        ulpDistribution: Array.from(ulpWoOverSlaStatsMap.entries())
          .map(([name, stats]) => ({ name, value: stats.total }))
          .filter(item => {
            if (!selectedUlp || selectedUlp === "ALL") return true;
            return standardizeUlpName(item.name) === standardizeUlpName(selectedUlp);
          })
          .sort((a, b) => b.value - a.value),
      },
      officerPerformance: mappedCctvUsage.map(u => ({
        name: u.namaPetugas,
        regu: u.regu,
        ulp: u.ulp,
        jumlahWoTotal: u.jumlahWoTotal,
        totalWoPakaiCctv: u.totalWoPakaiCctv,
        persenWo: u.persenWo,
        jumlahPoTotal: u.jumlahPoTotal,
        totalPoPakaiCctv: u.totalPoPakaiCctv,
        persenPo: u.persenPo
      })),
      ulpPerformance,
      rating: (() => {
        let officerRatings: OfficerRating[] = [];
        let totalFeedbackCount = 0;
        let weightedRatingSum = 0;
        const targetUlpFilter = selectedUlp && selectedUlp !== "ALL" ? standardizeUlpName(selectedUlp) : null;

        // Process based on aggregated stats from WO sheet filtered by ULP unique names
        officerRatingStats.forEach((stats) => {
          if (targetUlpFilter && standardizeUlpName(stats.ulp) !== targetUlpFilter) return;

          const ratedCount = stats.r5 + stats.r34 + stats.r12;
          totalFeedbackCount += ratedCount;
          weightedRatingSum += (stats.r5 * 5) + (stats.r34 * 3.5) + (stats.r12 * 1.5);

          const pctValue = stats.totalWo > 0 
            ? Math.round((stats.r5 / stats.totalWo) * 100) 
            : 100;

          officerRatings.push({
            name: stats.displayName,
            ulp: stats.ulp,
            regu: stats.regu,
            totalWoPlnMobile: stats.totalWo,
            rating5: stats.r5,
            rating34: stats.r34,
            rating12: stats.r12,
            noRating: stats.noR,
            percentageKomulatif: `${pctValue}%`
          });
        });

        // Optional: Sort by name or total WO
        officerRatings.sort((a, b) => b.totalWoPlnMobile - a.totalWoPlnMobile || a.name.localeCompare(b.name));

        const kpRatings: KPRating[] = [];
        kpRatingStats.forEach((stats, kpKey) => {
          const rName = stats.reguName || kpKey.split('_')[1] || kpKey;
          const pct = stats.totalWo > 0 ? Math.round((stats.r5 / stats.totalWo) * 100) : 100;
          kpRatings.push({
            namaKp: String(rName || "").toUpperCase(),
            ulp: String(stats.ulp || "").toUpperCase(),
            regu: rName,
            totalWoPlnMobile: stats.totalWo,
            rating5: stats.r5,
            rating34: stats.r34,
            rating12: stats.r12,
            noRating: stats.noR,
            percentageKomulatif: `${pct}%`
          });
        });
        kpRatings.sort((a, b) => b.totalWoPlnMobile - a.totalWoPlnMobile);

        const specificUlps = ULP_LIST_FROM_SHEET;
        const ulpRatingMap = new Map<string, { 
          totalWo: number; r5: number; r34: number; r12: number; noR: number;
        }>();
        
        // Initialize with zeros for requested ULPs
        specificUlps.forEach(ulp => {
          ulpRatingMap.set(ulp, { totalWo: 0, r5: 0, r34: 0, r12: 0, noR: 0 });
        });

        // Aggregate directly from uniqueWoMap to ensure all items are included
        uniqueWoMap.forEach((po) => {
          if (!po.isWithinUlp) return;
          const sUlp = standardizeUlpName(po.ulp);
          const matchedUlp = specificUlps.find(su => standardizeUlpName(su) === sUlp);
          if (matchedUlp) {
            const current = ulpRatingMap.get(matchedUlp);
            if (current && po.isPlnMobile) {
              current.totalWo++;
              if (po.rating === null || po.ratingStr === "") current.noR++;
              else if (po.rating === 5) current.r5++;
              else if (po.rating === 4 || po.rating === 3) current.r34++;
              else if (po.rating === 2 || po.rating === 1) current.r12++;
            }
          }
        });

        const ulpRatings: ULPRating[] = Array.from(ulpRatingMap.entries()).map(([name, stats]) => {
          const pct = stats.totalWo > 0 ? Math.round((stats.r5 / stats.totalWo) * 100) : 100;
          return {
            namaUlp: name,
            totalWoPlnMobile: stats.totalWo,
            rating5: stats.r5,
            rating34: stats.r34,
            rating12: stats.r12,
            noRating: stats.noR,
            percentageKomulatif: `${pct}%`
          };
        });

        return {
          officerRatings,
          kpRatings,
          ulpRatings,
          summary: {
            avgRating: totalFeedbackCount > 0 ? weightedRatingSum / totalFeedbackCount : 5.0,
            totalFeedback: totalFeedbackCount
          },
          totalWoPlnMobile: totalRatingWo,
          rating5: totalRating5,
          rating34: totalRating34,
          rating12: totalRating12,
          noRating: totalNoRating,
          totalWoPlnMobileList,
          rating5List,
          rating34List,
          rating12List,
          noRatingList
        };
      })(),
      cctvUsage: mappedCctvUsage,
      rawWoRows: rawWoRowsFull,
      rawPoRows: filteredPoRows,
      reguPerformance,
      allWoRows,
      allPoRows,
      woHeaders: woRows[woHeaderIdx] || [],
      poHeaders: poRows[poHeaderIdx] || [],
      woIndices: { 
        name: woNameIdx, ulp: woUlpIdx, cctv: woCctvIdx, 
        tglLapor: woDateIdx, tglPengerjaan: woTglPengerjaanIdx, tglSelesai: woTglSelesaiIdx,
        source: woSourceIdx, reporter: woReporterIdx, shift: woShiftIdx,
        rpt: woRptIdx, rct: woRctIdx,
        apktNo: woIdIdx, regu: woReguIdx
      },
      poIndices: { name: poNameIdx, ulp: poUlpIdx, cctv: poCctvIdx, id: poIdIdx, regu: poReguIdx },
    };
  }
}
