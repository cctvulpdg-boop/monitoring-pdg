export interface CCTVUsage {
  no: number;
  namaPetugas: string;
  regu: string;
  ulp: string;
  jumlahWoTotal: number;
  totalWoPakaiCctv: number;
  persenWo: string;
  jumlahPoTotal: number;
  totalPoPakaiCctv: number;
  persenPo: string;
  persenPenggunaanCctv: string;
}

export interface DroppedRowsSummary {
  woTotal: number;
  poTotal: number;
  woReasons: Record<string, number>;
  poReasons: Record<string, number>;
}

export interface DashboardData {
  officerPerformance: OfficerPerformance[];
  ulpPerformance: ULPPerformance[];
  cctvUsage: CCTVUsage[];
  summary: {
    totalBaca: number;
    totalValid: number;
    tidakValid: number;
    totalPo: number;
    totalPoCctv: number;
    lastSync: string;
    dataAktif: number;
    cctvRowsCount: number;
    cctvLastDate: string;
    woRowsCount: number;
    woLastDate: string;
    poRowsCount: number;
    poLastDate: string;
    syncWarning?: string;
    staleSheets?: string[];
    droppedRows?: DroppedRowsSummary;
    dataTimestamp?: number;
    fromCache?: boolean;
    isStale?: boolean;
    dataFingerprint?: string;
  };
  allUlps: string[];
  allPoskos: string[];
  anomaliList?: any[][];
  totalAnomali?: number;
  overSla: OverSLAData;
  rating: RatingData;
  rawWoRows: any[][];
  rawPoRows: any[][];
  reguPerformance: ReguPerformance[];
  allWoRows: any[][];
  allPoRows: any[][];
  woHeaders: string[];
  poHeaders: string[];
  woIndices: { name: number; ulp: number; cctv: number; tglLapor: number; tglPengerjaan: number; tglSelesai: number; source: number; reporter: number; shift: number; rpt: number; rct: number; apktNo?: number; regu?: number; apktStatus?: number };
  poIndices: { name: number; ulp: number; cctv: number; id?: number; regu?: number; tgl?: number };
}

export interface OverSLAData {
  totalGangguan: number;
  highestRpt: number;
  highestRct: number;
  countRptOver30: number;
  countRptOver45: number;
  avgRpt: number;
  avgRct: number;
  woOverSlaRptList: any[][]; // Table data: No Laporan, Tgl Lapor, Nama Petugas, RPT, RCT
  shiftDistribution: { name: string; value: number }[];
  officerOverSlaRpt: { name: string; count: number }[];
  officerOverSlaRct: { name: string; count: number }[];
  ulpDistribution: { name: string; value: number }[];
}

export interface RatingData {
  officerRatings: OfficerRating[];
  summary: {
    avgRating: number;
    totalFeedback: number;
  };
  totalWoPlnMobile: number;
  rating5: number;
  rating34: number;
  rating12: number;
  noRating: number;
  totalWoPlnMobileList: any[][];
  rating5List: any[][];
  rating34List: any[][];
  rating12List: any[][];
  noRatingList: any[][];
  kpRatings: KPRating[];
  ulpRatings: ULPRating[];
}

export interface ULPRating {
  namaUlp: string;
  totalWoPlnMobile: number;
  rating5: number;
  rating34: number;
  rating12: number;
  noRating: number;
  percentageKomulatif: string;
}

export interface KPRating {
  namaKp: string;
  ulp: string;
  regu: string;
  totalWoPlnMobile: number;
  rating5: number;
  rating34: number;
  rating12: number;
  noRating: number;
  percentageKomulatif: string;
}

export interface OfficerRating {
  name: string;
  ulp: string;
  regu: string;
  totalWoPlnMobile: number;
  rating5: number;
  rating34: number;
  rating12: number;
  noRating: number;
  percentageKomulatif: string;
}

export interface OfficerPerformance {
  name: string;
  regu: string;
  ulp: string;
  jumlahWoTotal: number;
  totalWoPakaiCctv: number;
  persenWo: string;
  jumlahPoTotal: number;
  totalPoPakaiCctv: number;
  persenPo: string;
}

export interface ULPPerformance {
  ulp: string;
  jumlahWoTotal: number;
  totalWoPakaiCctv: number;
  persenWo: string;
  jumlahPoTotal: number;
  totalPoPakaiCctv: number;
  persenPo: string;
  persenPenggunaanCctv: string;
}

export interface AnomaliData extends Partial<DashboardData> {
  anomaliList?: any[][];
  totalAnomali?: number;
}

export interface ReguPerformance {
  regu: string;
  ulp: string;
  jumlahWoTotal: number;
  totalWoPakaiCctv: number;
  persenWo: string;
  jumlahPoTotal: number;
  totalPoPakaiCctv: number;
  persenPo: string;
  persenPenggunaanCctv: string;
}
