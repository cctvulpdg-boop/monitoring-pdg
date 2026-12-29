export interface HeaderMappingResult {
  headerRowIdx: number;
  colIndices: number[];
  missingRequired: string[];
}

export interface UlnResolutionContext {
  ulpMap: Map<string, string>;
  poskoToUlpIdMap: Map<string, string>;
  officerToUlp: Map<string, string>;
  ulpList: string[];
  allUlps: string[];
}

export interface ResolvedRowUlp {
  ulp: string;
  canonicalUlp: string;
  isUp3: boolean;
  poskoName: string;
}

const DAY_NAME_REGEX =
  /^(senin|selasa|rabu|kamis|jum['’]?at|sabtu|minggu|sen|sel|rab|kam|jum|sab|min|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)[,\s]+/i;

// Kamus bulan HANYA untuk nama bulan — TIDAK memuat angka "01"-"12" agar
// tanggal angka seperti "02/12/2026" tidak pernah tertukar menjadi 12 Februari.
const MONTH_NAME_MAP: Record<string, number> = {
  jan: 0, januari: 0, january: 0,
  feb: 1, februari: 1, february: 1,
  mar: 2, maret: 2, march: 2, mrt: 2,
  apr: 3, april: 3,
  mei: 4, may: 4,
  jun: 5, juni: 5, june: 5,
  jul: 6, juli: 6, july: 6,
  agu: 7, agustus: 7, aug: 7, august: 7, agt: 7, agh: 7,
  sep: 8, sept: 8, september: 8,
  okt: 9, oktober: 9, oct: 9, october: 9,
  nov: 10, november: 10,
  des: 11, desember: 11, dec: 11, december: 11,
};

const NEGATED_CCTV_REGEX =
  /\b(TIDAK|TANPA|NON|BELUM|NO|NOT|NONE)(?:[\s_-]+(?:PAKAI|ADA|MENGGUNAKAN))?[\s_-]*CCTV\b/i;
const TRAILING_NEGATED_CCTV_REGEX =
  /\bCCTV[\s_-]*(TIDAK|OFF|MATI|RUSAK|NONE|KOSONG|NO)\b/i;

export function stripBom(text: string): string {
  if (!text) return "";
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function cleanHeaderCell(val: unknown): string {
  return String(val ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function cleanName(name: unknown): string {
  return String(name ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function normalizeForMatch(str: unknown): string {
  return String(str ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .trim();
}

/**
 * Normalisasi tunggal untuk ID unik (No Laporan WO & No Tugas PO).
 * Digunakan seragam di kartu, tabel, deduplikasi, dan modal detail.
 */
export function normalizeUniqueId(value: unknown): string {
  return String(value ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/**
 * Normalisasi tunggal nama/kode regu (menghapus awalan POSKO/ULP dan spasi).
 * Digunakan seragam di WO, PO, tabel regu, dan modal detail.
 */
export function normalizeReguKey(reguValue: unknown): string {
  return String(reguValue ?? "")
    .toUpperCase()
    .replace(/^POSKO ULP\s+/i, "")
    .replace(/^ULP\s+/i, "")
    .replace(/^POSKO\s+/i, "")
    .replace(/\s+/g, "")
    .trim();
}

export function isReguAllowed(reguValue: unknown, validRegusSet: Set<string>): boolean {
  if (validRegusSet.size === 0) return true;
  const rawKey = String(reguValue ?? "").toUpperCase().replace(/\s+/g, "").trim();
  if (!rawKey) return false;
  if (validRegusSet.has(rawKey)) return true;
  const strippedKey = normalizeReguKey(reguValue);
  return strippedKey !== "" && validRegusSet.has(strippedKey);
}

/**
 * Aturan tunggal penentuan penggunaan CCTV di seluruh aplikasi
 * (agregasi WO, agregasi PO, filter modal, dan halaman Anomali).
 */
export function isCctv(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  const raw = String(value).replace(/\u00a0/g, " ").trim().toUpperCase();
  if (!raw) return false;
  if (raw === "-" || raw === "0" || raw === "FALSE" || raw === "TIDAK" || raw === "NO" || raw === "NON" || raw === "N/A" || raw === "NULL") {
    return false;
  }
  if (!raw.includes("CCTV")) return false;
  if (NEGATED_CCTV_REGEX.test(raw) || TRAILING_NEGATED_CCTV_REGEX.test(raw)) {
    return false;
  }
  return true;
}

export function standardizeUlpName(name: unknown): string {
  if (!name) return "";
  return String(name)
    .toUpperCase()
    .replace(/^POSKO ULP\s+/i, "")
    .replace(/^ULP\s+/i, "")
    .replace(/^POSKO\s+/i, "")
    .trim();
}

export function getCanonicalUlpName(name: string, ulpList: string[]): string {
  if (!name) return "";
  const u = name.toUpperCase().trim();
  const normalizedU = u.replace(/\s+/g, "");
  if (!normalizedU) return "";

  // Exact normalized match first
  for (const su of ulpList) {
    const normalizedSu = su.replace(/\s+/g, "").toUpperCase();
    if (normalizedU === normalizedSu) {
      return su;
    }
  }

  // Fallback substring match
  for (const su of ulpList) {
    const normalizedSu = su.replace(/\s+/g, "").toUpperCase();
    if (normalizedSu && (u.includes(su.toUpperCase()) || normalizedU.includes(normalizedSu) || normalizedSu.includes(normalizedU))) {
      return su;
    }
  }

  return name.toUpperCase().trim();
}

/**
 * Aturan tunggal penentuan ULP untuk WO dan PO:
 * 1. ULP dari master petugas (berdasarkan nama petugas)
 * 2. Lookup posko -> ulpId -> nama ULP
 * 3. Lookup kolom poskoid langsung -> nama ULP
 * 4. Kolom ULP langsung pada baris WO/PO
 */
export function resolveRowUlp(
  params: {
    nameKey: string;
    poskoValue: string;
    poskoIdRaw?: string;
    directUlpRaw: string;
  },
  ctx: UlnResolutionContext
): ResolvedRowUlp {
  const officerUlp = params.nameKey ? ctx.officerToUlp.get(params.nameKey) || "" : "";

  const normalizedPosko = normalizeForMatch(params.poskoValue);
  const poskoIdFromMapping = normalizedPosko ? ctx.poskoToUlpIdMap.get(normalizedPosko) || "" : "";
  const finalPoskoId = poskoIdFromMapping || String(params.poskoIdRaw || "").trim();
  const ulpFromLookup = finalPoskoId ? standardizeUlpName(ctx.ulpMap.get(finalPoskoId) || "") : "";

  const ulpFromRow = standardizeUlpName(params.directUlpRaw);

  const chosen = officerUlp || ulpFromLookup || ulpFromRow || "UNKNOWN";
  const canonicalUlp = getCanonicalUlpName(standardizeUlpName(chosen), ctx.ulpList);
  const isUp3 = ctx.allUlps.includes(canonicalUlp);
  const poskoName = params.poskoValue || canonicalUlp;

  return {
    ulp: canonicalUlp,
    canonicalUlp,
    isUp3,
    poskoName,
  };
}

export function parseNumericValue(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return isNaN(value) || !isFinite(value) ? null : value;

  let s = String(value).replace(/\u00a0/g, " ").trim();
  if (!s || s === "-" || s.toLowerCase() === "null") return null;

  s = s.replace(/\s*(menit|mnt|min|m)$/i, "").replace(/\s+/g, "");
  if (!s) return null;

  const hasComma = s.includes(",");
  const hasDot = s.includes(".");

  if (hasComma && hasDot) {
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      s = s.replace(/,/g, "");
    }
  } else if (hasComma) {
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

export function isSaneYear(year: number): boolean {
  const maxYear = new Date().getFullYear() + 2;
  return year >= 2000 && year <= maxYear;
}

/**
 * Parser tanggal tunggal untuk seluruh aplikasi (googleSheetsService & DetailModal).
 * - Tanggal angka (02/12/2026) dibaca sebagai DD/MM/YYYY (default Indonesia id-ID),
 *   kecuali bulan > 12 dan hari <= 12 (swap aman).
 * - Format ISO (YYYY-MM-DD / YYYY-MM-DDTHH:mm:ss) dibaca sebagai tahun-bulan-hari.
 * - Kamus bulan hanya memuat nama bulan (tidak pernah angka "01"-"12").
 * - Mendukung serial Excel/Sheets (rentang tahun 2000-2100) dan Date(y,m,d,...) GViz.
 */
export function parseSheetDate(dateInput: unknown): Date | null {
  if (dateInput === null || dateInput === undefined) return null;
  if (dateInput instanceof Date) {
    return !isNaN(dateInput.getTime()) && isSaneYear(dateInput.getFullYear()) ? dateInput : null;
  }

  let cleanStr = String(dateInput).replace(/^\uFEFF/, "").trim();
  if (!cleanStr || cleanStr === "-") return null;

  // 0. Serial Excel / Google Sheets (rentang 2000-2100: 36526..73050)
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

  // 1. Google Visualization JSON Date(2026,3,11,14,30,0)
  if (cleanStr.startsWith("Date(")) {
    const matches = cleanStr.match(/\d+/g);
    if (matches && matches.length >= 3) {
      const y = parseInt(matches[0], 10);
      const m0 = parseInt(matches[1], 10);
      const d = parseInt(matches[2], 10);
      if (!isSaneYear(y) || m0 < 0 || m0 > 11 || d < 1 || d > 31) return null;
      const dt = new Date(
        y,
        m0,
        d,
        matches[3] ? parseInt(matches[3], 10) : 0,
        matches[4] ? parseInt(matches[4], 10) : 0,
        matches[5] ? parseInt(matches[5], 10) : 0
      );
      return !isNaN(dt.getTime()) && dt.getMonth() === m0 && dt.getDate() === d ? dt : null;
    }
    return null;
  }

  // 1b. ISO-8601 dengan pemisah T (mis. 2026-12-02T14:30:00.000Z atau +07:00)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(cleanStr)) {
    const isoDate = new Date(cleanStr);
    if (!isNaN(isoDate.getTime()) && isSaneYear(isoDate.getFullYear())) {
      return isoDate;
    }
    return null;
  }

  // 2. Hapus hanya nama hari di awal (tidak pernah menghapus nama bulan seperti "April", "Mar", "Mei")
  cleanStr = cleanStr
    .replace(DAY_NAME_REGEX, "")
    .replace(/[,()\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleanStr) return null;

  // 3. Pisahkan bagian waktu di akhir string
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

  // 4. Parse bagian tanggal
  const dateParts = cleanStr.split(/[-/. ]+/).filter((p) => p.length > 0);
  if (dateParts.length >= 3) {
    const p1 = dateParts[0].toLowerCase();
    const p2 = dateParts[1].toLowerCase();
    const p3 = dateParts[2].toLowerCase();

    let d = NaN;
    let m = NaN;
    let y = NaN;

    // Kasus 1: YYYY MM DD (ISO tanpa T)
    if (p1.length === 4 && /^\d{4}$/.test(p1)) {
      y = parseInt(p1, 10);
      if (Object.prototype.hasOwnProperty.call(MONTH_NAME_MAP, p2)) {
        m = MONTH_NAME_MAP[p2] + 1;
        d = parseInt(p3, 10);
      } else if (/^\d{1,2}$/.test(p2) && /^\d{1,2}$/.test(p3)) {
        m = parseInt(p2, 10);
        d = parseInt(p3, 10);
      }
    }
    // Kasus 2: DD/MM/YYYY atau format dengan nama bulan (02 Des 2026 / Des 02 2026)
    else {
      y = parseInt(p3, 10);
      if (p3.length === 2 && /^\d{2}$/.test(p3)) {
        y = (y > 70 ? 1900 : 2000) + y;
      }

      if (Object.prototype.hasOwnProperty.call(MONTH_NAME_MAP, p1)) {
        m = MONTH_NAME_MAP[p1] + 1;
        d = parseInt(p2, 10);
      } else if (Object.prototype.hasOwnProperty.call(MONTH_NAME_MAP, p2)) {
        m = MONTH_NAME_MAP[p2] + 1;
        d = parseInt(p1, 10);
      } else if (/^\d{1,2}$/.test(p1) && /^\d{1,2}$/.test(p2)) {
        // Default DD/MM/YYYY untuk tanggal angka (id-ID)
        d = parseInt(p1, 10);
        m = parseInt(p2, 10);
      }
    }

    // Hybrid swap hanya jika bulan > 12 dan hari <= 12
    if (!isNaN(d) && !isNaN(m) && m > 12 && d >= 1 && d <= 12) {
      const tmp = m;
      m = d;
      d = tmp;
    }

    if (isNaN(y) || !isSaneYear(y) || isNaN(m) || isNaN(d) || m < 1 || m > 12 || d < 1 || d > 31) {
      return null;
    }

    let hh = 0;
    let mm = 0;
    let ss = 0;
    if (timePart) {
      const isPM = /pm/i.test(timePart);
      const isAM = /am/i.test(timePart);
      const tParts = timePart.replace(/[apm\s]/ig, "").split(/[:.]+/).filter((x) => x.length > 0);
      if (tParts.length >= 2) {
        hh = parseInt(tParts[0], 10);
        mm = parseInt(tParts[1], 10);
        ss = tParts[2] ? parseInt(tParts[2], 10) : 0;
        if (isNaN(hh) || isNaN(mm) || isNaN(ss) || mm > 59 || ss > 59 || hh > 23) {
          return null;
        }
        if (hh < 12 && isPM) hh += 12;
        if (hh === 12 && isAM) hh = 0;
      }
    } else if (dateParts.length >= 5) {
      const ph = parseInt(dateParts[3], 10);
      const pm = parseInt(dateParts[4], 10);
      const ps = dateParts[5] ? parseInt(dateParts[5], 10) : 0;
      if (!isNaN(ph) && !isNaN(pm) && ph >= 0 && ph < 24 && pm >= 0 && pm < 60 && ps >= 0 && ps < 60) {
        hh = ph;
        mm = pm;
        ss = ps;
      }
    }

    const date = new Date(y, m - 1, d, hh, mm, ss);
    if (!isNaN(date.getTime()) && date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d) {
      return date;
    }
    return null;
  }

  return null;
}

export function formatDateTime(date: Date | null): string {
  if (!date || isNaN(date.getTime())) return "";
  const d = String(date.getDate()).padStart(2, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const y = date.getFullYear();
  const h = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  const s = String(date.getSeconds()).padStart(2, "0");
  return `${d}/${m}/${y} ${h}:${min}:${s}`;
}

export function formatDateCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const str = String(value).trim();
  if (!str) return "";

  // Format jam murni dari Excel serial pecahan (< 1)
  const normalizedStr = str.replace(",", ".");
  if (/^0\.\d+$/.test(normalizedStr)) {
    const serial = parseFloat(normalizedStr);
    const totalSeconds = Math.round(serial * 86400);
    const hh = String(Math.floor(totalSeconds / 3600) % 24).padStart(2, "0");
    const mm = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, "0");
    const ss = String(totalSeconds % 60).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  const parsed = parseSheetDate(str);
  if (parsed) {
    return formatDateTime(parsed);
  }
  return str;
}

export function matchHeaderColumn(row: string[], target: string): number {
  const t = target.toLowerCase().trim();
  // 1. Exact match selalu menang
  const exactIdx = row.indexOf(t);
  if (exactIdx !== -1) return exactIdx;

  if (t === "nama petugas" || t === "name") {
    let idx = row.findIndex((h) => h.includes("nama") && h.includes("petugas"));
    if (idx !== -1) return idx;
    idx = row.findIndex((h) => h.includes("personil") || h.includes("personel"));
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
  if (t === "no laporan") {
    return row.findIndex(
      (h) =>
        (h.includes("no") && h.includes("lap")) ||
        h === "id" ||
        h.includes("laporan id") ||
        h.includes("id laporan") ||
        (h.includes("apkt") && !h.includes("status"))
    );
  }
  if (t === "no tugas") {
    return row.findIndex(
      (h) =>
        ((h.includes("no") || h.includes("n0")) && h.includes("tug")) ||
        h === "id" ||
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

export function findHeaderAndCols(
  rows: any[][],
  targets: string[],
  requiredTargets: string[] = []
): HeaderMappingResult {
  if (!rows || rows.length === 0) {
    return {
      headerRowIdx: -1,
      colIndices: targets.map(() => -1),
      missingRequired: [...requiredTargets],
    };
  }

  let bestRowIdx = -1;
  let bestIndices = targets.map(() => -1);
  let maxMatches = 0;

  const scanLimit = Math.min(rows.length, 30);
  for (let r = 0; r < scanLimit; r++) {
    if (!Array.isArray(rows[r])) continue;
    const row = rows[r].map((h: any) => cleanHeaderCell(h));
    if (row.every((c) => c === "")) continue;

    const indices = targets.map((target) => matchHeaderColumn(row, target));
    const matchedIndices = new Set(indices.filter((i) => i !== -1));
    const matches = matchedIndices.size;

    if (matches > maxMatches) {
      maxMatches = matches;
      bestRowIdx = r;
      bestIndices = indices;
    }
    if (matches === targets.length) break;
  }

  if (maxMatches === 0) {
    return {
      headerRowIdx: -1,
      colIndices: targets.map(() => -1),
      missingRequired: [...requiredTargets],
    };
  }

  const missingRequired: string[] = [];
  for (const req of requiredTargets) {
    const idxInTargets = targets.indexOf(req);
    if (idxInTargets === -1 || bestIndices[idxInTargets] === -1) {
      missingRequired.push(req);
    }
  }

  return {
    headerRowIdx: bestRowIdx,
    colIndices: bestIndices,
    missingRequired,
  };
}

export function incrementDropReason(reasons: Record<string, number>, reason: string): void {
  reasons[reason] = (reasons[reason] || 0) + 1;
}
