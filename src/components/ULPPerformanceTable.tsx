import React from 'react';
import { ULPPerformance } from '../types';
import { Building2, TrendingUp, Download } from 'lucide-react';
import { exportAoaToXlsx } from '../lib/xlsxExport.ts';

interface ULPPerformanceTableProps {
  data: ULPPerformance[];
  onDetailClick: (type: 'WO' | 'PO', ulpName: string, isCctv: boolean) => void;
}

export const ULPPerformanceTable: React.FC<ULPPerformanceTableProps> = ({ data, onDetailClick }) => {
  const handleExportExcel = async () => {
    if (!data || data.length === 0) return;

    const headers = [
      'UNIT LAYANAN (ULP)',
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
      sheetName: 'Rekap Kinerja ULP',
      fileName: `Rekapitulasi_Kinerja_ULP_${new Date().toISOString().slice(0, 10)}.xlsx`,
      colWidths: [
        { wch: 25 },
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
    <div className="dashboard-card flex flex-col mt-6">
      <div className="bg-indigo-500 p-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="bg-brand-accent p-1.5 rounded text-brand-primary">
            <Building2 size={14} />
          </div>
          <h3 className="text-[11px] font-black text-white tracking-widest uppercase">REKAPITULASI KINERJA PER ULP</h3>
        </div>
        <div className="flex items-center gap-3">
          <button
            id="btn-download-excel-rekap-ulp"
            onClick={handleExportExcel}
            className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-[10px] font-bold px-2.5 py-1 rounded shadow-sm transition-all cursor-pointer"
            title="Download Excel Rekapitulasi Kinerja per ULP"
          >
            <Download size={12} />
            <span>Download Excel</span>
          </button>
          <div className="flex items-center gap-1.5 bg-indigo-600/60 px-2 py-1 rounded">
            <span className="text-[9px] font-bold text-brand-accent uppercase">SUMMARY</span>
            <TrendingUp size={12} className="text-brand-accent" />
          </div>
        </div>
      </div>

      <div className="overflow-auto custom-scrollbar">
        <table className="w-full text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-gray-50 shadow-sm">
            <tr className="border-b border-gray-100">
              <th className="p-2 text-[10px] font-black text-gray-400 tracking-widest uppercase whitespace-nowrap">UNIT LAYANAN (ULP)</th>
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
            {data.map((item, i) => {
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
                  <td className="p-2 font-black text-brand-primary uppercase text-[10px] whitespace-nowrap">{item.ulp}</td>
                  <td 
                    onClick={() => onDetailClick('WO', item.ulp, false)}
                    className="p-2 text-center font-bold text-gray-600 text-[10px] cursor-pointer hover:bg-gray-100 hover:text-brand-primary transition-colors"
                  >
                    {item.jumlahWoTotal}
                  </td>
                  <td 
                    onClick={() => onDetailClick('WO', item.ulp, true)}
                    className="p-2 text-center font-bold text-brand-primary text-[10px] cursor-pointer hover:bg-brand-primary/10 transition-colors"
                  >
                    {item.totalWoPakaiCctv}
                  </td>
                  <td className="p-2 text-center font-bold text-red-600 italic text-[10px]">{item.persenWo}</td>
                  <td 
                    onClick={() => onDetailClick('PO', item.ulp, false)}
                    className="p-2 text-center font-bold text-gray-600 text-[10px] cursor-pointer hover:bg-gray-100 hover:text-brand-secondary transition-colors"
                  >
                    {item.jumlahPoTotal}
                  </td>
                  <td 
                    onClick={() => onDetailClick('PO', item.ulp, true)}
                    className="p-2 text-center font-bold text-brand-secondary text-[10px] cursor-pointer hover:bg-brand-secondary/10 transition-colors"
                  >
                    {item.totalPoPakaiCctv}
                  </td>
                  <td className="p-2 text-center font-bold text-red-600 italic text-[10px]">{item.persenPo}</td>
                  <td className="p-2 text-center font-black text-blue-600 text-[10px] bg-blue-50/30">{totalAvg}%</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
