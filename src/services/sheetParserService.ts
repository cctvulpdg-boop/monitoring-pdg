import Papa from 'papaparse';
import { DashboardData } from '../types.ts';
import {
  cleanName,
  findHeaderAndCols,
  formatDateTime,
  getCanonicalUlpName,
  incrementDropReason,
  isCctv,
  isReguAllowed,
  normalizeForMatch,
  normalizeReguKey,
  normalizeUniqueId,
  parseNumericValue,
  parseSheetDate,
  resolveRowUlp,
  standardizeUlpName,
  stripBom,
} from '../lib/dataRules.ts';

export interface RawSheetsSnapshot {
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

export interface AggregationParams {
  startDate?: string;
  endDate?: string;
  selectedUlp?: string;
  syncWarning?: string;
  staleSheets?: string[];
  dataTimestamp?: number;
  fromCache?: boolean;
  isStale?: boolean;
}

export interface CountStat {
  total: number;
  cctv: number;
}

export interface ParsedOfficer {
  name: string;
  nameKey: string;
  ulpId: string;
  directUlp: string;
  ulp: string;
  displayUlp: string;
  isUp3: boolean;
}

export interface ParsedWoRow {
  reportId: string;
  rawReportId: string;
  dateMs: number;
  dateRaw: string;
  cleanRegu: string;
  reguValue: string;
  nameKey: string;
  nameKeyForProper: string;
  properName: string;
  ulp: string;
  poskoName: string;
  isCctv: boolean;
  rpt: number;
  rct: number;
  durasiWo: number;
  sourceRaw: string;
  ratingStr: string;
  ratingVal: number | null;
  isPlnMobile: boolean;
  apktStatus: string;
  isSelesai: boolean;
  shift: string;
  tglLaporVal: string;
  rawRow: any[];
}

export interface ParsedPoRow {
  taskId: string;
  rawTaskId: string;
  dateMs: number;
  cleanRegu: string;
  reguValue: string;
  nameKeyForProper: string;
  properName: string;
  ulp: string;
  isCctv: boolean;
  tglFormatted: string;
  rawRow: any[];
}

export interface ParsedCctvRow {
  dateMs: number;
  ulp: string;
}

export interface ParsedAnomaliRow {
  row: any[];
  dateMs: number | null;
  ulp: string;
}

export interface ParsedDataset {
  signature: string;
  ulpList: string[];
  allUlps: string[];
  allUlpsSet: Set<string>;
  allPoskosList: string[];
  // Map indices for O(1) lookups
  ulpById: Map<string, string>;
  poskoToUlpId: Map<string, string>;
  officerByNameKey: Map<string, ParsedOfficer>;
  officersByUlp: Map<string, ParsedOfficer[]>;
  officers: ParsedOfficer[];
  validRegusSet: Set<string>;
  reguDisplayMap: Map<string, string>;
  reguSheetUlpId: Map<string, string>;
  reguByKey: Map<string, { display: string; ulpId: string }>;
  regusByUlp: Map<string, Set<string>>;
  woHeaders: string[];
  poHeaders: string[];
  woIndices: DashboardData['woIndices'];
  poIndices: DashboardData['poIndices'];
  woApktStatusIdx: number;
  woParsedRows: ParsedWoRow[];
  poParsedRows: ParsedPoRow[];
  woBaseDropReasons: Record<string, number>;
  woBaseDropTotal: number;
  poBaseDropReasons: Record<string, number>;
  poBaseDropTotal: number;
  cctvParsedRows: ParsedCctvRow[];
  anomaliParsedRows: ParsedAnomaliRow[];
}

const DEFAULT_ULP_LIST = [
  'PADANG',
  'SIJUNJUNG',
  'SAWAHLUNTO',
  'SILUNGKANG',
  'MUARALABUH',
  'SITIUNG',
  'SINGKARAK',
  'KAYUARO',
  'SUNGAIRUMBAI',
];

export function formatDateOnly(ms: number): string {
  const d = new Date(ms);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = d.getFullYear();
  return `${dd}/${mm}/${yy}`;
}

export function parseDateBound(dateStr: string | undefined, endOfDay: boolean): number | null {
  if (!dateStr) return null;
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return null;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  if (isNaN(d.getTime())) return null;
  if (endOfDay) {
    d.setHours(23, 59, 59, 999);
  } else {
    d.setHours(0, 0, 0, 0);
  }
  return d.getTime();
}

export function bumpNested(map: Map<string, Map<string, number>>, key: string, sub: string): void {
  let inner = map.get(key);
  if (!inner) {
    inner = new Map();
    map.set(key, inner);
  }
  inner.set(sub, (inner.get(sub) || 0) + 1);
}

export function mostFrequent(counts?: Map<string, number>): string | undefined {
  if (!counts || counts.size === 0) return undefined;
  let bestKey: string | undefined;
  let bestCount = -1;
  counts.forEach((count, key) => {
    if (count > bestCount) {
      bestCount = count;
      bestKey = key;
    }
  });
  return bestKey;
}

export function calculatePercent(num: number, den: number): string {
  return den === 0 ? '0%' : `${Math.round((num / den) * 100)}%`;
}

/**
 * Parsing CSV murni menggunakan PapaParse (tanpa akses DOM/Worker/IndexedDB).
 */
export function parseCsvTextPure(csvText: string): Promise<any[][]> {
  const cleaned = stripBom(csvText);
  if (!cleaned.trim()) return Promise.resolve([]);

  return new Promise<any[][]>((resolve, reject) => {
    Papa.parse(cleaned, {
      header: false,
      skipEmptyLines: 'greedy',
      complete: (results) => {
        resolve(Array.isArray(results.data) ? (results.data as any[][]) : []);
      },
      error: (error: any) => reject(error instanceof Error ? error : new Error(String(error))),
    });
  });
}

/**
 * TAHAP 2/3 — Pisahkan tahap parsing dari agregasi.
 * Parse header, tanggal, angka, CCTV, ULP, regu, dan bangun indeks Map SATU KALI
 * per versi snapshot spreadsheet sehingga ganti filter tidak mem-parse ulang maupun refetch.
 */
export function parseSheetsSnapshot(raw: RawSheetsSnapshot, signature = ''): ParsedDataset {
  const {
    woRows = [],
    poRows = [],
    petugasRows = [],
    ulpRows = [],
    poskoRows = [],
    cctvDataRows = [],
    reguRows = [],
    anomaliRows = [],
  } = raw;

  // 1. Parse REGU sheet -> validRegusSet + reguByKey Map
  const validRegusSet = new Set<string>();
  const reguDisplayMap = new Map<string, string>();
  const reguSheetUlpId = new Map<string, string>();
  const reguByKey = new Map<string, { display: string; ulpId: string }>();

  if (reguRows.length > 0) {
    const { headerRowIdx: reguHeaderIdx, colIndices: reguCols } = findHeaderAndCols(reguRows, [
      'nama regu',
      'name',
      'ulp id',
      'ulp',
    ]);
    const reguDataStart = reguHeaderIdx !== -1 ? reguHeaderIdx + 1 : 0;
    const nameIdx = reguCols[0] !== -1 ? reguCols[0] : reguCols[1];
    const ulpIdIdx = reguCols[2] !== -1 ? reguCols[2] : reguCols[3];

    if (nameIdx !== -1) {
      for (let i = reguDataStart; i < reguRows.length; i++) {
        const row = reguRows[i];
        if (!Array.isArray(row)) continue;
        const rawName = String(row[nameIdx] || '').trim();
        if (!rawName) continue;
        const display = rawName.toUpperCase().replace(/\s+/g, ' ');
        const key = display.replace(/\s+/g, '');
        if (!key || key === 'NAMAREGU' || key === 'REGU' || key === 'NAME') continue;
        const ulpId = ulpIdIdx !== -1 && row[ulpIdIdx] !== undefined ? String(row[ulpIdIdx] || '').trim() : '';
        validRegusSet.add(key);
        reguDisplayMap.set(key, display);
        if (ulpId) reguSheetUlpId.set(key, ulpId);
        reguByKey.set(key, { display, ulpId });
      }
    } else {
      for (let i = reguDataStart; i < reguRows.length; i++) {
        const row = reguRows[i];
        if (!Array.isArray(row)) continue;
        const val = String(row[0] || '').trim();
        if (!val) continue;
        const upper = val.toUpperCase();
        if (upper === 'NAMA REGU' || upper === 'REGU' || upper === 'ID' || upper === 'NO' || upper === 'NAMA_REGU') {
          continue;
        }
        const key = upper.replace(/\s+/g, '');
        validRegusSet.add(key);
        reguByKey.set(key, { display: upper, ulpId: '' });
      }
    }
  }
  const hasValidRegus = validRegusSet.size > 0;

  // 2. Parse ULP sheet -> ulpById Map + ordered list
  const ulpById = new Map<string, string>();
  const dynamicUlpsList: string[] = [];
  const { headerRowIdx: ulpHeaderIdx, colIndices: ulpCols, missingRequired: ulpMissing } = findHeaderAndCols(
    ulpRows,
    ['id', 'name'],
    ['id', 'name']
  );
  if (ulpRows.length > 0 && ulpMissing.length > 0) {
    throw new Error(
      `Struktur tab "ULP" tidak valid atau salah tab. Kolom wajib tidak ditemukan: ${ulpMissing.join(', ')}.`
    );
  }
  if (ulpCols[0] !== -1 && ulpCols[1] !== -1) {
    for (let i = ulpHeaderIdx + 1; i < ulpRows.length; i++) {
      const row = ulpRows[i];
      if (!Array.isArray(row)) continue;
      const id = String(row[ulpCols[0]] || '').trim();
      const name = String(row[ulpCols[1]] || '').trim();
      if (id && name) ulpById.set(id, name);
    }
  }
  if (ulpCols[1] !== -1) {
    for (let i = ulpHeaderIdx + 1; i < ulpRows.length; i++) {
      const row = ulpRows[i];
      if (!Array.isArray(row)) continue;
      const name = String(row[ulpCols[1]] || '').trim();
      if (name && name.toLowerCase() !== 'name' && name.toLowerCase() !== 'nama') {
        const uNameCap = standardizeUlpName(name);
        if (uNameCap && !dynamicUlpsList.includes(uNameCap)) {
          dynamicUlpsList.push(uNameCap);
        }
      }
    }
  }

  const ulpList = dynamicUlpsList.length > 0 ? dynamicUlpsList : DEFAULT_ULP_LIST;
  const allowedRegusNormSet = new Set(ulpList.map((x) => x.replace(/\s+/g, '').toUpperCase()));
  const isUp3Regu = (r: string) => {
    if (!r) return false;
    return allowedRegusNormSet.has(normalizeReguKey(r));
  };

  // 3. Parse POSKO sheet -> poskoToUlpId Map
  const allPoskosList: string[] = [];
  const poskoToUlpId = new Map<string, string>();
  const { headerRowIdx: poskoHeaderIdx, colIndices: poskoCols } = findHeaderAndCols(poskoRows, [
    'posko',
    'poskoid',
    'ulp_id',
  ]);
  if (poskoCols[0] !== -1) {
    for (let i = poskoHeaderIdx + 1; i < poskoRows.length; i++) {
      const row = poskoRows[i];
      if (!Array.isArray(row)) continue;
      const poskoRawName = String(row[poskoCols[0]] || '').trim();
      const poskoName = normalizeForMatch(poskoRawName);
      const ulpIdFromCol = poskoCols[2] !== -1 ? String(row[poskoCols[2]] || '').trim() : '';
      const poskoIdFromCol = poskoCols[1] !== -1 ? String(row[poskoCols[1]] || '').trim() : '';
      const ulpId = poskoIdFromCol || ulpIdFromCol;
      if (poskoName && ulpId) poskoToUlpId.set(poskoName, ulpId);
      if (poskoRawName && poskoRawName.toLowerCase() !== 'posko' && !poskoRawName.toLowerCase().includes('nama')) {
        const pNameCap = standardizeUlpName(poskoRawName);
        if (pNameCap && !allPoskosList.includes(pNameCap)) {
          allPoskosList.push(pNameCap);
        }
      }
    }
  }

  // 4. Parse PETUGAS sheet -> officerByNameKey & officersByUlp Map indices
  const { headerRowIdx: petugasHeaderIdx, colIndices: petugasCols, missingRequired: petugasMissing } =
    findHeaderAndCols(petugasRows, ['name', 'ulpId', 'ulp'], ['name']);
  if (petugasRows.length > 0 && petugasMissing.length > 0) {
    throw new Error(
      `Struktur tab "PETUGAS" tidak valid atau salah tab. Kolom wajib tidak ditemukan: ${petugasMissing.join(', ')}.`
    );
  }

  const officerToUlp = new Map<string, string>();
  const officerByNameKey = new Map<string, ParsedOfficer>();
  const officersByUlp = new Map<string, ParsedOfficer[]>();
  const officers: ParsedOfficer[] = [];
  const officerUlpsSet = new Set<string>();

  if (petugasCols[0] !== -1) {
    for (let i = petugasHeaderIdx + 1; i < petugasRows.length; i++) {
      const row = petugasRows[i];
      if (!Array.isArray(row)) continue;
      const name = String(row[petugasCols[0]] || '').trim();
      if (!name || name.toLowerCase() === 'name' || name.toLowerCase() === 'nama') continue;
      const ulpId = petugasCols[1] !== -1 ? String(row[petugasCols[1]] || '').trim() : '';
      const directUlp = petugasCols[2] !== -1 ? String(row[petugasCols[2]] || '').trim() : '';
      const rawUlpName = ulpById.get(ulpId) || directUlp || 'Unknown';
      const displayUlp = rawUlpName.replace(/^POSKO ULP\s+/i, '').trim();
      const canonicalUlp = getCanonicalUlpName(standardizeUlpName(rawUlpName), ulpList);
      const isUp3 = isUp3Regu(displayUlp);
      const nameKey = cleanName(name);

      const officer: ParsedOfficer = {
        name,
        nameKey,
        ulpId,
        directUlp,
        ulp: canonicalUlp,
        displayUlp,
        isUp3,
      };
      officers.push(officer);
      officerToUlp.set(nameKey, canonicalUlp);
      officerByNameKey.set(nameKey, officer);
      if (isUp3) {
        let bucket = officersByUlp.get(canonicalUlp);
        if (!bucket) {
          bucket = [];
          officersByUlp.set(canonicalUlp, bucket);
        }
        bucket.push(officer);
      }
      if (canonicalUlp !== 'UNKNOWN' && isUp3Regu(canonicalUlp)) {
        officerUlpsSet.add(canonicalUlp);
      }
    }
  }

  let allUlps = Array.from(officerUlpsSet).sort((a, b) => {
    const idxA = ulpList.indexOf(a);
    const idxB = ulpList.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });
  if (allUlps.length === 0) allUlps = [...ulpList];
  const allUlpsSet = new Set(allUlps);

  const ulpCtx = {
    ulpMap: ulpById,
    poskoToUlpIdMap: poskoToUlpId,
    officerToUlp,
    ulpList,
    allUlps,
  };

  // 5. Parse WO sheet strictly by header names (no hardcoded fallback indices)
  const woTargets = [
    'nama petugas', 'cctv', 'tgl', 'no laporan', 'nama regu',
    'ulp', 'tgl pengerjaan', 'tgl selesai', 'sumber lapor', 'pelapor',
    'shift', 'rpt', 'rct', 'durasi wo', 'posko', 'rating', 'poskoid', 'apkt status',
    'check in petugas', 'tgl penugasan regu', 'tgl dalam perjalanan', 'tgl nyala', 'check out petugas',
    'tgl lapor', 'tgl lap',
  ];
  const { headerRowIdx: woHeaderIdx, colIndices: woCols, missingRequired: woMissing } = findHeaderAndCols(
    woRows,
    woTargets,
    ['nama petugas', 'cctv', 'no laporan']
  );

  const woNameIdx = woCols[0];
  const woCctvIdx = woCols[1];
  const woDateIdx = woCols[2] !== -1 ? woCols[2] : (woCols[23] !== -1 ? woCols[23] : (woCols[24] !== -1 ? woCols[24] : woCols[19]));
  const woIdIdx = woCols[3];
  const woReguIdx = woCols[4];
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
  const woApktStatusIdx = woCols[17];
  const woCheckInIdx = woCols[18];
  const woTglPenugasanIdx = woCols[19];
  const woTglPerjalananIdx = woCols[20];
  const woTglNyalaIdx = woCols[21];
  const woCheckOutIdx = woCols[22];
  const woTglLapIdx = woCols[24];
  const woTglLaporIdx = woTglLapIdx !== -1 ? woTglLapIdx : (woCols[23] !== -1 ? woCols[23] : woDateIdx);

  if (woRows.length > 0) {
    const missingWoCols = [...woMissing];
    if (woDateIdx === -1) missingWoCols.push('tgl / tgl lapor');
    if (missingWoCols.length > 0) {
      const looksLikePo = findHeaderAndCols(woRows, ['no tugas']).colIndices[0] !== -1;
      throw new Error(
        `Struktur tab "WO" ${looksLikePo ? 'kemungkinan salah tab (terbaca seperti PO)' : 'tidak lengkap'}. Kolom wajib tidak ditemukan: ${missingWoCols.join(', ')}.`
      );
    }
  }

  const dateTimeIndices = [
    woDateIdx, woTglPengerjaanIdx, woTglSelesaiIdx,
    woCheckInIdx, woTglPenugasanIdx, woTglPerjalananIdx,
    woTglNyalaIdx, woCheckOutIdx, woTglLaporIdx,
  ].filter((idx) => idx !== -1);

  const regusByUlp = new Map<string, Set<string>>();
  const woBaseDropReasons: Record<string, number> = {};
  let woBaseDropTotal = 0;
  const woParsedRows: ParsedWoRow[] = [];
  const woDataStart = woHeaderIdx !== -1 ? woHeaderIdx + 1 : 0;

  for (let i = woDataStart; i < woRows.length; i++) {
    const row = woRows[i];
    if (!Array.isArray(row) || row.every((c) => String(c ?? '').trim() === '')) {
      woBaseDropTotal++;
      incrementDropReason(woBaseDropReasons, 'Baris kosong / tidak lengkap');
      continue;
    }

    const rawReportId = String(row[woIdIdx] || '').trim();
    const reportId = normalizeUniqueId(rawReportId);
    if (!reportId) {
      woBaseDropTotal++;
      incrementDropReason(woBaseDropReasons, 'ID laporan kosong');
      continue;
    }

    const reguValue = woReguIdx !== -1 && woReguIdx < row.length ? String(row[woReguIdx] || '').trim() : '';
    const nameRaw = woNameIdx !== -1 && woNameIdx < row.length ? String(row[woNameIdx] || '').trim() : '';
    const nameKey = cleanName(nameRaw);
    const woPoskoValue = woPoskoIdx !== -1 && woPoskoIdx < row.length ? String(row[woPoskoIdx] || '').trim() : '';
    const poskoidRaw = woPoskoidIdx !== -1 && woPoskoidIdx < row.length ? String(row[woPoskoidIdx] || '').trim() : '';
    const ulpNameFromWo = woUlpIdx !== -1 && woUlpIdx < row.length ? String(row[woUlpIdx] || '').trim() : '';

    const resolvedUlp = resolveRowUlp(
      {
        nameKey,
        poskoValue: woPoskoValue,
        poskoIdRaw: poskoidRaw,
        directUlpRaw: ulpNameFromWo,
      },
      ulpCtx
    );

    if (reguValue && reguValue.toUpperCase() !== 'UNKNOWN' && reguValue.toLowerCase() !== 'nama regu' && resolvedUlp.canonicalUlp !== 'UNKNOWN') {
      let rSet = regusByUlp.get(resolvedUlp.canonicalUlp);
      if (!rSet) {
        rSet = new Set();
        regusByUlp.set(resolvedUlp.canonicalUlp, rSet);
      }
      rSet.add(reguValue);
    }

    if (hasValidRegus && !isReguAllowed(reguValue, validRegusSet)) {
      woBaseDropTotal++;
      incrementDropReason(woBaseDropReasons, 'Regu tidak terdaftar');
      continue;
    }

    const rowDateRaw = woDateIdx !== -1 && woDateIdx < row.length ? String(row[woDateIdx] || '').trim() : '';
    const rowDate = parseSheetDate(rowDateRaw);
    if (!rowDate) {
      woBaseDropTotal++;
      incrementDropReason(woBaseDropReasons, 'Tanggal kosong / tidak valid');
      continue;
    }

    if (!resolvedUlp.isUp3) {
      woBaseDropTotal++;
      incrementDropReason(woBaseDropReasons, 'ULP di luar UP3 Padang');
      continue;
    }

    const properName = nameKey ? (officerByNameKey.get(nameKey)?.name || nameRaw) : nameRaw;
    const nameKeyForProper = cleanName(properName);
    const cleanRegu = normalizeReguKey(reguValue);
    const rowHasCctv = woCctvIdx !== -1 && row.length > woCctvIdx ? isCctv(row[woCctvIdx]) : false;

    const rptParsed = woRptIdx !== -1 && row[woRptIdx] !== undefined ? parseNumericValue(row[woRptIdx]) : null;
    const rpt = rptParsed !== null ? rptParsed : -1;
    const rctParsed = woRctIdx !== -1 && row[woRctIdx] !== undefined ? parseNumericValue(row[woRctIdx]) : null;
    const rct = rctParsed !== null ? rctParsed : -1;

    const durasiParsed = woDurasiWoIdx !== -1 && row[woDurasiWoIdx] !== undefined ? parseNumericValue(row[woDurasiWoIdx]) : null;
    const durasiWo = durasiParsed !== null ? durasiParsed : rpt;

    const sourceRaw = woSourceIdx !== -1 && woSourceIdx < row.length ? String(row[woSourceIdx] || '').trim().toUpperCase() : '';
    const ratingStr = woRatingIdx !== -1 && woRatingIdx < row.length ? String(row[woRatingIdx] || '').trim() : '';
    const ratingInt = ratingStr === '' ? NaN : parseInt(ratingStr, 10);
    const ratingVal = isNaN(ratingInt) ? null : ratingInt;
    const isPlnMobile = sourceRaw.includes('PLN MOBILE') || sourceRaw === 'PLN_MOBILE' || ratingVal !== null;
    const apktStatus = woApktStatusIdx !== -1 && woApktStatusIdx < row.length ? String(row[woApktStatusIdx] || '').trim().toUpperCase() : '';
    const isSelesai = woApktStatusIdx === -1 ? true : apktStatus === 'SELESAI';

    const rowToProcess = [...row];
    if (woNameIdx !== -1 && woNameIdx < rowToProcess.length) {
      rowToProcess[woNameIdx] = properName;
    }
    if (woUlpIdx !== -1) {
      while (rowToProcess.length <= woUlpIdx) rowToProcess.push('');
      rowToProcess[woUlpIdx] = resolvedUlp.canonicalUlp;
    }
    if (woCctvIdx !== -1) {
      while (rowToProcess.length <= woCctvIdx) rowToProcess.push('');
      rowToProcess[woCctvIdx] = rowHasCctv ? 'CCTV' : String(row[woCctvIdx] || '').trim();
    }
    for (let j = 0; j < dateTimeIndices.length; j++) {
      const idx = dateTimeIndices[j];
      if (idx < rowToProcess.length) {
        const val = String(rowToProcess[idx] || '').trim();
        if (val) {
          const parsed = idx === woDateIdx ? rowDate : parseSheetDate(val);
          if (parsed) rowToProcess[idx] = formatDateTime(parsed);
        }
      }
    }

    const tglLaporVal = String(rowToProcess[woTglLaporIdx] || rowToProcess[woDateIdx] || rowDateRaw);

    woParsedRows.push({
      reportId,
      rawReportId: rawReportId.toUpperCase(),
      dateMs: rowDate.getTime(),
      dateRaw: rowDateRaw,
      cleanRegu,
      reguValue,
      nameKey,
      nameKeyForProper,
      properName,
      ulp: resolvedUlp.canonicalUlp,
      poskoName: resolvedUlp.poskoName,
      isCctv: rowHasCctv,
      rpt,
      rct,
      durasiWo,
      sourceRaw,
      ratingStr,
      ratingVal,
      isPlnMobile,
      apktStatus,
      isSelesai,
      shift: woShiftIdx !== -1 ? String(row[woShiftIdx] || 'null').toUpperCase().trim() : 'NULL',
      tglLaporVal,
      rawRow: rowToProcess,
    });
  }

  // 6. Parse PO sheet strictly by header names (no hardcoded fallback indices)
  const poTargets = [
    'nama petugas', 'cctv', 'tgl', 'no tugas', 'nama regu',
    'ulp', 'posko', 'rating', 'sumber laporan', 'sumber lapor', 'sumber', 'tgl lapor', 'tgl lap',
  ];
  const { headerRowIdx: poHeaderIdx, colIndices: poCols, missingRequired: poMissing } = findHeaderAndCols(
    poRows,
    poTargets,
    ['nama petugas', 'cctv', 'no tugas']
  );

  const poNameIdx = poCols[0];
  const poCctvIdx = poCols[1];
  const poDateIdx = poCols[2] !== -1 ? poCols[2] : (poCols[11] !== -1 ? poCols[11] : poCols[12]);
  const poIdIdx = poCols[3];
  const poReguIdx = poCols[4];
  const poUlpIdx = poCols[5];
  const poPoskoIdx = poCols[6];

  if (poRows.length > 0) {
    const missingPoCols = [...poMissing];
    if (poDateIdx === -1) missingPoCols.push('tgl / tgl lapor');
    if (missingPoCols.length > 0) {
      const looksLikeWo = findHeaderAndCols(poRows, ['no laporan']).colIndices[0] !== -1;
      throw new Error(
        `Struktur tab "PO" ${looksLikeWo ? 'kemungkinan salah tab (terbaca seperti WO)' : 'tidak lengkap'}. Kolom wajib tidak ditemukan: ${missingPoCols.join(', ')}.`
      );
    }
  }

  const poBaseDropReasons: Record<string, number> = {};
  let poBaseDropTotal = 0;
  const poParsedRows: ParsedPoRow[] = [];
  const poDataStart = poHeaderIdx !== -1 ? poHeaderIdx + 1 : 0;

  for (let i = poDataStart; i < poRows.length; i++) {
    const row = poRows[i];
    if (!Array.isArray(row) || row.every((c) => String(c ?? '').trim() === '')) {
      poBaseDropTotal++;
      incrementDropReason(poBaseDropReasons, 'Baris kosong / tidak lengkap');
      continue;
    }

    const rawTaskId = String(row[poIdIdx] || '').trim();
    const taskId = normalizeUniqueId(rawTaskId);
    if (!taskId) {
      poBaseDropTotal++;
      incrementDropReason(poBaseDropReasons, 'ID tugas kosong');
      continue;
    }

    const rowDateRaw = poDateIdx !== -1 && poDateIdx < row.length ? String(row[poDateIdx] || '').trim() : '';
    const rowDate = parseSheetDate(rowDateRaw);
    if (!rowDate) {
      poBaseDropTotal++;
      incrementDropReason(poBaseDropReasons, 'Tanggal kosong / tidak valid');
      continue;
    }

    const nameKey = cleanName(row[poNameIdx]);
    if (!nameKey || nameKey === 'NAMAPETUGAS' || nameKey === 'NAME') {
      poBaseDropTotal++;
      incrementDropReason(poBaseDropReasons, 'Nama petugas kosong / header');
      continue;
    }

    const reguValue = poReguIdx !== -1 && poReguIdx < row.length ? String(row[poReguIdx] || '').trim() : '';
    if (hasValidRegus && !isReguAllowed(reguValue, validRegusSet)) {
      poBaseDropTotal++;
      incrementDropReason(poBaseDropReasons, 'Regu tidak terdaftar');
      continue;
    }

    const poPoskoValue = poPoskoIdx !== -1 && poPoskoIdx < row.length ? String(row[poPoskoIdx] || '').trim() : '';
    const ulpNameFromPo = poUlpIdx !== -1 && poUlpIdx < row.length ? String(row[poUlpIdx] || '').trim() : '';
    const resolvedUlp = resolveRowUlp(
      {
        nameKey,
        poskoValue: poPoskoValue,
        directUlpRaw: ulpNameFromPo,
      },
      ulpCtx
    );

    if (!resolvedUlp.isUp3) {
      poBaseDropTotal++;
      incrementDropReason(poBaseDropReasons, 'ULP di luar UP3 Padang');
      continue;
    }

    const properName = officerByNameKey.get(nameKey)?.name || String(row[poNameIdx] || '').trim();
    const nameKeyForProper = cleanName(properName);
    const cleanRegu = normalizeReguKey(reguValue);
    const rowHasCctv = poCctvIdx !== -1 && row.length > poCctvIdx ? isCctv(row[poCctvIdx]) : false;
    const tglFormatted = formatDateTime(rowDate);

    const poRowProcessed = [...row];
    if (poNameIdx !== -1 && poNameIdx < poRowProcessed.length) {
      poRowProcessed[poNameIdx] = properName;
    }
    if (poUlpIdx !== -1) {
      while (poRowProcessed.length <= poUlpIdx) poRowProcessed.push('');
      poRowProcessed[poUlpIdx] = resolvedUlp.canonicalUlp;
    }
    if (poCctvIdx !== -1) {
      while (poRowProcessed.length <= poCctvIdx) poRowProcessed.push('');
      poRowProcessed[poCctvIdx] = rowHasCctv ? 'CCTV' : String(row[poCctvIdx] || '').trim();
    }
    if (poDateIdx !== -1 && poDateIdx < poRowProcessed.length) {
      poRowProcessed[poDateIdx] = tglFormatted;
    }

    poParsedRows.push({
      taskId,
      rawTaskId,
      dateMs: rowDate.getTime(),
      cleanRegu,
      reguValue,
      nameKeyForProper,
      properName,
      ulp: resolvedUlp.canonicalUlp,
      isCctv: rowHasCctv,
      tglFormatted,
      rawRow: poRowProcessed,
    });
  }

  // 7. Parse CCTV_DATA sheet
  const cctvParsedRows: ParsedCctvRow[] = [];
  if (cctvDataRows.length > 0) {
    const { headerRowIdx: cctvHeaderIdx, colIndices: cctvCols } = findHeaderAndCols(cctvDataRows, [
      'tgl', 'tanggal', 'date', 'tgl lapor',
    ]);
    const cctvDateIdx = cctvCols[0] !== -1 ? cctvCols[0] : (cctvCols[1] !== -1 ? cctvCols[1] : (cctvCols[2] !== -1 ? cctvCols[2] : cctvCols[3]));
    const { colIndices: cctvUlpCols } = findHeaderAndCols(cctvDataRows, ['ulp', 'unit', 'kantor']);
    const cctvUlpIdx = cctvUlpCols[0] !== -1 ? cctvUlpCols[0] : (cctvUlpCols[1] !== -1 ? cctvUlpCols[1] : cctvUlpCols[2]);
    const cctvDataStart = cctvHeaderIdx !== -1 ? cctvHeaderIdx + 1 : 0;

    if (cctvDateIdx !== -1) {
      for (let i = cctvDataStart; i < cctvDataRows.length; i++) {
        const row = cctvDataRows[i];
        if (!Array.isArray(row) || row.length <= cctvDateIdx) continue;
        const rowDate = parseSheetDate(String(row[cctvDateIdx] || '').trim());
        if (!rowDate) continue;
        const ulp = cctvUlpIdx !== -1 && cctvUlpIdx < row.length
          ? getCanonicalUlpName(standardizeUlpName(String(row[cctvUlpIdx] || '')), ulpList)
          : '';
        cctvParsedRows.push({ dateMs: rowDate.getTime(), ulp });
      }
    }
  }

  // 8. Parse ANOMALI sheet
  const anomaliParsedRows: ParsedAnomaliRow[] = [];
  if (anomaliRows.length > 1) {
    const { headerRowIdx: anomaliHeaderIdx, colIndices: anomaliCols } = findHeaderAndCols(anomaliRows, [
      'no tugas', 'tgl lapor', 'nama petugas', 'ulp', 'jenis', 'deskripsi',
    ]);
    const aDataStart = anomaliHeaderIdx !== -1 ? anomaliHeaderIdx + 1 : 1;
    const aDateIdx = anomaliCols[1];
    const aUlpIdx = anomaliCols[3];

    for (let i = aDataStart; i < anomaliRows.length; i++) {
      const row = anomaliRows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const ulpRaw = aUlpIdx !== -1 ? String(row[aUlpIdx] || '').trim() : '';
      const ulp = ulpRaw ? getCanonicalUlpName(standardizeUlpName(ulpRaw), ulpList) : '';
      const parsedDate = aDateIdx !== -1 ? parseSheetDate(String(row[aDateIdx] || '').trim()) : null;
      anomaliParsedRows.push({
        row,
        dateMs: parsedDate ? parsedDate.getTime() : null,
        ulp,
      });
    }
  }

  return {
    signature,
    ulpList,
    allUlps,
    allUlpsSet,
    allPoskosList,
    ulpById,
    poskoToUlpId,
    officerByNameKey,
    officersByUlp,
    officers,
    validRegusSet,
    reguDisplayMap,
    reguSheetUlpId,
    reguByKey,
    regusByUlp,
    woHeaders: woRows[woHeaderIdx] || [],
    poHeaders: poRows[poHeaderIdx] || [],
    woIndices: {
      name: woNameIdx,
      ulp: woUlpIdx,
      cctv: woCctvIdx,
      tglLapor: woDateIdx,
      tglPengerjaan: woTglPengerjaanIdx,
      tglSelesai: woTglSelesaiIdx,
      source: woSourceIdx,
      reporter: woReporterIdx,
      shift: woShiftIdx,
      rpt: woRptIdx,
      rct: woRctIdx,
      apktNo: woIdIdx,
      regu: woReguIdx,
      apktStatus: woApktStatusIdx,
    },
    poIndices: {
      name: poNameIdx,
      ulp: poUlpIdx,
      cctv: poCctvIdx,
      id: poIdIdx,
      regu: poReguIdx,
      tgl: poDateIdx,
    },
    woApktStatusIdx,
    woParsedRows,
    poParsedRows,
    woBaseDropReasons,
    woBaseDropTotal,
    poBaseDropReasons,
    poBaseDropTotal,
    cctvParsedRows,
    anomaliParsedRows,
  };
}
