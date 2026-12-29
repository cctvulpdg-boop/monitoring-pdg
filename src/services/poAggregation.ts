import { DroppedRowsSummary } from '../types.ts';
import { incrementDropReason } from '../lib/dataRules.ts';
import { CountStat, ParsedDataset } from './sheetParserService.ts';

export interface PoAggregationResult {
  allPoRows: any[][];
  filteredPoRows: any[][];
  officerPoRawStats: Map<string, CountStat>;
  ulpPoStatsMap: Map<string, CountStat>;
  totalPoCount: number;
  totalPoCctvCount: number;
  latestPoMs: number;
}

export function aggregatePoData(
  parsed: ParsedDataset,
  isWithinRange: (ms: number | null) => boolean,
  targetUlpFilter: string | null,
  droppedRows: DroppedRowsSummary,
  addReguRow: (
    stats: Map<string, CountStat>,
    regu: string,
    rawRegu: string,
    officerKey: string,
    ulp: string,
    hasCctv: boolean
  ) => void,
  reguPoStats: Map<string, CountStat>
): PoAggregationResult {
  const allPoRows: any[][] = [];
  const filteredPoRows: any[][] = [];
  const globalPoTasks = new Map<string, boolean>();
  const ulpPoTasks = new Map<string, Map<string, boolean>>();
  const officerPoRawStats = new Map<string, CountStat>();
  let latestPoMs = -1;

  for (let i = 0; i < parsed.poParsedRows.length; i++) {
    const r = parsed.poParsedRows[i];
    if (!isWithinRange(r.dateMs)) {
      droppedRows.poTotal++;
      incrementDropReason(droppedRows.poReasons, 'Di luar rentang tanggal');
      continue;
    }

    const isFilteredForCctvTab = !targetUlpFilter || r.ulp === targetUlpFilter;
    allPoRows.push(r.rawRow);
    addReguRow(reguPoStats, r.cleanRegu, r.reguValue, r.nameKeyForProper, r.ulp, r.isCctv);

    if (isFilteredForCctvTab) {
      filteredPoRows.push(r.rawRow);
      globalPoTasks.set(r.taskId, (globalPoTasks.get(r.taskId) || false) || r.isCctv);
      if (r.dateMs > latestPoMs) latestPoMs = r.dateMs;
    }

    let uTasks = ulpPoTasks.get(r.ulp);
    if (!uTasks) {
      uTasks = new Map();
      ulpPoTasks.set(r.ulp, uTasks);
    }
    uTasks.set(r.taskId, (uTasks.get(r.taskId) || false) || r.isCctv);

    const prev = officerPoRawStats.get(r.nameKeyForProper);
    if (prev) {
      prev.total++;
      if (r.isCctv) prev.cctv++;
    } else {
      officerPoRawStats.set(r.nameKeyForProper, { total: 1, cctv: r.isCctv ? 1 : 0 });
    }
  }

  let totalPoCount = 0;
  let totalPoCctvCount = 0;
  globalPoTasks.forEach((hasCctv) => {
    totalPoCount++;
    if (hasCctv) totalPoCctvCount++;
  });

  const ulpPoStatsMap = new Map<string, CountStat>();
  ulpPoTasks.forEach((tasks, ulp) => {
    let t = 0;
    let c = 0;
    tasks.forEach((hasCctv) => {
      t++;
      if (hasCctv) c++;
    });
    ulpPoStatsMap.set(ulp, { total: t, cctv: c });
  });

  return {
    allPoRows,
    filteredPoRows,
    officerPoRawStats,
    ulpPoStatsMap,
    totalPoCount,
    totalPoCctvCount,
    latestPoMs,
  };
}
