import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findHeaderAndCols,
  formatDateCell,
  formatDateTime,
  isCctv,
  isReguAllowed,
  normalizeReguKey,
  normalizeUniqueId,
  parseNumericValue,
  parseSheetDate,
  resolveRowUlp,
} from './dataRules.ts';

test('parseSheetDate parses numeric dates as DD/MM/YYYY (not MM/DD/YYYY)', () => {
  const dec2 = parseSheetDate('02/12/2026');
  assert.ok(dec2, '02/12/2026 harus valid');
  assert.equal(dec2.getFullYear(), 2026);
  assert.equal(dec2.getMonth(), 11); // Desember = index 11
  assert.equal(dec2.getDate(), 2);

  // Verifikasi selisih vs bug lama (months["02"] = 1 -> 12 Februari)
  assert.notEqual(dec2.getMonth(), 1);
  assert.notEqual(dec2.getDate(), 12);

  const dec2Time = parseSheetDate('02/12/2026 14:30:15');
  assert.ok(dec2Time);
  assert.equal(formatDateTime(dec2Time), '02/12/2026 14:30:15');

  const mar15 = parseSheetDate('15/03/2026');
  assert.ok(mar15);
  assert.equal(mar15.getFullYear(), 2026);
  assert.equal(mar15.getMonth(), 2);
  assert.equal(mar15.getDate(), 15);
});

test('parseSheetDate handles ISO, month names, day prefixes, AM/PM, GViz, Excel serial, and safe swap', () => {
  const iso = parseSheetDate('2026-12-02');
  assert.ok(iso);
  assert.equal(formatDateTime(iso), '02/12/2026 00:00:00');

  const isoT = parseSheetDate('2026-12-02T09:15:30');
  assert.ok(isoT);
  assert.equal(formatDateTime(isoT), '02/12/2026 09:15:30');

  const idMonth = parseSheetDate('Senin, 02 Des 2026 08.05.09');
  assert.ok(idMonth);
  assert.equal(formatDateTime(idMonth), '02/12/2026 08:05:09');

  const monthFirst = parseSheetDate('Des 02 2026');
  assert.ok(monthFirst);
  assert.equal(formatDateTime(monthFirst), '02/12/2026 00:00:00');

  const pm = parseSheetDate('02/12/2026 02:30 PM');
  assert.ok(pm);
  assert.equal(pm.getHours(), 14);
  assert.equal(pm.getMinutes(), 30);

  const am = parseSheetDate('02/12/2026 12:15 AM');
  assert.ok(am);
  assert.equal(am.getHours(), 0);
  assert.equal(am.getMinutes(), 15);

  const gviz = parseSheetDate('Date(2026,11,2,10,20,30)');
  assert.ok(gviz);
  assert.equal(formatDateTime(gviz), '02/12/2026 10:20:30');

  const serialDec2 = Math.round(Date.UTC(2026, 11, 2) / 86400000 + 25569);
  const fromSerial = parseSheetDate(String(serialDec2));
  assert.ok(fromSerial);
  assert.equal(fromSerial.getFullYear(), 2026);
  assert.equal(fromSerial.getMonth(), 11);
  assert.equal(fromSerial.getDate(), 2);

  // Swap aman bila bagian kedua > 12 dan bagian pertama <= 12
  const swapped = parseSheetDate('12/25/2026');
  assert.ok(swapped);
  assert.equal(swapped.getMonth(), 11);
  assert.equal(swapped.getDate(), 25);

  // Format sel jam murni (pecahan Excel < 1)
  assert.equal(formatDateCell('0.5'), '12:00:00');
  assert.equal(formatDateCell('02/12/2026'), '02/12/2026 00:00:00');
});

test('parseSheetDate rejects invalid dates and out-of-range years', () => {
  assert.equal(parseSheetDate(''), null);
  assert.equal(parseSheetDate('-'), null);
  assert.equal(parseSheetDate('32/01/2026'), null);
  assert.equal(parseSheetDate('29/02/2025'), null);
  assert.equal(parseSheetDate('01/01/1990'), null);
  assert.equal(parseSheetDate('bukan tanggal'), null);
});

test('isCctv accurately accepts positive CCTV values and rejects negations', () => {
  assert.equal(isCctv('CCTV'), true);
  assert.equal(isCctv('YA CCTV'), true);
  assert.equal(isCctv('cctv-01'), true);
  assert.equal(isCctv('PAKAI CCTV'), true);
  assert.equal(isCctv('Ada CCTV aktif'), true);

  const negatives = [
    '',
    null,
    undefined,
    '-',
    '0',
    'FALSE',
    'TIDAK',
    'NO',
    'NON',
    'N/A',
    'NULL',
    'TANPA CCTV',
    'TIDAK PAKAI CCTV',
    'TIDAK ADA CCTV',
    'TIDAK MENGGUNAKAN CCTV',
    'NON-CCTV',
    'BELUM CCTV',
    'CCTV OFF',
    'CCTV MATI',
    'CCTV RUSAK',
    'CCTV KOSONG',
    'NO CCTV',
  ];
  for (const val of negatives) {
    assert.equal(isCctv(val), false, `Seharusnya false untuk: ${JSON.stringify(val)}`);
  }
});

test('parseNumericValue handles Indonesian and US decimal formats', () => {
  assert.equal(parseNumericValue('30,5'), 30.5);
  assert.equal(parseNumericValue('1.234,5'), 1234.5);
  assert.equal(parseNumericValue('1,234.5'), 1234.5);
  assert.equal(parseNumericValue('45 mnt'), 45);
  assert.equal(parseNumericValue(0), 0);
  assert.equal(parseNumericValue(''), null);
  assert.equal(parseNumericValue('-'), null);
  assert.equal(parseNumericValue('null'), null);
});

test('findHeaderAndCols maps strictly by header name and detects wrong tabs or missing required columns', () => {
  const validRows = [
    ['Judul Laporan'],
    ['\uFEFFNo Laporan', 'Tgl Lapor', 'Nama Regu', 'Nama Petugas', 'Posko ID', 'ULP', 'CCTV'],
    ['WO-1', '02/12/2026', 'REGU A', 'BUDI', '101', 'KURANJI', 'CCTV'],
  ];
  const res = findHeaderAndCols(
    validRows,
    ['no laporan', 'tgl lapor', 'nama petugas', 'ulp', 'cctv'],
    ['no laporan', 'tgl lapor', 'nama petugas', 'ulp', 'cctv']
  );
  assert.equal(res.headerRowIdx, 1);
  assert.deepEqual(res.colIndices, [0, 1, 3, 5, 6]); // Nama Petugas != Nama Regu, ULP != Posko ID
  assert.deepEqual(res.missingRequired, []);

  // Kolom wajib hilang
  const missingRes = findHeaderAndCols(
    [['No Laporan', 'Tgl Lapor', 'Nama Petugas']],
    ['no laporan', 'tgl lapor', 'nama petugas', 'cctv'],
    ['no laporan', 'cctv']
  );
  assert.deepEqual(missingRes.missingRequired, ['cctv']);

  // Tab salah / tidak ada header cocok
  const wrongTabRes = findHeaderAndCols(
    [['Menu Utama', 'Ringkasan', 'Catatan']],
    ['no laporan', 'tgl lapor', 'nama petugas', 'cctv'],
    ['no laporan', 'cctv']
  );
  assert.equal(wrongTabRes.headerRowIdx, -1);
  assert.deepEqual(wrongTabRes.missingRequired, ['no laporan', 'cctv']);

  // Header asli tab PO di Google Sheet: "N0 Tugas" (angka nol) dan "Personil Yantek"
  const livePoRows = [
    ['', 'UID/UIW', 'UP3', 'Posko', 'N0 Tugas', 'Jenis Penugasan', 'Keterangan', 'Petugas Catat', 'Nama Regu', 'No Referensi', 'Personil Yantek', 'Shif', 'Check In Petugas', 'CCTV', 'TGL'],
    ['1', 'WILAYAH SUMATERA BARAT', 'UP3 PADANG', 'POSKO ULP INDARUNG', 'P01326080100003', 'Pekerjaan Piket Kehandalan', 'yandal patrol', 'regi1', 'BUNGUS', '', '13103_TAUFANEKAMAULANA', 'SHIFT 3', '31/07/2026 23:56:38', 'CCTV', '01 August 2026'],
  ];
  const poRes = findHeaderAndCols(
    livePoRows,
    ['nama petugas', 'cctv', 'tgl', 'no tugas', 'nama regu', 'ulp', 'posko'],
    ['nama petugas', 'cctv', 'no tugas']
  );
  assert.equal(poRes.headerRowIdx, 0);
  assert.deepEqual(poRes.missingRequired, []);
  assert.equal(poRes.colIndices[0], 10); // Personil Yantek (bukan Petugas Catat=7 / Check In Petugas=12)
  assert.equal(poRes.colIndices[1], 13); // CCTV
  assert.equal(poRes.colIndices[2], 14); // TGL
  assert.equal(poRes.colIndices[3], 4);  // N0 Tugas
  assert.equal(poRes.colIndices[4], 8);  // Nama Regu
  assert.equal(poRes.colIndices[5], 3);  // Posko sebagai ULP
});

test('normalizeUniqueId, normalizeReguKey, isReguAllowed, and resolveRowUlp unify rules', () => {
  assert.equal(normalizeUniqueId('LPR-001 '), 'LPR001');
  assert.equal(normalizeUniqueId('lpr 001'), 'LPR001');
  assert.equal(normalizeUniqueId('\uFEFFLPR001'), 'LPR001');

  assert.equal(normalizeReguKey('POSKO ULP KURANJI'), 'KURANJI');
  assert.equal(normalizeReguKey('ULP KURANJI'), 'KURANJI');
  assert.equal(normalizeReguKey('KURANJI'), 'KURANJI');

  const validRegus = new Set(['KURANJI1', 'BELANTI2']);
  assert.equal(isReguAllowed('POSKO ULP KURANJI 1', validRegus), true);
  assert.equal(isReguAllowed('ULP BELANTI 2', validRegus), true);
  assert.equal(isReguAllowed('REGU ASING', validRegus), false);

  const ctx = {
    ulpMap: new Map([['101', 'KURANJI'], ['102', 'BELANTI']]),
    poskoToUlpIdMap: new Map([['POSKOKURANJI', '101']]),
    officerToUlp: new Map([['BUDI', 'PARIAMAN']]),
    ulpList: ['KURANJI', 'BELANTI', 'PARIAMAN'],
    allUlps: ['KURANJI', 'BELANTI', 'PARIAMAN'],
  };

  // Prioritas 1: master petugas
  assert.equal(
    resolveRowUlp({ nameKey: 'BUDI', poskoValue: 'Posko Kuranji', directUlpRaw: 'BELANTI' }, ctx).canonicalUlp,
    'PARIAMAN'
  );
  // Prioritas 2: posko -> ulpId -> nama ULP
  assert.equal(
    resolveRowUlp({ nameKey: 'ANDI', poskoValue: 'Posko Kuranji', directUlpRaw: 'BELANTI' }, ctx).canonicalUlp,
    'KURANJI'
  );
  // Prioritas 3: ulpId langsung
  assert.equal(
    resolveRowUlp({ nameKey: 'ANDI', poskoValue: '', poskoIdRaw: '102', directUlpRaw: '' }, ctx).canonicalUlp,
    'BELANTI'
  );
  // Prioritas 4: kolom ULP langsung
  const unknown = resolveRowUlp({ nameKey: 'ANDI', poskoValue: '', directUlpRaw: 'SOLOK' }, ctx);
  assert.equal(unknown.canonicalUlp, 'SOLOK');
  assert.equal(unknown.isUp3, false);
});

test('aggregation consistency between card, ULP table, and modal deduplication (vs legacy bugs)', () => {
  const ctx = {
    ulpMap: new Map([['101', 'KURANJI']]),
    poskoToUlpIdMap: new Map([['POSKOKURANJI', '101']]),
    officerToUlp: new Map<string, string>(),
    ulpList: ['KURANJI', 'BELANTI'],
    allUlps: ['KURANJI', 'BELANTI'],
  };

  const rows = [
    { id: 'WO-001', ulp: 'KURANJI', posko: 'POSKO KURANJI', regu: 'POSKO ULP REGU 1', cctv: 'CCTV', tgl: '02/12/2026' },
    // Duplikat ID dengan format berbeda & negasi CCTV
    { id: 'WO 001', ulp: 'KURANJI', posko: 'POSKO KURANJI', regu: 'REGU 1', cctv: 'TIDAK PAKAI CCTV', tgl: '02/12/2026' },
    { id: 'WO-002', ulp: 'BELANTI', posko: '', regu: 'REGU 2', cctv: 'TIDAK PAKAI CCTV', tgl: '02/12/2026' },
    // Baris di luar UP3 Padang -> harus dikecualikan dari kartu/tabel/modal UP3
    { id: 'WO-003', ulp: 'SOLOK', posko: '', regu: 'REGU 3', cctv: 'CCTV', tgl: '02/12/2026' },
  ];

  // Logika baru (seragam)
  const cardMap = new Map<string, boolean>();
  const ulpMap = new Map<string, Map<string, boolean>>();
  const modalUp3Rows = new Map<string, typeof rows[number]>();

  for (const r of rows) {
    const resolved = resolveRowUlp({ nameKey: '', poskoValue: r.posko, directUlpRaw: r.ulp }, ctx);
    if (!resolved.isUp3) continue;
    const uid = normalizeUniqueId(r.id);
    const hasCctv = isCctv(r.cctv);

    cardMap.set(uid, hasCctv || (cardMap.get(uid) ?? false));
    if (!ulpMap.has(resolved.canonicalUlp)) ulpMap.set(resolved.canonicalUlp, new Map());
    const uEntry = ulpMap.get(resolved.canonicalUlp)!;
    uEntry.set(uid, hasCctv || (uEntry.get(uid) ?? false));
    if (!modalUp3Rows.has(uid)) modalUp3Rows.set(uid, r);
  }

  const cardTotal = cardMap.size;
  const cardCctv = Array.from(cardMap.values()).filter(Boolean).length;
  const ulpTotal = Array.from(ulpMap.values()).reduce((sum, m) => sum + m.size, 0);
  const ulpCctv = Array.from(ulpMap.values()).reduce(
    (sum, m) => sum + Array.from(m.values()).filter(Boolean).length,
    0
  );
  const modalTotal = modalUp3Rows.size;

  // Konsisten: kartu === tabel ULP === modal
  assert.equal(cardTotal, 2);
  assert.equal(ulpTotal, cardTotal);
  assert.equal(modalTotal, cardTotal);
  assert.equal(cardCctv, 1);
  assert.equal(ulpCctv, cardCctv);

  // Perbandingan dengan bug lama (raw ID tanpa normalisasi + includes("CCTV") + tanpa filter UP3)
  const legacyUniqueIds = new Set(rows.map((r) => r.id.trim().toUpperCase()));
  const legacyCctvCount = rows.filter((r) => r.cctv.toUpperCase().includes('CCTV')).length;
  assert.equal(legacyUniqueIds.size, 4); // Gagal deduplikasi WO-001 vs WO 001 & memasukkan SOLOK
  assert.equal(legacyCctvCount, 4); // Salah menghitung "TIDAK PAKAI CCTV" sebagai CCTV
});
