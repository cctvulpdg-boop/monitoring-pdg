import Papa from 'papaparse';

interface CsvWorkerRequest {
  id: number;
  csvText: string;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

self.onmessage = (event: MessageEvent<CsvWorkerRequest>) => {
  const { id, csvText } = event.data || {};
  try {
    const cleaned = stripBom(String(csvText || ''));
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
