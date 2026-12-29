export interface ExportColumnWidth {
  wch: number;
}

/**
 * Dynamic-import wrapper for SheetJS (`xlsx`) so the library is excluded
 * from the initial JS bundle and loaded only when a user clicks Export Excel.
 */
export async function exportAoaToXlsx(params: {
  headers: string[];
  rows: any[][];
  sheetName: string;
  fileName: string;
  colWidths?: ExportColumnWidth[];
}): Promise<void> {
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet([params.headers, ...params.rows]);
  if (params.colWidths && params.colWidths.length > 0) {
    ws['!cols'] = params.colWidths;
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, params.sheetName);
  XLSX.writeFile(wb, params.fileName);
}
