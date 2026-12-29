import React, { useEffect, useState } from 'react';
import { OfficerPerformance } from '../types';
import { Users, ChevronLeft, ChevronRight, TrendingUp, Download } from 'lucide-react';
import { exportAoaToXlsx } from '../lib/xlsxExport.ts';

interface PerformanceTableProps {
  data: OfficerPerformance[];
  onDetailClick: (type: 'WO' | 'PO', name: string, isCctv: boolean) => void;
}

const PAGE_SIZE = 25;

export const PerformanceTable: React.FC<PerformanceTableProps> = ({ data, onDetailClick }) => {
  const [currentPage, setCurrentPage] = useState(1);
  const [showAll, setShowAll] = useState(false);

  const totalPages = Math.max(1, Math.ceil(data.length / PAGE_SIZE));

  useEffect(() => {
    setCurrentPage(1);
  }, [data.length]);

  const safePage = Math.min(currentPage, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const visibleData = showAll ? data : data.slice(startIdx, startIdx + PAGE_SIZE);
  const displayStart = data.length === 0 ? 0 : (showAll ? 1 : startIdx + 1);
  const displayEnd = showAll ? data.length : Math.min(startIdx + PAGE_SIZE, data.length);

  const handleExportExcel = async () => {
    if (!data || data.length === 0) return;

    const headers = [
      'NAMA PETUGAS',
      'REGU',
      'ULP',
      'WO TOTAL',
      'WO CCTV',
      '% WO',
      'PO TOTAL',
      'PO CCTV',
      '% PO',
      'TOTAL %'
    ];

    const rows = data.map((item) => {
      const woVal = parseFloat(item.persenWo) || 0;
      const poVal = parseFloat(item.persenPo) || 0;
      const hasWo = item.jumlahWoTotal > 0;
      const hasPo = item.jumlahPoTotal > 0;

      let totalAvg = '0.00';
      if (hasWo && hasPo) {
        totalAvg = ((woVal + poVal) / 2).toFixed(2);
      } else if (hasWo) {
        totalAvg = woVal.toFixed(2);
      } else if (hasPo) {
        totalAvg = poVal.toFixed(2);
      }

      return [
        item.name,
        item.regu || '-',
        item.ulp,
        item.jumlahWoTotal,
        item.totalWoPakaiCctv,
        item.persenWo,
        item.jumlahPoTotal,
        item.totalPoPakaiCctv,
        item.persenPo,
        `${totalAvg}%`
      ];
    });

    await exportAoaToXlsx({
      headers,
      rows,
      sheetName: 'Kinerja Petugas',
      fileName: `Kinerja_Petugas_${new Date().toISOString().slice(0, 10)}.xlsx`,
      colWidths: [
        { wch: 30 },
        { wch: 20 },
        { wch: 16 },
        { wch: 12 },
        { wch: 12 },
        { wch: 10 },
        { wch: 12 },
        { wch: 12 },
        { wch: 10 },
        { wch: 12 }
      ]
    });
  };

  return (
    <div className="dashboard-card flex flex-col">
      <div className="bg-indigo-500 p-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="bg-brand-secondary p-1.5 rounded text-white">
            <Users size={14} />
          </div>
          <h3 className="text-[11px] font-black text-white tracking-widest uppercase">KINERJA PETUGAS</h3>
        </div>
        <div className="flex items-center gap-3">
          <button
            id="btn-download-excel-kinerja-petugas"
            onClick={handleExportExcel}
            className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-[10px] font-bold px-2.5 py-1 rounded shadow-sm transition-all cursor-pointer"
            title="Download Excel Kinerja Petugas"
          >
            <Download size={12} />
            <span>Download Excel</span>
          </button>
          <div className="flex items-center gap-1.5 bg-indigo-600/60 px-2 py-1 rounded">
            <span className="text-[9px] font-bold text-brand-accent uppercase">PERINGKAT</span>
            <TrendingUp size={12} className="text-brand-accent" />
          </div>
        </div>
      </div>

      <div className="overflow-y-auto overflow-x-auto custom-scrollbar" style={{ height: '436px' }}>
        <table className="w-full text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-gray-50 shadow-sm">
            <tr className="border-b border-gray-100 h-[36px]">
              <th className="px-2 text-[10px] font-black text-black-600 tracking-widest uppercase whitespace-nowrap">NAMA PETUGAS</th>
              <th className="px-2 text-[10px] font-black text-black-600 tracking-widest uppercase text-center whitespace-nowrap">REGU</th>
              <th className="px-2 text-[10px] font-black text-black-600 tracking-widest uppercase text-center">ULP</th>
              <th className="px-2 text-[10px] font-black text-black-600 tracking-widest uppercase text-center">WO TOTAL</th>
              <th className="px-2 text-[10px] font-black text-brand-primary tracking-widest uppercase text-center">WO CCTV</th>
              <th className="px-2 text-[10px] font-black text-red-600 tracking-widest uppercase text-center">%</th>
              <th className="px-2 text-[10px] font-black text-black-600 tracking-widest uppercase text-center">PO TOTAL</th>
              <th className="px-2 text-[10px] font-black text-brand-secondary tracking-widest uppercase text-center">PO CCTV</th>
              <th className="px-2 text-[10px] font-black text-red-600 tracking-widest uppercase text-center">%</th>
              <th className="px-2 text-[10px] font-black text-blue-600 tracking-widest uppercase text-center">TOTAL %</th>
            </tr>
          </thead>
          <tbody>
            {visibleData.map((item, i) => {
              const woVal = parseFloat(item.persenWo) || 0;
              const poVal = parseFloat(item.persenPo) || 0;
              const hasWo = item.jumlahWoTotal > 0;
              const hasPo = item.jumlahPoTotal > 0;
              
              let totalAvg = "0.00";
              if (hasWo && hasPo) {
                totalAvg = ((woVal + poVal) / 2).toFixed(2);
              } else if (hasWo) {
                totalAvg = woVal.toFixed(2);
              } else if (hasPo) {
                totalAvg = poVal.toFixed(2);
              }
              
              return (
                <tr key={i} className="table-row h-[40px] border-b border-gray-50/50 last:border-0">
                  <td className="px-2 font-black text-brand-primary uppercase text-[10px] whitespace-nowrap">{item.name}</td>
                  <td className="px-2 text-center font-bold text-gray-600 uppercase text-[9px] whitespace-nowrap">{item.regu || '-'}</td>
                  <td className="px-2 text-center font-bold text-gray-500 uppercase text-[9px]">{item.ulp}</td>
                  <td 
                    onClick={() => onDetailClick('WO', item.name, false)}
                    className="px-2 text-center font-bold text-gray-600 text-[10px] cursor-pointer hover:bg-gray-100 hover:text-brand-primary transition-colors"
                  >
                    {item.jumlahWoTotal}
                  </td>
                  <td 
                    onClick={() => onDetailClick('WO', item.name, true)}
                    className="px-2 text-center font-bold text-brand-primary text-[10px] cursor-pointer hover:bg-brand-primary/10 transition-colors"
                  >
                    {item.totalWoPakaiCctv}
                  </td>
                  <td className="px-2 text-center font-bold text-red-600 italic text-[10px]">{item.persenWo}</td>
                  <td 
                    onClick={() => onDetailClick('PO', item.name, false)}
                    className="px-2 text-center font-bold text-gray-600 text-[10px] cursor-pointer hover:bg-gray-100 hover:text-brand-secondary transition-colors"
                  >
                    {item.jumlahPoTotal}
                  </td>
                  <td 
                    onClick={() => onDetailClick('PO', item.name, true)}
                    className="px-2 text-center font-bold text-brand-secondary text-[10px] cursor-pointer hover:bg-brand-secondary/10 transition-colors"
                  >
                    {item.totalPoPakaiCctv}
                  </td>
                  <td className="px-2 text-center font-bold text-red-600 italic text-[10px]">{item.persenPo}</td>
                  <td className="px-2 text-center font-black text-blue-600 text-[10px] bg-blue-50/30">{totalAvg}%</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="bg-gray-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100">
        <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">
          Menampilkan {displayStart}–{displayEnd} dari {data.length} petugas
        </span>
        <div className="flex items-center gap-3">
          {!showAll && totalPages > 1 && (
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={safePage === 1}
                className="p-1 rounded border border-gray-200 bg-white text-brand-primary disabled:opacity-30 hover:bg-gray-100 transition-colors cursor-pointer disabled:cursor-default"
                aria-label="Halaman sebelumnya"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="text-[10px] font-black text-brand-primary min-w-[42px] text-center">
                {safePage}/{totalPages}
              </span>
              <button
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={safePage === totalPages}
                className="p-1 rounded border border-gray-200 bg-white text-brand-primary disabled:opacity-30 hover:bg-gray-100 transition-colors cursor-pointer disabled:cursor-default"
                aria-label="Halaman berikutnya"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
          {data.length > PAGE_SIZE && (
            <button
              onClick={() => {
                setShowAll((prev) => !prev);
                setCurrentPage(1);
              }}
              className="text-[10px] font-black text-brand-primary tracking-widest uppercase flex items-center gap-1 hover:opacity-70 transition-opacity cursor-pointer"
            >
              {showAll ? 'TAMPILKAN PER HALAMAN' : 'LIHAT SEMUA'}
              <ChevronRight size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
