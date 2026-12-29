import {
  CCTVUsage,
  DashboardData,
  DroppedRowsSummary,
  ReguPerformance,
} from '../types.ts';
import { getCanonicalUlpName, standardizeUlpName } from './dataRules.ts';
import {
  AggregationParams,
  bumpNested,
  calculatePercent,
  CountStat,
  formatDateOnly,
  mostFrequent,
  parseDateBound,
  ParsedDataset,
  parseSheetsSnapshot,
  RawSheetsSnapshot,
} from '../services/sheetParserService.ts';
import { aggregateWoData } from '../services/woAggregation.ts';
import { aggregatePoData } from '../services/poAggregation.ts';
import { aggregateRatingData } from '../services/ratingAggregation.ts';

export { parseSheetsSnapshot };
export type { AggregationParams, ParsedDataset, RawSheetsSnapshot };

/**
 * TAHAP 2/3 — Orkestrator agregasi murni yang menggabungkan modul WO, PO, dan Rating
 * langsung dari cache ParsedDataset + indeks Map (tanpa fetch jaringan / re-parsing).
 */
export function aggregateFromParsed(
  parsed: ParsedDataset,
  params: AggregationParams = {}
): DashboardData {
  const {
    startDate,
    endDate,
    selectedUlp,
    syncWarning,
    staleSheets,
    dataTimestamp,
    fromCache = false,
    isStale = false,
  } = params;

  const sMs = parseDateBound(startDate, false);
  const eMs = parseDateBound(endDate, true);
  const isWithinRange = (ms: number | null) => {
    if (sMs === null && eMs === null) return true;
    if (ms === null) return false;
    return (sMs === null || ms >= sMs) && (eMs === null || ms <= eMs);
  };

  const targetUlpFilter =
    selectedUlp && selectedUlp !== 'ALL'
      ? getCanonicalUlpName(standardizeUlpName(selectedUlp), parsed.ulpList)
      : null;

  const droppedRows: DroppedRowsSummary = {
    woTotal: parsed.woBaseDropTotal,
    poTotal: parsed.poBaseDropTotal,
    woReasons: { ...parsed.woBaseDropReasons },
    poReasons: { ...parsed.poBaseDropReasons },
  };

  const reguWoStats = new Map<string, CountStat>();
  const reguPoStats = new Map<string, CountStat>();
  const reguUlpCounts = new Map<string, Map<string, number>>();
  const officerReguCounts = new Map<string, Map<string, number>>();
  const reguDisplayLocal = new Map<string, string>(parsed.reguDisplayMap);

  const addReguRow = (
    stats: Map<string, CountStat>,
    regu: string,
    rawRegu: string,
    officerKey: string,
    ulp: string,
    hasCctv: boolean
  ) => {
    if (!regu || regu === 'UNKNOWN' || regu === 'NAMAREGU') return;
    let display = reguDisplayLocal.get(regu);
    if (!display) {
      display = rawRegu.toUpperCase().replace(/\s+/g, ' ').trim();
      reguDisplayLocal.set(regu, display);
    }
    const prev = stats.get(regu);
    if (prev) {
      prev.total++;
      if (hasCctv) prev.cctv++;
    } else {
      stats.set(regu, { total: 1, cctv: hasCctv ? 1 : 0 });
    }
    bumpNested(reguUlpCounts, regu, ulp);
    if (officerKey) bumpNested(officerReguCounts, officerKey, display);
  };

  // 1. WO & Over SLA aggregation
  const woResult = aggregateWoData(
    parsed,
    isWithinRange,
    targetUlpFilter,
    selectedUlp,
    droppedRows,
    addReguRow,
    reguWoStats
  );

  // 2. PO aggregation
  const poResult = aggregatePoData(
    parsed,
    isWithinRange,
    targetUlpFilter,
    droppedRows,
    addReguRow,
    reguPoStats
  );

  // 3. Rating aggregation
  const rating = aggregateRatingData(parsed, woResult.uniqueWoMap, targetUlpFilter);

  // 4. Officer CCTV usage (raw activity counts per petugas, using Map index)
  const up3Officers = targetUlpFilter
    ? (parsed.officersByUlp.get(targetUlpFilter) || [])
    : parsed.officers.filter((o) => o.isUp3);

  const mappedCctvUsage: CCTVUsage[] = up3Officers.map((officer, index) => {
    const woStats = woResult.officerWoRawStats.get(officer.nameKey) || { total: 0, cctv: 0 };
    const poStats = poResult.officerPoRawStats.get(officer.nameKey) || { total: 0, cctv: 0 };
    return {
      no: index + 1,
      namaPetugas: officer.name,
      regu: mostFrequent(officerReguCounts.get(officer.nameKey)) || '-',
      ulp: officer.displayUlp,
      jumlahWoTotal: woStats.total,
      totalWoPakaiCctv: woStats.cctv,
      persenWo: calculatePercent(woStats.cctv, woStats.total),
      jumlahPoTotal: poStats.total,
      totalPoPakaiCctv: poStats.cctv,
      persenPo: calculatePercent(poStats.cctv, poStats.total),
      persenPenggunaanCctv: calculatePercent(woStats.cctv + poStats.cctv, woStats.total + poStats.total),
    };
  });
  mappedCctvUsage.sort((a, b) => b.totalPoPakaiCctv - a.totalPoPakaiCctv);

  // 5. ULP Performance
  const ulpPerformance = parsed.allUlps.map((ulp) => {
    const woStats = woResult.ulpWoStatsMap.get(ulp) || { total: 0, cctv: 0 };
    const poStats = poResult.ulpPoStatsMap.get(ulp) || { total: 0, cctv: 0 };
    return {
      ulp,
      jumlahWoTotal: woStats.total,
      totalWoPakaiCctv: woStats.cctv,
      persenWo: calculatePercent(woStats.cctv, woStats.total),
      jumlahPoTotal: poStats.total,
      totalPoPakaiCctv: poStats.cctv,
      persenPo: calculatePercent(poStats.cctv, poStats.total),
      persenPenggunaanCctv: calculatePercent(woStats.cctv + poStats.cctv, woStats.total + poStats.total),
    };
  });
  ulpPerformance.sort((a, b) => {
    const idxA = parsed.ulpList.indexOf(a.ulp);
    const idxB = parsed.ulpList.indexOf(b.ulp);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    return a.ulp.localeCompare(b.ulp);
  });

  // 6. Regu Performance (using Map index reguByKey)
  const reguKeys = new Set<string>([...reguDisplayLocal.keys(), ...reguWoStats.keys(), ...reguPoStats.keys()]);
  const reguPerformance: ReguPerformance[] = Array.from(reguKeys).map((key) => {
    const wo = reguWoStats.get(key) || { total: 0, cctv: 0 };
    const po = reguPoStats.get(key) || { total: 0, cctv: 0 };
    const reguMeta = parsed.reguByKey.get(key);
    const sheetId = reguMeta?.ulpId || parsed.reguSheetUlpId.get(key) || '';
    const sheetUlp = sheetId
      ? getCanonicalUlpName(standardizeUlpName(parsed.ulpById.get(sheetId) || sheetId), parsed.ulpList)
      : '';
    return {
      regu: reguDisplayLocal.get(key) || reguMeta?.display || key,
      ulp: mostFrequent(reguUlpCounts.get(key)) || sheetUlp || 'Unknown',
      jumlahWoTotal: wo.total,
      totalWoPakaiCctv: wo.cctv,
      persenWo: calculatePercent(wo.cctv, wo.total),
      jumlahPoTotal: po.total,
      totalPoPakaiCctv: po.cctv,
      persenPo: calculatePercent(po.cctv, po.total),
      persenPenggunaanCctv: calculatePercent(wo.cctv + po.cctv, wo.total + po.total),
    };
  });

  // 7. CCTV_DATA counts
  let cctvRowsCountVal = 0;
  let latestCctvMs = -1;
  for (let i = 0; i < parsed.cctvParsedRows.length; i++) {
    const r = parsed.cctvParsedRows[i];
    if (!isWithinRange(r.dateMs)) continue;
    if (targetUlpFilter && r.ulp && r.ulp !== targetUlpFilter) continue;
    cctvRowsCountVal++;
    if (r.dateMs > latestCctvMs) latestCctvMs = r.dateMs;
  }

  // 8. Anomali list
  const finalAnomaliList: any[][] = [];
  for (let i = 0; i < parsed.anomaliParsedRows.length; i++) {
    const r = parsed.anomaliParsedRows[i];
    if (targetUlpFilter && r.ulp && r.ulp !== targetUlpFilter) continue;
    if (r.dateMs !== null && !isWithinRange(r.dateMs)) continue;
    finalAnomaliList.push(r.row);
  }

  if (finalAnomaliList.length === 0) {
    woResult.uniqueWoMap.forEach((wo) => {
      if (!wo.isWithinUlp) return;
      if (!wo.isCctv) {
        finalAnomaliList.push([wo.id, wo.dateRaw || '-', wo.name || '-', wo.ulp || '-', 'CCTV', 'WO Tanpa CCTV', wo.rpt >= 0 ? wo.rpt : '-', wo.rct >= 0 ? wo.rct : '-']);
      }
      if (wo.rpt >= 30 || wo.rct >= 180) {
        finalAnomaliList.push([wo.id, wo.dateRaw || '-', wo.name || '-', wo.ulp || '-', 'Laporan Pekerjaan Selesai', `WO Over SLA (RPT: ${wo.rpt}m, RCT: ${wo.rct}m)`, wo.rpt >= 0 ? wo.rpt : '-', wo.rct >= 0 ? wo.rct : '-']);
      }
    });

    for (let i = 0; i < parsed.poParsedRows.length; i++) {
      const r = parsed.poParsedRows[i];
      if (!isWithinRange(r.dateMs)) continue;
      if (targetUlpFilter && r.ulp !== targetUlpFilter) continue;
      if (!r.isCctv) {
        finalAnomaliList.push([r.rawTaskId || '-', r.tglFormatted || '-', r.properName || 'Tidak Terisi', r.ulp || 'Tidak Terisi', 'CCTV', 'PO Tanpa CCTV', '-', '-']);
      }
    }

    for (let i = 0; i < rating.rating12List.length; i++) {
      const row = rating.rating12List[i];
      const ulp = String(row[3] || 'Tidak Terisi').trim();
      if (targetUlpFilter && getCanonicalUlpName(standardizeUlpName(ulp), parsed.ulpList) !== targetUlpFilter) continue;
      finalAnomaliList.push([
        String(row[0] || row[1] || '-'),
        String(row[1] || '-'),
        String(row[2] || 'Tidak Terisi'),
        ulp,
        'Laporan Pekerjaan Selesai',
        'Rating Pelayanan Rendah (1-2 Stars)',
        '-',
        '-',
      ]);
    }
  }

  const effectiveTimestamp = dataTimestamp || Date.now();
  const lastSyncStr = new Date(effectiveTimestamp).toLocaleTimeString('id-ID');

  const dataFingerprint = [
    parsed.signature,
    startDate || '',
    endDate || '',
    selectedUlp || '',
    woResult.totalWoCount,
    woResult.totalWoCctvCount,
    poResult.totalPoCount,
    poResult.totalPoCctvCount,
    woResult.totalSlaGangguan,
    woResult.rptOver30Count,
    woResult.rptOver45Count,
    rating.totalWoPlnMobile,
    rating.rating5,
    rating.rating34,
    rating.rating12,
    rating.noRating,
    finalAnomaliList.length,
    cctvRowsCountVal,
    droppedRows.woTotal,
    droppedRows.poTotal,
    syncWarning || '',
    fromCache ? 'C' : 'L',
    isStale ? 'S' : 'F',
  ].join('::');

  return {
    anomaliList: finalAnomaliList,
    totalAnomali: finalAnomaliList.length,
    summary: {
      totalBaca: woResult.totalWoCount,
      totalValid: woResult.totalWoCctvCount,
      tidakValid: woResult.totalWoCount - woResult.totalWoCctvCount,
      totalPo: poResult.totalPoCount,
      totalPoCctv: poResult.totalPoCctvCount,
      lastSync: lastSyncStr,
      dataAktif: poResult.totalPoCount,
      cctvRowsCount: cctvRowsCountVal,
      cctvLastDate: latestCctvMs > 0 ? formatDateOnly(latestCctvMs) : '-',
      woRowsCount: woResult.rawWoRowsFull.length,
      woLastDate: woResult.latestWoMs > 0 ? formatDateOnly(woResult.latestWoMs) : '-',
      poRowsCount: poResult.filteredPoRows.length,
      poLastDate: poResult.latestPoMs > 0 ? formatDateOnly(poResult.latestPoMs) : '-',
      syncWarning,
      staleSheets,
      droppedRows,
      dataTimestamp: effectiveTimestamp,
      fromCache,
      isStale,
      dataFingerprint,
    },
    allUlps: parsed.allUlps,
    allPoskos: Array.from(woResult.allPoskosSet).sort(),
    overSla: woResult.overSla,
    officerPerformance: mappedCctvUsage.map((u) => ({
      name: u.namaPetugas,
      regu: u.regu,
      ulp: u.ulp,
      jumlahWoTotal: u.jumlahWoTotal,
      totalWoPakaiCctv: u.totalWoPakaiCctv,
      persenWo: u.persenWo,
      jumlahPoTotal: u.jumlahPoTotal,
      totalPoPakaiCctv: u.totalPoPakaiCctv,
      persenPo: u.persenPo,
    })),
    ulpPerformance,
    rating,
    cctvUsage: mappedCctvUsage,
    rawWoRows: woResult.rawWoRowsFull,
    rawPoRows: poResult.filteredPoRows,
    reguPerformance,
    allWoRows: woResult.allWoRows,
    allPoRows: poResult.allPoRows,
    woHeaders: parsed.woHeaders,
    poHeaders: parsed.poHeaders,
    woIndices: parsed.woIndices,
    poIndices: parsed.poIndices,
  };
}
