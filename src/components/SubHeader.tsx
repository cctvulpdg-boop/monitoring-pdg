import React, { useState } from 'react';
import { Filter, Calendar, ChevronDown, Search, RotateCcw, RefreshCw, AlertCircle } from 'lucide-react';
import { DroppedRowsSummary } from '../types';

interface SubHeaderProps {
  lastSync: string;
  dataAktif: number;
  cctvRowsCount: number;
  cctvLastDate: string;
  woRowsCount: number;
  woLastDate: string;
  poRowsCount: number;
  poLastDate: string;
  selectedUlp: string;
  onUlpChange: (ulp: string) => void;
  ulpList: string[];
  startDate: string;
  endDate: string;
  onStartDateChange: (date: string) => void;
  onEndDateChange: (date: string) => void;
  activeTab: 'CCTV' | 'OVER_SLA' | 'RATING' | 'ANOMALI';
  onForceRefresh?: () => void;
  isRefreshing?: boolean;
  droppedRows?: DroppedRowsSummary;
  dataTimestamp?: number;
  fromCache?: boolean;
  isStale?: boolean;
}

export const SubHeader: React.FC<SubHeaderProps> = ({ 
  lastSync, 
  dataAktif, 
  cctvRowsCount,
  cctvLastDate,
  woRowsCount,
  woLastDate,
  poRowsCount,
  poLastDate,
  selectedUlp, 
  onUlpChange,
  ulpList,
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  activeTab,
  onForceRefresh,
  isRefreshing,
  droppedRows,
  dataTimestamp,
  fromCache,
  isStale
}) => {
  const [showDroppedDetail, setShowDroppedDetail] = useState(false);
  const totalDropped = (droppedRows?.woTotal || 0) + (droppedRows?.poTotal || 0);
  const woReasonEntries = Object.entries<number>(droppedRows?.woReasons || {}).sort((a, b) => b[1] - a[1]);
  const poReasonEntries = Object.entries<number>(droppedRows?.poReasons || {}).sort((a, b) => b[1] - a[1]);
  const formattedDataTime = dataTimestamp
    ? new Date(dataTimestamp).toLocaleString('id-ID', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).replace(/\./g, ':')
    : lastSync;

  return (
    <div className="bg-white border-b border-gray-200 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
      <div className="flex flex-wrap items-center gap-6">
        <div className="flex items-center gap-2">
          <div className="w-1.5 h-6 bg-brand-secondary rounded-full" />
          <h2 className="text-2xl font-black italic tracking-tighter text-brand-primary">
            {activeTab === 'CCTV' ? (
              <>MONITORING <span className="text-brand-secondary">CCTV</span></>
            ) : activeTab === 'OVER_SLA' ? (
              <>MONITORING <span className="text-brand-secondary">OVER SLA RPT DAN RCT</span></>
            ) : activeTab === 'RATING' ? (
              <>MONITORING <span className="text-brand-secondary">RATING</span></>
            ) : (
              <>MONITORING <span className="text-brand-secondary">ANOMALI</span></>
            )}
          </h2>
        </div>
        
        <div className="flex flex-wrap items-center gap-3">
          {/* CCTV DATA */}
          <div className="bg-slate-100 border border-slate-200 px-3 py-1 rounded-full flex items-center gap-1.5 shadow-sm">
            <span className="w-1.5 h-1.5 bg-emerald-500 rounded-full animate-pulse" />
            <span className="text-[9px] font-black tracking-wider uppercase text-slate-500">CCTV DATA:</span>
            <span className="text-[10px] font-black text-brand-primary leading-none">{cctvRowsCount}</span>
            <span className="text-[8px] font-bold text-gray-500 leading-none">({cctvLastDate})</span>
          </div>

          {/* WO DATA */}
          <div className="bg-blue-50 border border-blue-200 px-3 py-1 rounded-full flex items-center gap-1.5 shadow-sm">
            <span className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-pulse" />
            <span className="text-[9px] font-black tracking-wider uppercase text-blue-600">WO DATA:</span>
            <span className="text-[10px] font-black text-blue-900 leading-none">{woRowsCount}</span>
            <span className="text-[8px] font-bold text-blue-500 leading-none">({woLastDate})</span>
          </div>

          {/* PO DATA */}
          <div className="bg-amber-50 border border-amber-200 px-3 py-1 rounded-full flex items-center gap-1.5 shadow-sm">
            <span className="w-1.5 h-1.5 bg-amber-500 rounded-full animate-pulse" />
            <span className="text-[9px] font-black tracking-wider uppercase text-amber-600">PO DATA:</span>
            <span className="text-[10px] font-black text-amber-900 leading-none">{poRowsCount}</span>
            <span className="text-[8px] font-bold text-amber-600 leading-none">({poLastDate})</span>
          </div>

          {droppedRows && totalDropped > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowDroppedDetail(prev => !prev)}
                className="bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-1 rounded-full flex items-center gap-1.5 shadow-sm transition-colors"
                title="Lihat rincian baris yang dibuang saat pembacaan data"
              >
                <AlertCircle size={10} className="text-rose-500" />
                <span className="text-[9px] font-black tracking-wider uppercase text-rose-600">DIBUANG:</span>
                <span className="text-[10px] font-black text-rose-900 leading-none">{totalDropped}</span>
                <span className="text-[8px] font-bold text-rose-500 leading-none">(WO:{droppedRows.woTotal} / PO:{droppedRows.poTotal})</span>
              </button>

              {showDroppedDetail && (
                <div className="absolute top-full left-0 mt-2 w-72 bg-white border border-gray-200 rounded-xl shadow-xl z-[120] p-3 text-left">
                  <div className="flex items-center justify-between border-b border-gray-100 pb-1.5 mb-2">
                    <span className="text-[10px] font-black uppercase tracking-wider text-brand-primary">
                      Rincian Baris Dibuang
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowDroppedDetail(false)}
                      className="text-[9px] font-bold text-gray-400 hover:text-gray-700"
                    >
                      TUTUP
                    </button>
                  </div>

                  {woReasonEntries.length > 0 && (
                    <div className="mb-2">
                      <p className="text-[9px] font-black uppercase text-blue-600 mb-1">WO ({droppedRows.woTotal} baris)</p>
                      <div className="space-y-0.5">
                        {woReasonEntries.map(([reason, count]) => (
                          <div key={`wo-${reason}`} className="flex items-center justify-between gap-2 text-[10px] text-gray-700">
                            <span className="truncate">{reason}</span>
                            <span className="font-black text-gray-900 shrink-0">{count}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {poReasonEntries.length > 0 && (
                    <div>
                      <p className="text-[9px] font-black uppercase text-amber-600 mb-1">PO ({droppedRows.poTotal} baris)</p>
                      <div className="space-y-0.5">
                        {poReasonEntries.map(([reason, count]) => (
                          <div key={`po-${reason}`} className="flex items-center justify-between gap-2 text-[10px] text-gray-700">
                            <span className="truncate">{reason}</span>
                            <span className="font-black text-gray-900 shrink-0">{count}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-gray-400 pl-2">
            <RefreshCw size={11} className={isRefreshing ? "animate-spin text-brand-secondary" : "animate-spin-slow"} />
            <span className="text-[9px] font-black uppercase tracking-wider" title={`Waktu data: ${formattedDataTime}`}>
              DATA: {formattedDataTime}
            </span>
            {(isStale || fromCache) && (
              <span
                className="bg-amber-100 border border-amber-300 text-amber-800 px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-wider"
                title={isStale ? "Data sudah lebih dari 5 menit atau gagal diperbarui" : "Menampilkan cache lokal sambil memperbarui di latar belakang"}
              >
                {isStale ? "DATA LAMA" : "CACHE"}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <div className="flex items-center bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 gap-4">
          <div className="flex items-center gap-2 text-gray-400 border-r border-gray-200 pr-4">
            <Filter size={16} />
          </div>
          
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-[9px] font-black text-gray-400 uppercase">MULAI:</span>
              <input 
                type="date" 
                value={startDate}
                onChange={(e) => onStartDateChange(e.target.value)}
                className="bg-white border border-gray-200 rounded px-2 py-1 text-[10px] font-bold text-brand-primary outline-none focus:border-brand-secondary transition-colors"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[9px] font-black text-gray-400 uppercase">AKHIR:</span>
              <input 
                type="date" 
                value={endDate}
                onChange={(e) => onEndDateChange(e.target.value)}
                className="bg-white border border-gray-200 rounded px-2 py-1 text-[10px] font-bold text-brand-primary outline-none focus:border-brand-secondary transition-colors"
              />
            </div>
          </div>
          
          <div className="h-6 w-px bg-gray-200" />
          
          <div className="relative group">
            <button className="flex items-center gap-2 text-[10px] font-black text-brand-primary tracking-wider hover:opacity-70 transition-opacity uppercase">
              {selectedUlp || "SEMUA KANTOR UNIT"}
              <ChevronDown size={14} className="text-gray-400" />
            </button>
            <div className="absolute top-full left-0 mt-2 w-48 bg-white border border-gray-100 rounded-xl shadow-xl opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all z-[100] py-2">
              <button 
                onClick={() => onUlpChange("")}
                className="w-full text-left px-4 py-2 text-[10px] font-bold text-gray-600 hover:bg-gray-50 hover:text-brand-primary uppercase"
              >
                SEMUA KANTOR UNIT
              </button>
              {ulpList.map(ulp => (
                <button 
                  key={ulp}
                  onClick={() => onUlpChange(ulp)}
                  className="w-full text-left px-4 py-2 text-[10px] font-bold text-gray-600 hover:bg-gray-50 hover:text-brand-primary uppercase"
                >
                  {ulp}
                </button>
              ))}
            </div>
          </div>
          
        </div>

        <button 
          onClick={() => {
            onUlpChange("");
            onStartDateChange("");
            onEndDateChange("");
          }}
          className="bg-brand-secondary/10 text-brand-secondary p-2.5 rounded-xl hover:bg-brand-secondary/20 transition-colors"
        >
          <RotateCcw size={18} />
        </button>

        <button 
          onClick={onForceRefresh}
          disabled={isRefreshing}
          className={`bg-brand-secondary text-white px-6 py-2.5 rounded-xl font-black text-xs tracking-widest flex items-center gap-2 shadow-lg shadow-brand-secondary/20 hover:scale-[1.02] active:scale-[0.98] transition-all ${isRefreshing ? 'opacity-70 cursor-not-allowed' : ''}`}
        >
          <RefreshCw size={14} className={isRefreshing ? "animate-spin" : ""} />
          {isRefreshing ? "SINKRONISASI..." : "SINKRON PAKSA"}
        </button>
      </div>
    </div>
  );
};
