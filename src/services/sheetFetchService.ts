import { getAllStoredSheets, putStoredSheetsBatch, StoredSheetRecord } from './sheetCacheDb.ts';
import { findHeaderAndCols, stripBom } from '../lib/dataRules.ts';
import { parseCsvTextPure, RawSheetsSnapshot } from './sheetParserService.ts';

export type SheetKey =
  | 'WO'
  | 'PO'
  | 'PETUGAS'
  | 'ULP'
  | 'POSKO'
  | 'RATING'
  | 'CCTV_DATA'
  | 'REGU'
  | 'ANOMALI';

export interface SheetConfig {
  key: SheetKey;
  sheetName: string;
  aliases: string[];
  required: boolean;
  cacheTtlMs: number;
}

export interface FetchBatchResult {
  data: RawSheetsSnapshot;
  staleSheets: string[];
  syncWarning?: string;
}

export const SPREADSHEET_ID = '1k1EH5iAhbDhp1Ns4sBiE9uJmWdf_-Y1GdBSU5O89nk4';
export const DEFAULT_APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbwE-W6RAONGfJFCchZFL6FjBFpK25S1tA6cJQhdrVjkz5eLIYcR2rWCFdriakC7tpakmw/exec';

export const SHEET_CONFIGS: SheetConfig[] = [
  { key: 'WO', sheetName: 'WO', aliases: ['WO', 'DATA WO', 'WORK ORDER'], required: true, cacheTtlMs: 30_000 },
  { key: 'PO', sheetName: 'PO', aliases: ['PO', 'DATA PO'], required: true, cacheTtlMs: 30_000 },
  { key: 'PETUGAS', sheetName: 'PETUGAS', aliases: ['PETUGAS', 'DATA PETUGAS', 'OFFICER'], required: true, cacheTtlMs: 10 * 60_000 },
  { key: 'ULP', sheetName: 'ULP', aliases: ['ULP', 'DATA ULP', 'UNIT'], required: true, cacheTtlMs: 10 * 60_000 },
  { key: 'POSKO', sheetName: 'POSKO', aliases: ['POSKO', 'DATA POSKO', 'KP'], required: true, cacheTtlMs: 10 * 60_000 },
  { key: 'RATING', sheetName: 'RATING', aliases: ['RATING', 'DATA RATING'], required: false, cacheTtlMs: 60_000 },
  { key: 'CCTV_DATA', sheetName: 'CCTV_DATA', aliases: ['CCTV_DATA', 'CCTV DATA', 'CCTV'], required: false, cacheTtlMs: 60_000 },
  { key: 'REGU', sheetName: 'REGU', aliases: ['REGU', 'DATA REGU', 'TIM'], required: false, cacheTtlMs: 10 * 60_000 },
  { key: 'ANOMALI', sheetName: 'ANOMALI', aliases: ['ANOMALI', 'DATA ANOMALI'], required: false, cacheTtlMs: 60_000 },
];

const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);

// Per-sheet known-good memory cache
const sheetCache = new Map<SheetKey, { rows: any[][]; fetchedAt: number; signature: string }>();
let idbHydrated = false;
let idbHydratePromise: Promise<void> | null = null;

// Track XLSX endpoint availability so we don't stall every poll if CORS/publish blocks it
let xlsxDisabledUntil = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeSheetTitle(name: string): string {
  return String(name || '')
    .replace(/^\uFEFF/, '')
    .toUpperCase()
    .replace(/[_\s-]+/g, '')
    .trim();
}

function isValidHtmlOrErrorResponse(text: string): boolean {
  if (!text) return true;
  const sample = text.slice(0, 1500).trim().toLowerCase();
  return (
    sample.startsWith('<!doctype html') ||
    sample.startsWith('<html') ||
    sample.includes('<head>') ||
    sample.includes('google-signin') ||
    sample.includes('accounts.google.com/servicelogin') ||
    sample.includes('google.visualization.query.setresponse')
  );
}

export function computeRowsSignature(rows: any[][]): string {
  if (!rows || rows.length === 0) return 'empty';
  const firstNonEmpty = rows.find((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== '')) || [];
  const headerSig = firstNonEmpty.slice(0, 20).map((c) => String(c ?? '').trim()).join('|');
  const sampleRow =
    rows.length > 1 && Array.isArray(rows[1])
      ? rows[1].slice(0, 12).map((c) => String(c ?? '').trim()).join('|')
      : '';
  const tailRow =
    rows.length > 2 && Array.isArray(rows[rows.length - 1])
      ? rows[rows.length - 1].slice(0, 8).map((c) => String(c ?? '').trim()).join('|')
      : '';
  return `${rows.length}::${headerSig}::${sampleRow}::${tailRow}`;
}

export function computeSnapshotSignature(snapshot: RawSheetsSnapshot): string {
  return [
    computeRowsSignature(snapshot.woRows),
    computeRowsSignature(snapshot.poRows),
    computeRowsSignature(snapshot.petugasRows),
    computeRowsSignature(snapshot.ulpRows),
    computeRowsSignature(snapshot.poskoRows),
    computeRowsSignature(snapshot.cctvDataRows),
    computeRowsSignature(snapshot.reguRows),
    computeRowsSignature(snapshot.anomaliRows),
  ].join('##');
}

export function hasMeaningfulRows(rows: any[][] | undefined | null): rows is any[][] {
  return Array.isArray(rows) && rows.length > 0 && rows.some((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
}

function isValidCachedRowsForSheet(key: SheetKey, rows: any[][]): boolean {
  if (!hasMeaningfulRows(rows)) return false;
  if (key === 'WO' || key === 'PO') {
    return rows.length > 1;
  }
  return true;
}

export function resetXlsxBackoff(): void {
  xlsxDisabledUntil = 0;
}

export async function hydrateFromIndexedDb(): Promise<void> {
  if (idbHydrated) return;
  if (!idbHydratePromise) {
    idbHydratePromise = (async () => {
      try {
        const records = await getAllStoredSheets();
        for (const rec of records) {
          const key = rec.sheetName.toUpperCase() as SheetKey;
          if (!SHEET_CONFIGS.some((c) => c.key === key)) continue;
          if (Array.isArray(rec.rows) && hasMeaningfulRows(rec.rows) && !sheetCache.has(key)) {
            sheetCache.set(key, {
              rows: rec.rows,
              fetchedAt: rec.fetchedAt || 0,
              signature: computeRowsSignature(rec.rows),
            });
          }
        }
      } catch {
        // Non-fatal: IndexedDB may be disabled in private mode / restricted iframes
      } finally {
        idbHydrated = true;
        idbHydratePromise = null;
      }
    })();
  }
  return idbHydratePromise;
}

function persistUpdatedSheets(entries: Array<{ key: SheetKey; rows: any[][]; fetchedAt: number }>): void {
  if (entries.length === 0) return;
  const records: StoredSheetRecord[] = entries.map((e) => ({
    sheetName: e.key,
    rows: e.rows,
    etag: computeRowsSignature(e.rows),
    fetchedAt: e.fetchedAt,
  }));
  putStoredSheetsBatch(records).catch(() => {});
}

export function getSnapshotFromCache(): { snapshot: RawSheetsSnapshot; coreTimestamp: number } | null {
  const getRows = (key: SheetKey): any[][] => sheetCache.get(key)?.rows || [];
  const snapshot: RawSheetsSnapshot = {
    woRows: getRows('WO'),
    poRows: getRows('PO'),
    petugasRows: getRows('PETUGAS'),
    ulpRows: getRows('ULP'),
    poskoRows: getRows('POSKO'),
    ratingRows: getRows('RATING'),
    cctvDataRows: getRows('CCTV_DATA'),
    reguRows: getRows('REGU'),
    anomaliRows: getRows('ANOMALI'),
  };

  if (!hasMeaningfulRows(snapshot.woRows) && !hasMeaningfulRows(snapshot.poRows)) {
    return null;
  }

  const woTs = sheetCache.get('WO')?.fetchedAt || 0;
  const poTs = sheetCache.get('PO')?.fetchedAt || 0;
  const coreTs = Math.min(woTs || Infinity, poTs || Infinity);
  const coreTimestamp = isFinite(coreTs) && coreTs > 0 ? coreTs : Date.now();
  return { snapshot, coreTimestamp };
}

function isDateNumberFormat(fmt?: string): boolean {
  if (!fmt) return false;
  const stripped = fmt
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
    .toLowerCase();
  return /[ymdhs]/.test(stripped) && !/^[0#.,%e+-\s/()]+$/.test(stripped);
}

function formatSerialToIso(serial: number, ssf: any): string {
  const parsed = ssf?.parse_date_code ? ssf.parse_date_code(serial) : null;
  if (!parsed || !parsed.y || !parsed.m || !parsed.d) {
    const totalSeconds = Math.round((serial - 25569) * 86400);
    const dUtc = new Date(totalSeconds * 1000);
    const y = dUtc.getUTCFullYear();
    const m = String(dUtc.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dUtc.getUTCDate()).padStart(2, '0');
    const hh = String(dUtc.getUTCHours()).padStart(2, '0');
    const mm = String(dUtc.getUTCMinutes()).padStart(2, '0');
    const ss = String(dUtc.getUTCSeconds()).padStart(2, '0');
    return hh === '00' && mm === '00' && ss === '00'
      ? `${y}-${m}-${d}`
      : `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
  }
  const y = String(parsed.y).padStart(4, '0');
  const m = String(parsed.m).padStart(2, '0');
  const d = String(parsed.d).padStart(2, '0');
  const hh = String(parsed.H || 0).padStart(2, '0');
  const mm = String(parsed.M || 0).padStart(2, '0');
  const ss = String(Math.round(parsed.S || 0)).padStart(2, '0');
  return hh === '00' && mm === '00' && ss === '00'
    ? `${y}-${m}-${d}`
    : `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

function extractWorksheetRows(worksheet: any, XLSX: any): any[][] {
  if (!worksheet || !worksheet['!ref']) return [];
  const range = XLSX.utils.decode_range(worksheet['!ref']);
  const rows: any[][] = [];

  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: any[] = [];
    let hasContent = false;
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = worksheet[addr];
      if (!cell || cell.t === 'z' || cell.t === 'e') {
        row.push('');
        continue;
      }

      let value = '';
      if (cell.t === 's') {
        value = stripBom(String(cell.v ?? '')).replace(/\r/g, '');
      } else if (cell.t === 'b') {
        value = cell.v ? 'TRUE' : 'FALSE';
      } else if (cell.t === 'd' && cell.v instanceof Date && !isNaN(cell.v.getTime())) {
        const dt = cell.v;
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, '0');
        const d = String(dt.getDate()).padStart(2, '0');
        const hh = String(dt.getHours()).padStart(2, '0');
        const mm = String(dt.getMinutes()).padStart(2, '0');
        const ss = String(dt.getSeconds()).padStart(2, '0');
        value = hh === '00' && mm === '00' && ss === '00'
          ? `${y}-${m}-${d}`
          : `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
      } else if (cell.t === 'n' && typeof cell.v === 'number') {
        if (cell.v >= 36526 && cell.v <= 73050 && isDateNumberFormat(cell.z)) {
          value = formatSerialToIso(cell.v, XLSX.SSF);
        } else if (typeof cell.w === 'string' && /^0\d+$/.test(cell.w.trim())) {
          value = cell.w.trim();
        } else if (typeof cell.w === 'string' && isDateNumberFormat(cell.z) && cell.v < 1) {
          value = cell.w.trim();
        } else {
          value = String(cell.v);
        }
      } else {
        value = String(cell.w ?? cell.v ?? '');
      }

      if (value.trim() !== '') hasContent = true;
      row.push(value);
    }

    if (hasContent) {
      rows.push(row);
    }
  }

  return rows;
}

async function fetchWorkbookViaXlsx(bypassCache: boolean): Promise<Partial<Record<SheetKey, any[][]>> | null> {
  if (!bypassCache && Date.now() < xlsxDisabledUntil) {
    return null;
  }

  const cacheBust = bypassCache ? `&_t=${Date.now()}` : '';
  const url = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/export?format=xlsx${cacheBust}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: controller.signal,
      redirect: 'follow',
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      if (!RETRYABLE_STATUS_CODES.has(response.status)) {
        xlsxDisabledUntil = Date.now() + 5 * 60_000;
      }
      return null;
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      xlsxDisabledUntil = Date.now() + 5 * 60_000;
      return null;
    }

    const buffer = await response.arrayBuffer();
    if (!buffer || buffer.byteLength < 100) {
      return null;
    }

    // ZIP magic bytes ("PK") — XLSX files are ZIP archives
    const magic = new Uint8Array(buffer, 0, 2);
    if (magic[0] !== 0x50 || magic[1] !== 0x4b) {
      xlsxDisabledUntil = Date.now() + 5 * 60_000;
      return null;
    }

    const XLSX = await import('xlsx');
    const workbook = XLSX.read(buffer, {
      type: 'array',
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
      availableMap.set(normalizeSheetTitle(name), name);
    }

    const result: Partial<Record<SheetKey, any[][]>> = {};
    for (const config of SHEET_CONFIGS) {
      let matchedName = workbook.SheetNames.find(
        (n) => n.trim().toUpperCase() === config.sheetName.toUpperCase()
      );
      if (!matchedName) {
        for (const alias of config.aliases) {
          const found = availableMap.get(normalizeSheetTitle(alias));
          if (found) {
            matchedName = found;
            break;
          }
        }
      }

      if (matchedName && workbook.Sheets[matchedName]) {
        result[config.key] = extractWorksheetRows(workbook.Sheets[matchedName], XLSX);
      } else if (!config.required) {
        result[config.key] = [];
      }
    }

    const hasCoreData = hasMeaningfulRows(result.WO) || hasMeaningfulRows(result.PO);
    if (!hasCoreData) {
      return null;
    }

    xlsxDisabledUntil = 0;
    return result;
  } catch {
    clearTimeout(timeoutId);
    xlsxDisabledUntil = Date.now() + 2 * 60_000;
    return null;
  }
}

async function fetchSheetCsvWithRetry(
  sheetName: string | null,
  bypassCache: boolean,
  parseCsvFn: (csvText: string) => Promise<any[][]>,
  maxAttempts = 3
): Promise<{ rows: any[][]; signature: string } | null> {
  const queryBase = sheetName
    ? `tqx=out:csv&headers=0&sheet=${encodeURIComponent(sheetName)}`
    : `tqx=out:csv&headers=0`;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const cacheBust = bypassCache || attempt > 1 ? `&_t=${Date.now()}_${attempt}` : '';
    const url = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq?${queryBase}${cacheBust}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), attempt === 1 ? 20_000 : 28_000);

    try {
      const response = await fetch(url, {
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          Accept: 'text/csv,text/plain;q=0.9,*/*;q=0.8',
        },
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        if (RETRYABLE_STATUS_CODES.has(response.status) && attempt < maxAttempts) {
          const backoff = 450 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
          await sleep(backoff);
          continue;
        }
        return null;
      }

      const csvText = await response.text();
      if (isValidHtmlOrErrorResponse(csvText)) {
        if (attempt < maxAttempts) {
          const backoff = 500 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
          await sleep(backoff);
          continue;
        }
        return null;
      }

      const rows = await parseCsvFn(csvText);
      const signature = computeRowsSignature(rows);
      return { rows, signature };
    } catch {
      clearTimeout(timeoutId);
      if (attempt < maxAttempts) {
        const backoff = 450 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
        await sleep(backoff);
        continue;
      }
    }
  }

  return null;
}

async function runWithConcurrency<T, R>(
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

function looksLikeWoOrPoSheet(rows: any[][]): boolean {
  if (!rows || rows.length === 0) return false;
  const { colIndices } = findHeaderAndCols(rows, ['no laporan', 'no tugas', 'apkt status', 'rpt', 'rct']);
  const matchedCount = colIndices.filter((i) => i !== -1).length;
  return matchedCount >= 2;
}

async function fetchSheetsViaCsvFallback(
  configsToFetch: SheetConfig[],
  bypassCache: boolean,
  parseCsvFn: (csvText: string) => Promise<any[][]>
): Promise<{ fetched: Partial<Record<SheetKey, { rows: any[][]; signature: string }>>; failedKeys: SheetKey[] }> {
  const fetched: Partial<Record<SheetKey, { rows: any[][]; signature: string }>> = {};
  const failedKeys: SheetKey[] = [];

  const needsOptionalCheck = configsToFetch.some((c) => !c.required);
  const defaultTab = needsOptionalCheck ? await fetchSheetCsvWithRetry(null, bypassCache, parseCsvFn, 2) : null;
  const defaultTabSignature = defaultTab?.signature || '';

  const ordered = [...configsToFetch].sort((a, b) => Number(b.required) - Number(a.required));

  await runWithConcurrency(ordered, 3, async (cfg) => {
    let result = await fetchSheetCsvWithRetry(cfg.sheetName, bypassCache, parseCsvFn, cfg.required ? 3 : 2);

    if (result && !cfg.required) {
      const knownWoSig = fetched.WO?.signature || sheetCache.get('WO')?.signature || '';
      const knownPoSig = fetched.PO?.signature || sheetCache.get('PO')?.signature || '';
      const matchesDefault = Boolean(defaultTabSignature && result.signature === defaultTabSignature);
      const matchesCoreWo = Boolean(knownWoSig && result.signature === knownWoSig);
      const matchesCorePo = Boolean(knownPoSig && result.signature === knownPoSig);
      const looksWrong =
        (cfg.key === 'REGU' || cfg.key === 'ANOMALI' || cfg.key === 'CCTV_DATA') &&
        looksLikeWoOrPoSheet(result.rows);

      if (matchesDefault || matchesCoreWo || matchesCorePo || looksWrong) {
        result = { rows: [], signature: 'absent' };
      }
    }

    if (!result) {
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

export async function acquireAllSheets(
  bypassCache: boolean,
  isCurrentGeneration: () => boolean,
  parseCsvFn: (csvText: string) => Promise<any[][]> = parseCsvTextPure
): Promise<FetchBatchResult> {
  await hydrateFromIndexedDb();
  const now = Date.now();
  const toPersist: Array<{ key: SheetKey; rows: any[][]; fetchedAt: number }> = [];
  const staleSheets: string[] = [];
  let anyNetworkSucceeded = false;

  const xlsxResult = await fetchWorkbookViaXlsx(bypassCache);
  if (xlsxResult) {
    anyNetworkSucceeded = true;
    for (const cfg of SHEET_CONFIGS) {
      const incoming = xlsxResult[cfg.key];
      if (incoming !== undefined && (isValidCachedRowsForSheet(cfg.key, incoming) || !cfg.required)) {
        const sig = computeRowsSignature(incoming);
        if (isCurrentGeneration()) {
          sheetCache.set(cfg.key, { rows: incoming, fetchedAt: now, signature: sig });
        }
        if (hasMeaningfulRows(incoming)) {
          toPersist.push({ key: cfg.key, rows: incoming, fetchedAt: now });
        }
      } else if (sheetCache.has(cfg.key)) {
        staleSheets.push(cfg.key);
      }
    }
  } else {
    const configsToFetch = SHEET_CONFIGS.filter((cfg) => {
      if (bypassCache) return true;
      const cached = sheetCache.get(cfg.key);
      if (!cached || !isValidCachedRowsForSheet(cfg.key, cached.rows)) {
        if (!cfg.required && cached && cached.signature === 'absent' && now - cached.fetchedAt < cfg.cacheTtlMs) {
          return false;
        }
        return true;
      }
      return now - cached.fetchedAt >= cfg.cacheTtlMs;
    });

    const { fetched, failedKeys } = await fetchSheetsViaCsvFallback(configsToFetch, bypassCache, parseCsvFn);
    const failedSet = new Set(failedKeys);

    for (const cfg of configsToFetch) {
      const item = fetched[cfg.key];
      if (item && !failedSet.has(cfg.key)) {
        anyNetworkSucceeded = true;
        if (isCurrentGeneration()) {
          sheetCache.set(cfg.key, { rows: item.rows, fetchedAt: now, signature: item.signature });
        }
        if (hasMeaningfulRows(item.rows)) {
          toPersist.push({ key: cfg.key, rows: item.rows, fetchedAt: now });
        }
      } else if (cfg.required) {
        staleSheets.push(cfg.key);
      }
    }
  }

  if (isCurrentGeneration() && toPersist.length > 0) {
    persistUpdatedSheets(toPersist);
  }

  const getRows = (key: SheetKey): any[][] => sheetCache.get(key)?.rows || [];
  const data: RawSheetsSnapshot = {
    woRows: getRows('WO'),
    poRows: getRows('PO'),
    petugasRows: getRows('PETUGAS'),
    ulpRows: getRows('ULP'),
    poskoRows: getRows('POSKO'),
    ratingRows: getRows('RATING'),
    cctvDataRows: getRows('CCTV_DATA'),
    reguRows: getRows('REGU'),
    anomaliRows: getRows('ANOMALI'),
  };

  const hasAnyCore = hasMeaningfulRows(data.woRows) || hasMeaningfulRows(data.poRows);
  if (!hasAnyCore && !anyNetworkSucceeded) {
    throw new Error(
      'Gagal membaca Google Sheets (koneksi terputus, timeout, atau spreadsheet belum dipublikasikan/dibagikan).'
    );
  }

  const syncWarning =
    staleSheets.length > 0
      ? `Sebagian sheet gagal diperbarui (${staleSheets.join(', ')}). Menampilkan data tersimpan terakhir.`
      : undefined;

  return { data, staleSheets, syncWarning };
}

export async function triggerAppsScriptSync(): Promise<boolean> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5_000);
  try {
    const url = (import.meta as any).env?.VITE_APPS_SCRIPT_URL || DEFAULT_APPS_SCRIPT_URL;
    await fetch(url, {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}
