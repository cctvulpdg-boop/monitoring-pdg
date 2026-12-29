import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { aggregateFromParsed, parseSheetsSnapshot, RawSheetsSnapshot } from './aggregateDataset.ts';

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
      ['WO-001', '02/12/2026 08:00:00', 'BUDI', 'POSKO ULP REGU 1', 'KURANJI', 'CCTV', '35,5', '20', 'SELESAI', 'PLN MOBILE', '5', 'PAGI'],
      ['WO 001', '02/12/2026 08:10:00', 'BUDI', 'REGU 1', 'KURANJI', 'TIDAK PAKAI CCTV', '50', '30', 'SELESAI', 'PLN MOBILE', '5', 'PAGI'],
      ['WO-002', '02/12/2026 09:00:00', 'ANDI', 'REGU 2', 'BELANTI', 'TIDAK PAKAI CCTV', '20', '60', 'SELESAI', 'CC123', '', 'PAGI'],
      ['WO-003', '02/12/2026 10:00:00', 'ANDI', 'REGU 2', 'BELANTI', 'CCTV', '15', '15', 'PROSES', 'PLN MOBILE', '1', 'SIANG'],
      ['WO-004', '05/12/2026 10:00:00', 'BUDI', 'REGU 1', 'KURANJI', 'CCTV', '10', '10', 'SELESAI', 'PLN MOBILE', '4', 'PAGI'],
      ['WO-005', '02/12/2026 10:00:00', 'LUAR', 'REGU 1', 'SOLOK', 'CCTV', '10', '10', 'SELESAI', 'CC123', '', 'PAGI'],
    ],
    poRows: [
      ['No Tugas', 'Tgl', 'Nama Petugas', 'Nama Regu', 'ULP', 'CCTV'],
      ['PO-001', '02/12/2026 08:00:00', 'BUDI', 'POSKO ULP REGU 1', 'KURANJI', 'CCTV'],
      ['PO 001', '02/12/2026 08:30:00', 'BUDI', 'REGU 1', 'KURANJI', 'TANPA CCTV'],
      ['PO-002', '02/12/2026 09:00:00', 'ANDI', 'REGU 2', 'BELANTI', 'NON-CCTV'],
    ],
    ratingRows: [],
    cctvDataRows: [],
    anomaliRows: [],
  };
}

test('parseSheetsSnapshot + aggregateFromParsed produces consistent counts, respects RPT>=45, and tracks dropped rows', () => {
  const parsed = parseSheetsSnapshot(buildFixture(), 'sig-v1');
  const res = aggregateFromParsed(parsed, {
    startDate: '2026-12-01',
    endDate: '2026-12-03',
    selectedUlp: '',
  });

  // WO dalam 1-3 Des: WO-001 (dedup 2 baris, max rpt=50, cctv=true), WO-002 (no cctv), WO-003 (PROSES, cctv)
  assert.equal(res.summary.totalBaca, 3);
  assert.equal(res.summary.totalValid, 2);
  assert.equal(res.summary.totalPo, 2);
  assert.equal(res.summary.totalPoCctv, 1);

  // Over SLA hanya menghitung SELESAI: WO-001 (rpt=50, rct=30) & WO-002 (rpt=20, rct=60)
  assert.equal(res.overSla.totalGangguan, 2);
  assert.equal(res.overSla.countRptOver30, 1);
  assert.equal(res.overSla.countRptOver45, 1); // WO-001 (rpt=50), bukan WO-002 (rct=60)!

  // Baris dibuang: WO-005 (ULP luar UP3) + WO-004 (di luar rentang tanggal)
  assert.equal(res.summary.droppedRows?.woTotal, 2);
  assert.equal(res.summary.droppedRows?.woReasons['ULP di luar UP3 Padang'], 1);
  assert.equal(res.summary.droppedRows?.woReasons['Di luar rentang tanggal'], 1);

  // Fingerprint stabil untuk data & filter yang sama
  const resRepeat = aggregateFromParsed(parsed, {
    startDate: '2026-12-01',
    endDate: '2026-12-03',
    selectedUlp: '',
  });
  assert.equal(res.summary.dataFingerprint, resRepeat.summary.dataFingerprint);

  // Ganti filter ULP dari cache (tanpa parse ulang)
  const filteredKuranji = aggregateFromParsed(parsed, {
    startDate: '2026-12-01',
    endDate: '2026-12-03',
    selectedUlp: 'KURANJI',
  });
  assert.equal(filteredKuranji.summary.totalBaca, 1);
  assert.equal(filteredKuranji.summary.totalPo, 1);
  assert.equal(filteredKuranji.officerPerformance.length, 1);
  assert.equal(filteredKuranji.officerPerformance[0].name, 'BUDI');
  assert.notEqual(filteredKuranji.summary.dataFingerprint, res.summary.dataFingerprint);
});

test('parseSheetsSnapshot throws clear error on wrong tab / missing required columns', () => {
  const bad = buildFixture();
  bad.woRows = [
    ['No Tugas', 'Tgl', 'Nama Petugas', 'CCTV'],
    ['PO-1', '02/12/2026', 'BUDI', 'CCTV'],
  ];
  assert.throws(() => parseSheetsSnapshot(bad, 'bad'), /Struktur tab "WO".*salah tab/);
});

test('benchmark: parse once + filter switch from cache on 5,000 WO + 5,000 PO rows', () => {
  const woRows: any[][] = [
    ['No Laporan', 'Tgl Lapor', 'Nama Petugas', 'Nama Regu', 'ULP', 'CCTV', 'RPT', 'RCT', 'APKT STATUS', 'SUMBER LAPOR', 'RATING', 'SHIFT'],
  ];
  const poRows: any[][] = [
    ['No Tugas', 'Tgl', 'Nama Petugas', 'Nama Regu', 'ULP', 'CCTV'],
  ];

  for (let i = 0; i < 5000; i++) {
    const ulp = i % 2 === 0 ? 'KURANJI' : 'BELANTI';
    const officer = i % 2 === 0 ? 'BUDI' : 'ANDI';
    const regu = i % 2 === 0 ? 'REGU 1' : 'REGU 2';
    const day = String((i % 28) + 1).padStart(2, '0');
    const cctv = i % 3 === 0 ? 'CCTV' : 'TIDAK PAKAI CCTV';
    woRows.push([`WO-${i}`, `${day}/12/2026 08:00:00`, officer, regu, ulp, cctv, String(i % 60), String(i % 90), 'SELESAI', 'PLN MOBILE', '5', 'PAGI']);
    poRows.push([`PO-${i}`, `${day}/12/2026 08:00:00`, officer, regu, ulp, cctv]);
  }

  const big = buildFixture();
  big.woRows = woRows;
  big.poRows = poRows;

  const t0 = performance.now();
  const parsed = parseSheetsSnapshot(big, 'bench');
  const tParse = performance.now() - t0;

  const t1 = performance.now();
  const firstAgg = aggregateFromParsed(parsed, { startDate: '2026-12-01', endDate: '2026-12-28', selectedUlp: '' });
  const tAggAll = performance.now() - t1;

  const t2 = performance.now();
  const filteredAgg = aggregateFromParsed(parsed, { startDate: '2026-12-01', endDate: '2026-12-15', selectedUlp: 'KURANJI' });
  const tAggFilter = performance.now() - t2;

  assert.equal(firstAgg.summary.totalBaca, 5000);
  assert.ok(filteredAgg.summary.totalBaca > 0 && filteredAgg.summary.totalBaca < 5000);

  console.log(
    `[BENCH 5k WO + 5k PO] parseOnce=${tParse.toFixed(1)}ms | aggAll=${tAggAll.toFixed(1)}ms | filterSwitchFromCache=${tAggFilter.toFixed(1)}ms`
  );
});
