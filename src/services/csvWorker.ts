import Papa from 'papaparse';
import {
  aggregateFromParsed,
  AggregationParams,
  ParsedDataset,
  parseSheetsSnapshot,
  RawSheetsSnapshot,
} from '../lib/aggregateDataset.ts';
import { stripBom } from '../lib/dataRules.ts';

type CsvWorkerRequest =
  | { id: number; type?: 'parseCsv'; csvText: string }
  | { id: number; type: 'setSheets'; signature: string; rawSheets: RawSheetsSnapshot }
  | { id: number; type: 'aggregate'; signature: string; rawSheets?: RawSheetsSnapshot; params: AggregationParams };

let cachedParsed: ParsedDataset | null = null;

self.onmessage = (event: MessageEvent<CsvWorkerRequest>) => {
  const payload = event.data;
  if (!payload || typeof payload.id !== 'number') return;

  const { id } = payload;

  try {
    if (payload.type === 'setSheets') {
      if (!cachedParsed || cachedParsed.signature !== payload.signature) {
        cachedParsed = parseSheetsSnapshot(payload.rawSheets, payload.signature);
      }
      self.postMessage({ id, ok: true, signature: payload.signature });
      return;
    }

    if (payload.type === 'aggregate') {
      if (!cachedParsed || cachedParsed.signature !== payload.signature) {
        if (!payload.rawSheets) {
          self.postMessage({ id, error: 'CACHE_MISS' });
          return;
        }
        cachedParsed = parseSheetsSnapshot(payload.rawSheets, payload.signature);
      }
      const data = aggregateFromParsed(cachedParsed, payload.params || {});
      self.postMessage({ id, data });
      return;
    }

    // Default: parseCsv
    const cleaned = stripBom(String((payload as { csvText?: string }).csvText || ''));
    if (!cleaned.trim()) {
      self.postMessage({ id, rows: [], errors: [] });
      return;
    }

    Papa.parse(cleaned, {
      header: false,
      skipEmptyLines: 'greedy',
      complete: (results) => {
        const fatalErrors = (results.errors || []).filter(
          (e) => e.type === 'Quotes' || e.type === 'Delimiter'
        );
        self.postMessage({
          id,
          rows: Array.isArray(results.data) ? (results.data as any[][]) : [],
          errors: fatalErrors.map((e) => e.message),
        });
      },
      error: (err: Error) => {
        self.postMessage({ id, error: err?.message || 'CSV parse error' });
      },
    });
  } catch (err: any) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};
