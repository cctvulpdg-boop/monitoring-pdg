import test from 'node:test';
import assert from 'node:assert/strict';
import { DroppedRowsSummary } from '../types.ts';
import { CountStat, parseCsvTextPure, parseSheetsSnapshot, RawSheetsSnapshot } from './sheetParserService.ts';
import { aggregateWoData } from './woAggregation.ts';
import { aggregatePoData } from './poAggregation.ts';
import { aggregateRatingData } from './ratingAggregation.ts';

function buildFixture(): RawSheetsSnapshot {
  return {
    ulpRows: [
      ['id', 'name'],
      ['101', 'KURANJI'],
      ['102', 'BELANTI'],
    ],
    poskoRows: [
      ['posko', 'poskoid', 'ulp_id'],
      ['POSKO KURANJI', '101', '101'],
      ['POSKO BELANTI', '102', '102'],
    ],
    petugasRows: [
      ['name', 'ulpId', 'ulp'],
      ['BUDI', '101', 'KURANJI'],
      ['ANDI', '102', 'BELANTI'],
    ],
    reguRows: [
      ['nama regu', 'ulp id'],
      ['REGU 1', '101'],
      ['REGU 2', '102'],
    ],
    woRows: [
      ['No Laporan', 'Tgl Lapor', 'Nama Petugas', 'Nama Regu', 'ULP', 'CCTV', 'RPT', 'RCT', 'APKT STATUS', 'SUMBER LAPOR', 'RATING', 'SHIFT'],
      ['WO-10', '02/12/2026 08:00:00', 'BUDI', 'REGU 1', 'KURANJI', 'TIDAK PAKAI CCTV', '32', '20', 'SELESAI', 'PLN MOBILE', '5', 'PAGI'],
      ['WO 10', '02/12/2026 08:05:00', 'BUDI', 'REGU 1', 'KURANJI', 'CCTV', '48', '35', 'SELESAI', 'PLN MOBILE', '5', 'PAGI'],
      ['WO-11', '02/12/2026 09:00:00', 'ANDI', 'REGU 2', 'BELANTI', 'TIDAK PAKAI CCTV', '20', '60', 'SELESAI', 'PLN MOBILE', '3', 'SIANG'],
      ['WO-12', '02/12/2026 10:00:00', 'ANDI', 'REGU 2', 'BELANTI', 'CCTV', '15', '15', 'SELESAI', 'PLN MOBILE', '1', 'SIANG'],
      ['WO-13', '02/12/2026 11:00:00', 'BUDI', 'REGU 1', 'KURANJI', 'CCTV', '10', '10', 'SELESAI', 'PLN MOBILE', '', 'PAGI'],
      ['WO-14', '02/12/2026 12:00:00', 'BUDI', 'REGU 1', 'KURANJI', 'CCTV', '50', '50', 'PROSES', 'CC123', '', 'MALAM'],
    ],
    poRows: [
      ['No Tugas', 'Tgl', 'Nama Petugas', 'Nama Regu', 'ULP', 'CCTV'],
      ['PO-10', '02/12/2026 08:00:00', 'BUDI', 'REGU 1', 'KURANJI', 'TANPA CCTV'],
      ['PO 10', '02/12/2026 08:15:00', 'BUDI', 'REGU 1', 'KURANJI', 'CCTV'],
      ['PO-11', '02/12/2026 09:00:00', 'ANDI', 'REGU 2', 'BELANTI', 'NON CCTV'],
    ],
    ratingRows: [],
    cctvDataRows: [],
    anomaliRows: [],
  };
}

test('woAggregation dedups reports, merges CCTV/RPT/RCT, and excludes non-SELESAI from Over SLA', () => {
  const parsed = parseSheetsSnapshot(buildFixture(), 'mod-wo');
  const dropped: DroppedRowsSummary = { woTotal: 0, poTotal: 0, woReasons: {}, poReasons: {} };
  const reguStats = new Map<string, CountStat>();
  const addRegu = (stats: Map<string, CountStat>, regu: string, _raw: string, _key: string, _ulp: string, hasCctv: boolean) => {
    const prev = stats.get(regu);
    if (prev) {
      prev.total++;
      if (hasCctv) prev.cctv++;
    } else {
      stats.set(regu, { total: 1, cctv: hasCctv ? 1 : 0 });
    }
  };

  const wo = aggregateWoData(parsed, () => true, null, '', dropped, addRegu, reguStats);
  assert.equal(wo.totalWoCount, 5); // WO-10 deduped from 2 rows
  assert.equal(wo.totalWoCctvCount, 4); // WO-10 merged CCTV=true, WO-12, WO-13, WO-14
  assert.equal(wo.totalSlaGangguan, 4); // WO-14 is PROSES
  assert.equal(wo.rptOver30Count, 1); // WO-10 (rpt=48)
  assert.equal(wo.rptOver45Count, 1); // WO-10 (rpt=48), not WO-11 (rct=60)
  assert.equal(wo.overSla.highestRpt, 48);
  assert.equal(wo.overSla.highestRct, 60);
});

test('poAggregation dedups tasks and propagates CCTV status across duplicates', () => {
  const parsed = parseSheetsSnapshot(buildFixture(), 'mod-po');
  const dropped: DroppedRowsSummary = { woTotal: 0, poTotal: 0, woReasons: {}, poReasons: {} };
  const reguStats = new Map<string, CountStat>();
  const addRegu = (stats: Map<string, CountStat>, regu: string, _raw: string, _key: string, _ulp: string, hasCctv: boolean) => {
    const prev = stats.get(regu);
    if (prev) {
      prev.total++;
      if (hasCctv) prev.cctv++;
    } else {
      stats.set(regu, { total: 1, cctv: hasCctv ? 1 : 0 });
    }
  };

  const po = aggregatePoData(parsed, () => true, null, dropped, addRegu, reguStats);
  assert.equal(po.totalPoCount, 2); // PO-10 deduped + PO-11
  assert.equal(po.totalPoCctvCount, 1); // PO-10 merged CCTV=true
  assert.equal(po.ulpPoStatsMap.get('KURANJI')?.total, 1);
  assert.equal(po.ulpPoStatsMap.get('KURANJI')?.cctv, 1);
  assert.equal(po.ulpPoStatsMap.get('BELANTI')?.cctv, 0);
});

test('ratingAggregation calculates officer/KP/ULP rating buckets and weighted average accurately', () => {
  const parsed = parseSheetsSnapshot(buildFixture(), 'mod-rating');
  const dropped: DroppedRowsSummary = { woTotal: 0, poTotal: 0, woReasons: {}, poReasons: {} };
  const wo = aggregateWoData(parsed, () => true, null, '', dropped, () => {}, new Map());
  const rating = aggregateRatingData(parsed, wo.uniqueWoMap, null);

  assert.equal(rating.totalWoPlnMobile, 4); // WO-10, WO-11, WO-12, WO-13
  assert.equal(rating.rating5, 1); // WO-10
  assert.equal(rating.rating34, 1); // WO-11
  assert.equal(rating.rating12, 1); // WO-12
  assert.equal(rating.noRating, 1); // WO-13
  assert.equal(rating.summary.totalFeedback, 3);
  // Weighted avg: (5 + 3.5 + 1.5) / 3 = 10 / 3 = 3.333...
  assert.ok(Math.abs(rating.summary.avgRating - 10 / 3) < 0.001);
});

test('parseCsvTextPure strips BOM and skips empty lines', async () => {
  const rows = await parseCsvTextPure('\uFEFFA,B,C\n\n1,2,3\n');
  assert.deepEqual(rows, [
    ['A', 'B', 'C'],
    ['1', '2', '3'],
  ]);
});
