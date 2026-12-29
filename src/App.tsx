import React, { Suspense, lazy, useEffect, useState, useRef, useMemo } from 'react';
import { Header } from './components/Header.tsx';
import { SubHeader } from './components/SubHeader.tsx';
import { WOUP3Card } from './components/WOUP3Card.tsx';
import { ULPStatsCard } from './components/ULPStatsCard.tsx';
import { POUP3Card } from './components/POUP3Card.tsx';
import { ULPPOStatsCard } from './components/ULPPOStatsCard.tsx';
import { PerformanceTable } from './components/PerformanceTable.tsx';
import { ULPPerformanceTable } from './components/ULPPerformanceTable.tsx';
import { ReguPerformanceTable } from './components/ReguPerformanceTable.tsx';
import { DetailModal } from './components/DetailModal.tsx';
import { DashboardSkeleton } from './components/DashboardSkeleton.tsx';
import { GoogleSheetsService } from './services/googleSheetsService.ts';
import {
  cleanName,
  isCctv as checkIsCctv,
  normalizeReguKey,
  normalizeUniqueId,
  parseNumericValue,
} from './lib/dataRules.ts';
import { DashboardData } from './types';
import { motion, AnimatePresence } from 'motion/react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';

const OverSLAPage = lazy(() =>
  import('./components/OverSLAPage.tsx').then((m) => ({ default: m.OverSLAPage }))
);
const RatingPage = lazy(() =>
  import('./components/RatingPage.tsx').then((m) => ({ default: m.RatingPage }))
);
const AnomaliPage = lazy(() =>
  import('./components/AnomaliPage.tsx').then((m) => ({ default: m.AnomaliPage }))
);

const LazyTabFallback = () => (
  <div className="min-h-[420px] flex flex-col items-center justify-center gap-3 text-brand-primary">
    <Loader2 className="w-8 h-8 animate-spin text-brand-secondary" />
    <span className="text-[11px] font-black tracking-widest uppercase">MEMUAT HALAMAN...</span>
  </div>
);

export default function App() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formatDateForQuery = (date: Date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const getInitialDates = () => {
    const now = new Date();
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    return { start: formatDateForQuery(firstDay), end: formatDateForQuery(now) };
  };

  const [selectedUlp, setSelectedUlp] = useState("");
  const [startDate, setStartDate] = useState(() => getInitialDates().start);
  const [endDate, setEndDate] = useState(() => getInitialDates().end);
  const [activeTab, setActiveTab] = useState<'CCTV' | 'OVER_SLA' | 'RATING' | 'ANOMALI'>('CCTV');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalTitle, setModalTitle] = useState("");
  const [modalHeaders, setModalHeaders] = useState<string[]>([]);
  const [modalRows, setModalRows] = useState<any[][]>([]);
  const latestRequestIdRef = useRef(0);
  const hasDataRef = useRef(false);
  const isNetworkFetchingRef = useRef(false);
  const lastFingerprintRef = useRef<string>("");
  const filtersRef = useRef({ startDate, endDate, selectedUlp });
  const mountedFilterInitRef = useRef(false);

  useEffect(() => {
    filtersRef.current = { startDate, endDate, selectedUlp };
  }, [startDate, endDate, selectedUlp]);
  
  // Clear filter when changing tabs since the filter source (ULP vs Posko) changes
  useEffect(() => {
    setSelectedUlp("");
  }, [activeTab]);

  // Memoized filter logic
  const filteredData = React.useMemo(() => {
    if (!data) return null;
    
    const getAvg = (item: any) => {
      const woVal = parseFloat(item.persenWo) || 0;
      const poVal = parseFloat(item.persenPo) || 0;
      const hasWo = (item.jumlahWoTotal || 0) > 0;
      const hasPo = (item.jumlahPoTotal || 0) > 0;
      if (hasWo && hasPo) return (woVal + poVal) / 2;
      if (hasWo) return woVal;
      if (hasPo) return poVal;
      return 0;
    };

    const targetUlp = selectedUlp ? normalizeReguKey(selectedUlp) : "";
    const cleanUlp = normalizeReguKey;

    const filteredTotalWoPlnMobileList = selectedUlp
      ? data.rating.totalWoPlnMobileList.filter(row => cleanUlp(row[3]) === targetUlp)
      : data.rating.totalWoPlnMobileList;

    const filteredRating5List = selectedUlp
      ? data.rating.rating5List.filter(row => cleanUlp(row[3]) === targetUlp)
      : data.rating.rating5List;

    const filteredRating34List = selectedUlp
      ? data.rating.rating34List.filter(row => cleanUlp(row[3]) === targetUlp)
      : data.rating.rating34List;

    const filteredRating12List = selectedUlp
      ? data.rating.rating12List.filter(row => cleanUlp(row[3]) === targetUlp)
      : data.rating.rating12List;

    const filteredNoRatingList = selectedUlp
      ? data.rating.noRatingList.filter(row => cleanUlp(row[3]) === targetUlp)
      : data.rating.noRatingList;

    const totalWoPlnMobile = filteredTotalWoPlnMobileList.length;
    const rating5 = filteredRating5List.length;
    const rating34 = filteredRating34List.length;
    const rating12 = filteredRating12List.length;
    const noRating = filteredNoRatingList.length;

    const filteredUlpPerf = (selectedUlp 
      ? data.ulpPerformance.filter(u => cleanUlp(u.ulp) === targetUlp)
      : data.ulpPerformance
    ).sort((a, b) => getAvg(b) - getAvg(a));

    const filteredReguPerf = (selectedUlp
      ? (data.reguPerformance || []).filter(r => cleanUlp(r.ulp) === targetUlp)
      : (data.reguPerformance || [])
    ).sort((a, b) => getAvg(b) - getAvg(a));

    const filteredOfficerPerf = (selectedUlp
      ? data.officerPerformance.filter(o => cleanUlp(o.ulp) === targetUlp)
      : data.officerPerformance
    ).sort((a, b) => getAvg(b) - getAvg(a));

    const calculatedSummary = selectedUlp ? {
      ...data.summary,
      totalBaca: filteredUlpPerf.reduce((acc, curr) => acc + (curr.jumlahWoTotal || 0), 0),
      totalValid: filteredUlpPerf.reduce((acc, curr) => acc + (curr.totalWoPakaiCctv || 0), 0),
      tidakValid: filteredUlpPerf.reduce((acc, curr) => acc + ((curr.jumlahWoTotal || 0) - (curr.totalWoPakaiCctv || 0)), 0),
      totalPo: filteredUlpPerf.reduce((acc, curr) => acc + (curr.jumlahPoTotal || 0), 0),
      totalPoCctv: filteredUlpPerf.reduce((acc, curr) => acc + (curr.totalPoPakaiCctv || 0), 0),
    } : data.summary;

    const filteredAnomaliList = selectedUlp && data.anomaliList
      ? data.anomaliList.filter(row => {
          const u = cleanUlp(row[3]);
          return u === targetUlp || u.includes(targetUlp) || targetUlp.includes(u);
        })
      : data.anomaliList;

    const filteredOverSla = selectedUlp && data.overSla ? (() => {
      const filteredWoOverSla = (data.overSla.woOverSlaRptList || []).filter(row => {
        const u = cleanUlp(row[1]);
        return u === targetUlp || u.includes(targetUlp);
      });
      const filteredUlpDist = (data.overSla.ulpDistribution || []).filter(u => cleanUlp(u.name) === targetUlp);
      const totalUlpGangguan = filteredUlpDist.reduce((sum, u) => sum + u.value, 0);
      return {
        ...data.overSla,
        totalGangguan: totalUlpGangguan > 0 ? totalUlpGangguan : data.overSla.totalGangguan,
        woOverSlaRptList: filteredWoOverSla,
        ulpDistribution: filteredUlpDist,
      };
    })() : data.overSla;

    return {
      ...data,
      anomaliList: filteredAnomaliList,
      totalAnomali: filteredAnomaliList ? filteredAnomaliList.length : data.totalAnomali,
      ulpPerformance: filteredUlpPerf,
      reguPerformance: filteredReguPerf,
      officerPerformance: filteredOfficerPerf,
      summary: calculatedSummary,
      overSla: filteredOverSla,
      rating: {
        ...data.rating,
        totalWoPlnMobile,
        rating5,
        rating34,
        rating12,
        noRating,
        totalWoPlnMobileList: filteredTotalWoPlnMobileList,
        rating5List: filteredRating5List,
        rating34List: filteredRating34List,
        rating12List: filteredRating12List,
        noRatingList: filteredNoRatingList,
        officerRatings: selectedUlp
          ? data.rating.officerRatings.filter(o => cleanUlp(o.ulp) === targetUlp)
          : data.rating.officerRatings,
        kpRatings: selectedUlp
          ? data.rating.kpRatings.filter(k => cleanUlp(k.ulp) === targetUlp)
          : data.rating.kpRatings,
        ulpRatings: selectedUlp
          ? data.rating.ulpRatings.filter(u => cleanUlp(u.namaUlp) === targetUlp)
          : data.rating.ulpRatings
      }
    };
  }, [data, selectedUlp]);

  const dynamicDataAktif = React.useMemo(() => {
    if (!filteredData) return 0;
    if (activeTab === 'CCTV') {
      return (filteredData.summary.totalBaca || 0) + (filteredData.summary.totalPo || 0);
    } else if (activeTab === 'OVER_SLA') {
      return filteredData.overSla.totalGangguan || 0;
    } else if (activeTab === 'RATING') {
      return filteredData.rating.totalWoPlnMobile || 0;
    }
    return 0;
  }, [filteredData, activeTab]);

  // Filter logic options
  const filterList = React.useMemo(() => {
    if (!data) return [];
    // Both CCTV and OVER_SLA now use UNIT (ULP) filter as requested
    return data.allUlps || [];
  }, [data]);

  // Memoized Map index for O(1) officer -> ULP lookups in detail modal
  const officerToUlpMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!data) return map;
    data.officerPerformance.forEach((op) => {
      map.set(cleanName(op.name), normalizeReguKey(op.ulp));
    });
    return map;
  }, [data]);

  const handleDetailClick = (type: 'WO' | 'PO', identifier: string, isUlp: boolean, isCctv: boolean, isRegu = false) => {
    if (!data) return;

    const cleanUlp = normalizeReguKey;
    const headers = type === 'WO' ? data.woHeaders : data.poHeaders;
    const rawRows = isRegu
      ? (type === 'WO' ? (data.allWoRows || data.rawWoRows) : (data.allPoRows || data.rawPoRows))
      : (type === 'WO' ? data.rawWoRows : data.rawPoRows);
    const indices = type === 'WO' ? data.woIndices : data.poIndices;

    let filteredRows = rawRows;

    // 1. Filter by CCTV if requested (unified rule)
    if (isCctv) {
      filteredRows = filteredRows.filter(row => {
        return indices.cctv !== -1 && checkIsCctv(row[indices.cctv]);
      });
    }

    // 2. Filter by REGU, ULP, or Officer
    const activeUlpFilter = (identifier === "UP3" || identifier === "ALL") ? selectedUlp : (isUlp ? identifier : "");

    if (isRegu) {
      const targetRegu = cleanUlp(identifier);
      const reguIdx = indices.regu !== undefined && indices.regu !== -1
        ? indices.regu
        : headers.findIndex(h => String(h || "").toLowerCase().includes("regu"));
      if (reguIdx !== -1) {
        filteredRows = filteredRows.filter(row => {
          return cleanUlp(row[reguIdx]) === targetRegu;
        });
      }
      setModalTitle(`DETAIL DATA ${type}${isCctv ? ' (CCTV)' : ''} - REGU: ${identifier}`);
    } else if (activeUlpFilter && activeUlpFilter !== "ALL") {
      const targetUlp = cleanUlp(activeUlpFilter);
      filteredRows = filteredRows.filter(row => {
        let rowUlp = "";
        if (indices.ulp !== -1 && indices.ulp < row.length && row[indices.ulp]) {
          rowUlp = cleanUlp(row[indices.ulp]);
        } else if (indices.name !== -1) {
          // Fallback to officer mapping
          const rowName = cleanName(row[indices.name]);
          rowUlp = officerToUlpMap.get(rowName) || "";
        }
        return rowUlp === targetUlp;
      });
      setModalTitle(`DETAIL DATA ${type}${isCctv ? ' (CCTV)' : ''} - ULP: ${activeUlpFilter}`);
    } else if (identifier === "UP3" || identifier === "ALL") {
      setModalTitle(`DETAIL DATA ${type}${isCctv ? ' (CCTV)' : ''} - UP3 PADANG`);
    } else {
      const targetName = cleanName(identifier);
      filteredRows = filteredRows.filter(row => {
        if (indices.name === -1) return false;
        const rowName = cleanName(row[indices.name]);
        return rowName === targetName;
      });
      setModalTitle(`DETAIL DATA ${type}${isCctv ? ' (CCTV)' : ''} - PETUGAS: ${identifier}`);
    }

    // 3. De-duplicate filteredRows by unified unique ID EXCEPT for Petugas (since officer performance stats count raw activity records)
    if (isUlp || identifier === "UP3" || identifier === "ALL") {
      let idIdx = -1;
      if (type === 'WO') {
        idIdx = (data.woIndices.apktNo !== undefined && data.woIndices.apktNo !== null && data.woIndices.apktNo !== -1) ? data.woIndices.apktNo : -1;
        if (idIdx === -1) {
          idIdx = headers.findIndex(h => {
            const s = String(h || "").toLowerCase();
            return (s.includes("no") && s.includes("lap")) || s.includes("id laporan") || s.includes("laporan id") || s.includes("apkt");
          });
        }
      } else {
        idIdx = (data.poIndices.id !== undefined && data.poIndices.id !== null && data.poIndices.id !== -1) ? data.poIndices.id : -1;
        if (idIdx === -1) {
          idIdx = headers.findIndex(h => {
            const s = String(h || "").toLowerCase();
            return (s.includes("no") && s.includes("tug")) || s.includes("task id") || s.includes("id tugas");
          });
        }
      }

      if (idIdx !== undefined && idIdx !== null && idIdx !== -1) {
        const uniqueMap = new Map<string, any[]>();
        filteredRows.forEach(row => {
          if (row.length > idIdx) {
            const id = normalizeUniqueId(row[idIdx]);
            if (id && !uniqueMap.has(id)) {
              uniqueMap.set(id, row);
            }
          }
        });
        filteredRows = Array.from(uniqueMap.values());
      }
    }

    setModalHeaders(headers);
    setModalRows(filteredRows);
    setModalOpen(true);
  };

  const handleOverSLADetailClick = (criteria: string, value?: string) => {
    if (!data) return;

    const cleanUlp = normalizeReguKey;
    const headers = data.woHeaders;
    const rawRows = data.rawWoRows;
    const indices = data.woIndices;

    // Align with OverSLA card stats: only include SELESAI rows when APKT status column exists
    const apktStatusIdx = indices.apktStatus !== undefined ? indices.apktStatus : -1;
    let filteredRows = apktStatusIdx !== -1
      ? rawRows.filter(row => String(row[apktStatusIdx] || "").trim().toUpperCase() === "SELESAI")
      : rawRows;
    let title = "DETAIL DATA OVER SLA";

    // Filter by selectedUlp if active and not ALL
    if (selectedUlp && selectedUlp !== "ALL") {
      const targetUlp = cleanUlp(selectedUlp);
      filteredRows = filteredRows.filter(row => {
        let rowUlp = "";
        if (indices.ulp !== -1 && row[indices.ulp]) {
          rowUlp = cleanUlp(row[indices.ulp]);
        }
        return rowUlp === targetUlp || (indices.name !== -1 && cleanName(row[indices.name]).includes(targetUlp));
      });
    }

    const getRptValue = (row: any[]) => {
      if (indices.rpt !== -1 && row[indices.rpt] !== undefined) {
        const parsed = parseNumericValue(row[indices.rpt]);
        return parsed !== null ? parsed : -1;
      }
      return -1;
    };

    const getRctValue = (row: any[]) => {
      if (indices.rct !== -1 && row[indices.rct] !== undefined) {
        const parsed = parseNumericValue(row[indices.rct]);
        return parsed !== null ? parsed : -1;
      }
      return -1;
    };

    switch (criteria) {
      case 'ALL':
        title = "DETAIL SELURUH DATA GANGGUAN";
        break;
      case 'RPT_OVER_30':
        filteredRows = filteredRows.filter(row => getRptValue(row) >= 30);
        title = "DETAIL WO RPT > 30 MENIT";
        break;
      case 'RPT_OVER_45':
        filteredRows = filteredRows.filter(row => getRptValue(row) >= 45);
        title = "DETAIL WO RPT > 45 MENIT";
        break;
      case 'HIGHEST_RPT': {
        const maxRpt = filteredRows.reduce((max, row) => Math.max(max, getRptValue(row)), -1);
        filteredRows = filteredRows.filter(row => getRptValue(row) === maxRpt && maxRpt >= 0);
        title = "DETAIL DURASI RPT TERTINGGI";
        break;
      }
      case 'HIGHEST_RCT': {
        const maxRct = filteredRows.reduce((max, row) => Math.max(max, getRctValue(row)), -1);
        filteredRows = filteredRows.filter(row => getRctValue(row) === maxRct && maxRct >= 0);
        title = "DETAIL DURASI RCT TERTINGGI";
        break;
      }
      case 'AVG_RPT':
        filteredRows = filteredRows.filter(row => getRptValue(row) >= 0);
        title = "DETAIL DATA RATA-RATA RPT";
        break;
      case 'AVG_RCT':
        filteredRows = filteredRows.filter(row => getRctValue(row) >= 0);
        title = "DETAIL DATA RATA-RATA RCT";
        break;
      case 'ULP':
        if (value) {
          const targetUlp = cleanUlp(value);
          filteredRows = (apktStatusIdx !== -1
            ? rawRows.filter(row => String(row[apktStatusIdx] || "").trim().toUpperCase() === "SELESAI")
            : rawRows
          ).filter(row => {
            let rowUlp = "";
            if (indices.ulp !== -1 && row[indices.ulp]) {
              rowUlp = cleanUlp(row[indices.ulp]);
            }
            return rowUlp === targetUlp || (indices.name !== -1 && cleanName(row[indices.name]).includes(targetUlp));
          });
          title = `DETAIL DATA WO - ULP: ${value}`;
        }
        break;
    }

    setModalHeaders(headers);
    setModalRows(filteredRows);
    setModalOpen(true);
  };

  useEffect(() => {
    hasDataRef.current = data !== null;
  }, [data]);

  const markDataStale = (message: string) => {
    setError(message);
    setData((prev) => {
      if (!prev) return prev;
      if (prev.summary.isStale) return prev;
      return {
        ...prev,
        summary: {
          ...prev.summary,
          isStale: true,
        },
      };
    });
  };

  const applyDashboardResult = (
    result: DashboardData,
    skipIfUnchanged: boolean,
    isNetworkRefresh: boolean
  ) => {
    const fp = result.summary.dataFingerprint || "";
    if (skipIfUnchanged && fp && fp === lastFingerprintRef.current) {
      return;
    }

    const hasRows =
      result.rawWoRows.length > 0 ||
      result.rawPoRows.length > 0 ||
      result.officerPerformance.length > 0;
    const totalCount = (result.summary.totalBaca || 0) + (result.summary.totalPo || 0);
    const hasStaleWarning = Boolean(
      result.summary.staleSheets && result.summary.staleSheets.length > 0
    );

    // Pertahankan data lama jika refresh jaringan gagal/mengembalikan 0 atau kosong
    if (isNetworkRefresh && hasDataRef.current && (!hasRows || (hasStaleWarning && totalCount === 0))) {
      markDataStale(
        result.summary.syncWarning ||
          "Pembaruan gagal mengembalikan data baru. Menampilkan data tersimpan terakhir."
      );
      return;
    }

    if (!hasRows) {
      setError(result.summary.syncWarning || "Tidak ada data yang ditemukan untuk rentang tanggal ini.");
    } else {
      setError(result.summary.syncWarning || null);
    }
    if (fp) lastFingerprintRef.current = fp;
    setData(result);
  };

  const handleForceRefresh = async () => {
    if (isNetworkFetchingRef.current) return;
    isNetworkFetchingRef.current = true;
    setIsRefreshing(true);
    const reqId = ++latestRequestIdRef.current;
    const { startDate: s, endDate: e, selectedUlp: u } = filtersRef.current;
    try {
      // Trigger Apps Script sync without blocking if the endpoint is slow
      GoogleSheetsService.triggerAppsScriptSync().catch(() => false);
      const result = await GoogleSheetsService.fetchData(s, e, u, true);
      if (reqId !== latestRequestIdRef.current) return;
      applyDashboardResult(result, false, hasDataRef.current);
    } catch (err: any) {
      if (reqId !== latestRequestIdRef.current) return;
      console.error("Failed to force refresh data:", err);
      const msg = err?.message || "Gagal melakukan sinkronisasi dengan Google Sheets.";
      if (hasDataRef.current) {
        markDataStale(`${msg} Menampilkan data tersimpan terakhir.`);
      } else {
        setError(msg);
      }
    } finally {
      isNetworkFetchingRef.current = false;
      if (reqId === latestRequestIdRef.current) {
        setIsRefreshing(false);
      }
    }
  };

  // Effect 1: Stale-while-revalidate IndexedDB hydrate + background auto-refresh (independent of filters)
  useEffect(() => {
    let cancelled = false;

    const loadNetwork = async (showLoading: boolean, isAutoRefresh: boolean) => {
      if (isNetworkFetchingRef.current) return;
      isNetworkFetchingRef.current = true;
      const reqId = ++latestRequestIdRef.current;
      const { startDate: s, endDate: e, selectedUlp: u } = filtersRef.current;

      if (showLoading && !hasDataRef.current) setIsRefreshing(true);

      try {
        const result = await GoogleSheetsService.fetchData(s, e, u, false);
        if (cancelled || reqId !== latestRequestIdRef.current) return;
        applyDashboardResult(result, isAutoRefresh, isAutoRefresh || hasDataRef.current);
      } catch (err: any) {
        if (cancelled || reqId !== latestRequestIdRef.current) return;
        console.error("Failed to fetch data:", err);
        const msg = err?.message || "Gagal menghubungkan ke Google Sheets.";
        if (hasDataRef.current) {
          markDataStale(`${msg} Menampilkan data tersimpan terakhir.`);
        } else {
          setError(msg);
        }
      } finally {
        isNetworkFetchingRef.current = false;
        if (!cancelled && reqId === latestRequestIdRef.current) {
          setIsRefreshing(false);
        }
      }
    };

    const bootstrap = async () => {
      const { startDate: s, endDate: e, selectedUlp: u } = filtersRef.current;
      // 1. Show cached IndexedDB data first if available (zero network delay)
      const cached = await GoogleSheetsService.getCachedDashboardData(s, e, u);
      if (cancelled) return;
      if (cached) {
        hasDataRef.current = true;
        applyDashboardResult(cached, false, false);
        setIsRefreshing(false);
        // 2. Refresh silently in the background
        void loadNetwork(false, true);
      } else {
        void loadNetwork(true, false);
      }
    };

    void bootstrap();

    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (isNetworkFetchingRef.current) return;
      void loadNetwork(false, true);
    }, 30000);

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden && !isNetworkFetchingRef.current) {
        void loadNetwork(false, true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Effect 2: Filter changes (ULP & date) recalculate from cached parsed dataset in Web Worker — ZERO network fetch
  useEffect(() => {
    if (!mountedFilterInitRef.current) {
      mountedFilterInitRef.current = true;
      return;
    }
    if (!hasDataRef.current) return;

    let cancelled = false;
    const reqId = ++latestRequestIdRef.current;

    const recalcFromCache = async () => {
      try {
        const result = await GoogleSheetsService.reaggregateFromCache(startDate, endDate, selectedUlp);
        if (cancelled || !result || reqId !== latestRequestIdRef.current) return;
        applyDashboardResult(result, true, false);
      } catch (err: any) {
        if (cancelled || reqId !== latestRequestIdRef.current) return;
        console.error("Failed to reaggregate cached data:", err);
      }
    };

    void recalcFromCache();

    return () => {
      cancelled = true;
    };
  }, [startDate, endDate, selectedUlp]);

  if (error && !data) {
    return (
      <div className="min-h-screen w-screen flex flex-col items-center justify-center bg-slate-50 text-slate-900 p-6">
        <div className="bg-white border border-red-200 shadow-lg p-8 rounded-2xl max-w-xl w-full text-center">
          <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-black text-red-600 tracking-wider uppercase mb-2">
            Gagal Memuat Data
          </h2>
          <p className="text-sm text-slate-600 font-medium mb-6 leading-relaxed">{error}</p>
          <div className="text-left bg-slate-50 border border-slate-200 p-4 rounded-xl text-xs text-slate-600 space-y-1.5">
            <p className="font-black text-slate-800 mb-1 uppercase tracking-wider text-[10px]">
              Langkah Pemeriksaan:
            </p>
            <p>1. Pastikan koneksi internet stabil dan tidak memblokir Google Sheets.</p>
            <p>2. Pastikan tab <span className="font-bold text-slate-800">WO, PO, PETUGAS, ULP, POSKO</span> tersedia dengan header kolom wajib yang benar.</p>
            <p>3. Pastikan Google Sheet telah dibagikan atau dipublikasikan (<span className="font-bold text-slate-800">File &gt; Share &gt; Publish to web</span>).</p>
          </div>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={handleForceRefresh}
              disabled={isRefreshing}
              className="inline-flex items-center gap-2 bg-brand-primary hover:bg-brand-primary/90 disabled:opacity-60 text-white px-6 py-2.5 rounded-xl text-xs font-black tracking-wider uppercase transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              {isRefreshing ? 'Mencoba Lagi...' : 'Coba Lagi'}
            </button>
            <button
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 px-5 py-2.5 rounded-xl text-xs font-black tracking-wider uppercase transition-colors cursor-pointer"
            >
              Muat Ulang Halaman
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return <DashboardSkeleton />;
  }

  return (
    <div className="min-h-screen flex flex-col relative overflow-hidden">
      {isRefreshing && (
        <div className="fixed top-0 left-0 w-full h-1 z-[100]">
          <motion.div 
            initial={{ x: "-100%" }} 
            animate={{ x: "100%" }} 
            transition={{ repeat: Infinity, duration: 1.5, ease: "linear" }}
            className="h-full bg-brand-accent w-full"
          />
        </div>
      )}

      <Header 
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />
      <SubHeader 
        lastSync={data.summary.lastSync} 
        dataAktif={dynamicDataAktif} 
        cctvRowsCount={data.summary.cctvRowsCount || 0}
        cctvLastDate={data.summary.cctvLastDate || "-"}
        woRowsCount={data.summary.woRowsCount || 0}
        woLastDate={data.summary.woLastDate || "-"}
        poRowsCount={data.summary.poRowsCount || 0}
        poLastDate={data.summary.poLastDate || "-"}
        selectedUlp={selectedUlp}
        onUlpChange={setSelectedUlp}
        ulpList={filterList}
        startDate={startDate}
        endDate={endDate}
        onStartDateChange={setStartDate}
        onEndDateChange={setEndDate}
        activeTab={activeTab}
        onForceRefresh={handleForceRefresh}
        isRefreshing={isRefreshing}
        droppedRows={data.summary.droppedRows}
        dataTimestamp={data.summary.dataTimestamp}
        fromCache={data.summary.fromCache}
        isStale={data.summary.isStale}
      />
      
      <main className="flex-1 p-6 flex flex-col gap-6 overflow-x-hidden">
        {error && data && (
          <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-2.5 rounded-xl flex items-center justify-between gap-4 text-xs font-bold shadow-sm">
            <span>{error}</span>
            <button
              onClick={handleForceRefresh}
              disabled={isRefreshing}
              className="shrink-0 bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg text-[10px] font-black tracking-wider uppercase transition-colors"
            >
              Coba Lagi
            </button>
          </div>
        )}
        <AnimatePresence mode="wait">
          <motion.div
            key={startDate + endDate + selectedUlp + activeTab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.3 }}
            className={isRefreshing ? "opacity-50 pointer-events-none transition-opacity" : "transition-opacity"}
          >
            {activeTab === 'CCTV' ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 min-h-[600px]">
                {/* Left Column - WO UP3 & ULP Cards */}
                <div className="lg:col-span-3 flex flex-col">
                  <WOUP3Card 
                    totalWo={filteredData?.summary.totalBaca || 0} 
                    totalWoCctv={filteredData?.summary.totalValid || 0} 
                    onDetailClick={(isCctv) => handleDetailClick('WO', 'UP3', true, isCctv)}
                  />
                  <ULPStatsCard 
                    ulpData={filteredData?.ulpPerformance || []} 
                    onDetailClick={(ulp, isCctv) => handleDetailClick('WO', ulp, true, isCctv)}
                    ulpList={data?.allUlps || []}
                  />
                </div>

                {/* Center Column - Performance Tables */}
                <div className="lg:col-span-6 flex flex-col gap-6">
                  <PerformanceTable 
                    data={filteredData?.officerPerformance || []} 
                    onDetailClick={(type, name, isCctv) => handleDetailClick(type, name, false, isCctv)}
                  />
                  <ULPPerformanceTable 
                    data={filteredData?.ulpPerformance || []} 
                    onDetailClick={(type, ulp, isCctv) => handleDetailClick(type, ulp, true, isCctv)}
                  />
                  <ReguPerformanceTable 
                    data={filteredData?.reguPerformance || []} 
                    onDetailClick={(type, regu, isCctv) => handleDetailClick(type, regu, false, isCctv, true)}
                  />
                </div>

                {/* Right Column - PO UP3 & ULP Cards */}
                <div className="lg:col-span-3 flex flex-col">
                  <POUP3Card 
                    totalPo={filteredData?.summary.totalPo || 0} 
                    totalPoCctv={filteredData?.summary.totalPoCctv || 0} 
                    onDetailClick={(isCctv) => handleDetailClick('PO', 'UP3', true, isCctv)}
                  />
                  <ULPPOStatsCard 
                    ulpData={filteredData?.ulpPerformance || []} 
                    onDetailClick={(ulp, isCctv) => handleDetailClick('PO', ulp, true, isCctv)}
                    ulpList={data?.allUlps || []}
                  />
                </div>
              </div>
            ) : activeTab === 'OVER_SLA' ? (
              <Suspense fallback={<LazyTabFallback />}>
                <OverSLAPage 
                  data={filteredData?.overSla || data.overSla} 
                  onDetailClick={handleOverSLADetailClick}
                />
              </Suspense>
            ) : activeTab === 'RATING' ? (
              <Suspense fallback={<LazyTabFallback />}>
                <RatingPage data={filteredData || data} />
              </Suspense>
            ) : (
              <Suspense fallback={<LazyTabFallback />}>
                <AnomaliPage 
                  data={filteredData || data} 
                />
              </Suspense>
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      <DetailModal 
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        title={modalTitle}
        headers={modalHeaders}
        rows={modalRows}
      />

      <footer className="bg-white border-t border-gray-100 p-4 text-center">
        <p className="text-[10px] font-black text-gray-300 tracking-[0.5em] uppercase">
          © 2026 PLN ELECTRICITY SERVICES • REGIONAL SUMATERA BARAT • UL PADANG
        </p>
      </footer>
    </div>
  );
}
