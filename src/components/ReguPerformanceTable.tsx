import React, { useEffect, useState } from 'react';
import { ReguPerformance } from '../types';
import { Shield, TrendingUp, ChevronLeft, ChevronRight } from 'lucide-react';

interface ReguPerformanceTableProps {
  data: ReguPerformance[];
  onDetailClick: (type: 'WO' | 'PO', reguName: string, isCctv: boolean) => void;
}

const REGU_PAGE_SIZE = 20;

export const ReguPerformanceTable: React.FC<ReguPerformanceTableProps> = ({ data, onDetailClick }) => {
  const [currentPage, setCurrentPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(data.length / REGU_PAGE_SIZE));

  useEffect(() => {
    setCurrentPage(1);
  }, [data.length]);

  const safePage = Math.min(currentPage, totalPages);
  const startIdx = (safePage - 1) * REGU_PAGE_SIZE;
  const visibleData = data.slice(startIdx, startIdx + REGU_PAGE_SIZE);

  return (
    <div className="dashboard-card flex flex-col">
      <div className="bg-indigo-500 p-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="bg-brand-accent p-1.5 rounded text-brand-primary">
            <Shield size={14} />
          </div>
          <h3 className="text-[11px] font-black text-white tracking-widest uppercase">REKAPITULASI KINERJA PER REGU</h3>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[9px] font-bold text-brand-accent uppercase">SUMMARY</span>
          <TrendingUp size={12} className="text-brand-accent" />
        </div>
      </div>

      <div className="overflow-auto custom-scrollbar max-h-[436px]">
        <table className="w-full text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-gray-50 shadow-sm">
            <tr className="border-b border-gray-100">
              <th className="p-2 text-[10px] font-black text-gray-400 tracking-widest uppercase whitespace-nowrap">NAMA REGU</th>
              <th className="p-2 text-[10px] font-black text-gray-400 tracking-widest uppercase text-center">WO TOTAL</th>
              <th className="p-2 text-[10px] font-black text-brand-primary tracking-widest uppercase text-center">WO CCTV</th>
              <th className="p-2 text-[10px] font-black text-red-500 tracking-widest uppercase text-center">%</th>
              <th className="p-2 text-[10px] font-black text-gray-400 tracking-widest uppercase text-center">PO TOTAL</th>
              <th className="p-2 text-[10px] font-black text-brand-secondary tracking-widest uppercase text-center">PO CCTV</th>
              <th className="p-2 text-[10px] font-black text-red-500 tracking-widest uppercase text-center">%</th>
              <th className="p-2 text-[10px] font-black text-blue-600 tracking-widest uppercase text-center">TOTAL %</th>
            </tr>
          </thead>
          <tbody>
            {visibleData.length > 0 ? (
              visibleData.map((item, i) => {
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
                  <tr key={i} className="table-row h-[40px]">
                    <td className="p-2 font-black text-brand-primary uppercase text-[10px] whitespace-nowrap">{item.regu}</td>
                    <td
                      onClick={() => onDetailClick('WO', item.regu, false)}
                      className="p-2 text-center font-bold text-gray-600 text-[10px] cursor-pointer hover:bg-gray-100 hover:text-brand-primary transition-colors"
                    >
                      {item.jumlahWoTotal}
                    </td>
                    <td
                      onClick={() => onDetailClick('WO', item.regu, true)}
                      className="p-2 text-center font-bold text-brand-primary text-[10px] cursor-pointer hover:bg-brand-primary/10 transition-colors"
                    >
                      {item.totalWoPakaiCctv}
                    </td>
                    <td className="p-2 text-center font-bold text-red-600 italic text-[10px]">{item.persenWo}</td>
                    <td
                      onClick={() => onDetailClick('PO', item.regu, false)}
                      className="p-2 text-center font-bold text-gray-600 text-[10px] cursor-pointer hover:bg-gray-100 hover:text-brand-secondary transition-colors"
                    >
                      {item.jumlahPoTotal}
                    </td>
                    <td
                      onClick={() => onDetailClick('PO', item.regu, true)}
                      className="p-2 text-center font-bold text-brand-secondary text-[10px] cursor-pointer hover:bg-brand-secondary/10 transition-colors"
                    >
                      {item.totalPoPakaiCctv}
                    </td>
                    <td className="p-2 text-center font-bold text-red-600 italic text-[10px]">{item.persenPo}</td>
                    <td className="p-2 text-center font-black text-blue-600 text-[10px] bg-blue-50/30">{totalAvg}%</td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={8} className="p-6 text-center text-gray-400 font-bold uppercase text-[10px] tracking-widest">
                  TIDAK ADA DATA REGU
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {data.length > REGU_PAGE_SIZE && (
        <div className="bg-gray-50 px-4 py-2.5 flex items-center justify-between border-t border-gray-100">
          <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">
            Menampilkan {startIdx + 1}–{Math.min(startIdx + REGU_PAGE_SIZE, data.length)} dari {data.length} regu
          </span>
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
        </div>
      )}
    </div>
  );
};
