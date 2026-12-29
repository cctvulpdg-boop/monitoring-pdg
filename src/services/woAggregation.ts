import { DashboardData, DroppedRowsSummary } from '../types.ts';
import { incrementDropReason, standardizeUlpName } from '../lib/dataRules.ts';
import { CountStat, ParsedDataset } from './sheetParserService.ts';

export interface UniqueWoEntry {
  id: string;
  rpt: number;
  rct: number;
  isCctv: boolean;
  name: string;
  nameKey: string;
  ulp: string;
  posko: string;
  dateMs: number;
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
  isSelesai: boolean;
  rawRow: any[];
}

export interface WoAggregationResult {
  allWoRows: any[][];
  rawWoRowsFull: any[][];
  uniqueWoMap: Map<string, UniqueWoEntry>;
  officerWoRawStats: Map<string, CountStat>;
  ulpWoStatsMap: Map<string, CountStat>;
  ulpWoOverSlaStatsMap: Map<string, CountStat>;
  totalWoCount: number;
  totalWoCctvCount: number;
  latestWoMs: number;
  allPoskosSet: Set<string>;
  overSla: DashboardData['overSla'];
  totalSlaGangguan: number;
  rptOver30Count: number;
  rptOver45Count: number;
}

export function aggregateWoData(
  parsed: ParsedDataset,
  isWithinRange: (ms: number | null) => boolean,
  targetUlpFilter: string | null,
  selectedUlp: string | undefined,
  droppedRows: DroppedRowsSummary,
  addReguRow: (
    stats: Map<string, CountStat>,
    regu: string,
    rawRegu: string,
    officerKey: string,
    ulp: string,
    hasCctv: boolean
  ) => void,
  reguWoStats: Map<string, CountStat>
): WoAggregationResult {
  const allWoRows: any[][] = [];
  const uniqueWoMap = new Map<string, UniqueWoEntry>();
  const officerWoRawStats = new Map<string, CountStat>();
  const woOverSlaRptList: any[][] = [];
  const officerRptOverSlaCount = new Map<string, number>();
  const officerRctOverSlaCount = new Map<string, number>();
  let latestWoMs = -1;

  for (let i = 0; i < parsed.woParsedRows.length; i++) {
    const r = parsed.woParsedRows[i];
    if (!isWithinRange(r.dateMs)) {
      droppedRows.woTotal++;
      incrementDropReason(droppedRows.woReasons, 'Di luar rentang tanggal');
      continue;
    }

    const isWithinUlp = !targetUlpFilter || r.ulp === targetUlpFilter;

    if (r.nameKeyForProper && r.nameKeyForProper !== 'NAMAPETUGAS' && r.nameKeyForProper !== 'NAME') {
      const prev = officerWoRawStats.get(r.nameKeyForProper);
      if (prev) {
        prev.total++;
        if (r.isCctv) prev.cctv++;
      } else {
        officerWoRawStats.set(r.nameKeyForProper, { total: 1, cctv: r.isCctv ? 1 : 0 });
      }
    }

    allWoRows.push(r.rawRow);
    addReguRow(reguWoStats, r.cleanRegu, r.reguValue, r.nameKeyForProper, r.ulp, r.isCctv);

    if (isWithinUlp && r.isSelesai) {
      if (r.rpt >= 30) {
        woOverSlaRptList.push([
          r.rawReportId,
          r.tglLaporVal,
          r.properName,
          Math.round(r.rpt * 100) / 100,
          r.rct >= 0 ? Math.round(r.rct * 100) / 100 : '-',
          r.durasiWo,
        ]);
        officerRptOverSlaCount.set(r.properName, (officerRptOverSlaCount.get(r.properName) || 0) + 1);
      }
      if (r.rct >= 45) {
        officerRctOverSlaCount.set(r.properName, (officerRctOverSlaCount.get(r.properName) || 0) + 1);
      }
    }

    const existing = uniqueWoMap.get(r.reportId);
    if (existing) {
      let clonedRow = existing.rawRow;
      const ensureClone = () => {
        if (clonedRow === r.rawRow || clonedRow === existing.rawRow) {
          clonedRow = [...existing.rawRow];
          existing.rawRow = clonedRow;
        }
        return clonedRow;
      };
      if (r.rpt > existing.rpt) {
        existing.rpt = r.rpt;
        if (parsed.woIndices.rpt !== -1 && parsed.woIndices.rpt < existing.rawRow.length) {
          ensureClone()[parsed.woIndices.rpt] = r.rpt;
        }
      }
      if (r.rct > existing.rct) {
        existing.rct = r.rct;
        if (parsed.woIndices.rct !== -1 && parsed.woIndices.rct < existing.rawRow.length) {
          ensureClone()[parsed.woIndices.rct] = r.rct;
        }
      }
      if (r.isCctv && !existing.isCctv) {
        existing.isCctv = true;
        if (parsed.woIndices.cctv !== -1 && parsed.woIndices.cctv < existing.rawRow.length) {
          ensureClone()[parsed.woIndices.cctv] = 'CCTV';
        }
      }
      if (r.durasiWo > existing.durasiWo) {
        existing.durasiWo = r.durasiWo;
      }
      if (existing.rating === null && r.ratingVal !== null) {
        existing.rating = r.ratingVal;
        existing.ratingStr = r.ratingStr;
      }
      if (!existing.isPlnMobile && r.isPlnMobile) {
        existing.isPlnMobile = true;
        existing.source = r.sourceRaw;
      }
    } else {
      uniqueWoMap.set(r.reportId, {
        id: r.rawReportId,
        rpt: r.rpt,
        rct: r.rct,
        isCctv: r.isCctv,
        name: r.properName,
        nameKey: r.nameKeyForProper,
        ulp: r.ulp,
        posko: r.poskoName,
        dateMs: r.dateMs,
        dateRaw: r.dateRaw,
        shift: r.shift,
        source: r.sourceRaw,
        rating: r.ratingVal,
        ratingStr: r.ratingStr,
        durasiWo: r.durasiWo,
        regu: r.cleanRegu,
        isPlnMobile: r.isPlnMobile,
        isWithinUlp,
        apktStatus: r.apktStatus,
        isSelesai: r.isSelesai,
        rawRow: r.rawRow,
      });
    }
  }

  const rawWoRowsFull: any[][] = [];
  const globalWoReports = new Map<string, boolean>();
  const ulpWoReportsAll = new Map<string, Map<string, boolean>>();
  const ulpWoReportsOverSla = new Map<string, Map<string, boolean>>();
  const allPoskosSet = new Set<string>(parsed.allPoskosList);

  let highestRpt = 0;
  let highestRct = 0;
  let totalRpt = 0;
  let totalRct = 0;
  let rptCount = 0;
  let rctCount = 0;
  let totalSlaGangguan = 0;
  const shiftMap = new Map<string, number>();
  const rptOver30Ids = new Set<string>();
  const rptOver45Ids = new Set<string>();

  uniqueWoMap.forEach((wo) => {
    if (wo.posko) allPoskosSet.add(wo.posko.toUpperCase().trim());

    const isUp3 = parsed.allUlpsSet.has(wo.ulp);
    const isCctvFiltered = !targetUlpFilter || wo.ulp === targetUlpFilter;

    if (isUp3 && isCctvFiltered) {
      globalWoReports.set(wo.id, wo.isCctv);
    }

    if (isUp3) {
      let uMap = ulpWoReportsAll.get(wo.ulp);
      if (!uMap) {
        uMap = new Map();
        ulpWoReportsAll.set(wo.ulp, uMap);
      }
      uMap.set(wo.id, wo.isCctv);

      if (wo.isSelesai && wo.rpt >= 30) {
        let osMap = ulpWoReportsOverSla.get(wo.ulp);
        if (!osMap) {
          osMap = new Map();
          ulpWoReportsOverSla.set(wo.ulp, osMap);
        }
        osMap.set(wo.id, wo.isCctv);
      }
    }

    if (wo.isWithinUlp) {
      rawWoRowsFull.push(wo.rawRow);
      if (wo.dateMs > latestWoMs) latestWoMs = wo.dateMs;

      if (wo.isSelesai) {
        totalSlaGangguan++;
        if (wo.rpt >= 30) rptOver30Ids.add(wo.id);
        if (wo.rpt >= 45) rptOver45Ids.add(wo.id);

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
  });

  let totalWoCount = 0;
  let totalWoCctvCount = 0;
  globalWoReports.forEach((hasCctv) => {
    totalWoCount++;
    if (hasCctv) totalWoCctvCount++;
  });

  const ulpWoStatsMap = new Map<string, CountStat>();
  ulpWoReportsAll.forEach((reports, ulp) => {
    let t = 0;
    let c = 0;
    reports.forEach((hasCctv) => {
      t++;
      if (hasCctv) c++;
    });
    ulpWoStatsMap.set(ulp, { total: t, cctv: c });
  });

  const ulpWoOverSlaStatsMap = new Map<string, CountStat>();
  ulpWoReportsOverSla.forEach((reports, ulp) => {
    let t = 0;
    let c = 0;
    reports.forEach((hasCctv) => {
      t++;
      if (hasCctv) c++;
    });
    ulpWoOverSlaStatsMap.set(ulp, { total: t, cctv: c });
  });

  const overSla: DashboardData['overSla'] = {
    totalGangguan: totalSlaGangguan,
    highestRpt: Math.round(highestRpt * 100) / 100,
    highestRct: Math.round(highestRct * 100) / 100,
    countRptOver30: rptOver30Ids.size,
    countRptOver45: rptOver45Ids.size,
    avgRpt: rptCount > 0 ? Math.round((totalRpt / rptCount) * 100) / 100 : 0,
    avgRct: rctCount > 0 ? Math.round((totalRct / rctCount) * 100) / 100 : 0,
    woOverSlaRptList: woOverSlaRptList
      .sort((a, b) => (b[5] as number) - (a[5] as number))
      .map((row) => row.slice(0, 5))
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
      .filter((item) => {
        if (!selectedUlp || selectedUlp === 'ALL') return true;
        return standardizeUlpName(item.name) === standardizeUlpName(selectedUlp);
      })
      .sort((a, b) => b.value - a.value),
  };

  return {
    allWoRows,
    rawWoRowsFull,
    uniqueWoMap,
    officerWoRawStats,
    ulpWoStatsMap,
    ulpWoOverSlaStatsMap,
    totalWoCount,
    totalWoCctvCount,
    latestWoMs,
    allPoskosSet,
    overSla,
    totalSlaGangguan,
    rptOver30Count: rptOver30Ids.size,
    rptOver45Count: rptOver45Ids.size,
  };
}
