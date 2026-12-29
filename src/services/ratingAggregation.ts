import { DashboardData, KPRating, OfficerRating, ULPRating } from '../types.ts';
import { getCanonicalUlpName, standardizeUlpName } from '../lib/dataRules.ts';
import { ParsedDataset } from './sheetParserService.ts';
import { UniqueWoEntry } from './woAggregation.ts';

export function aggregateRatingData(
  parsed: ParsedDataset,
  uniqueWoMap: Map<string, UniqueWoEntry>,
  targetUlpFilter: string | null
): DashboardData['rating'] {
  const officerRatingStats = new Map<
    string,
    { totalWo: number; r5: number; r34: number; r12: number; noR: number; regu: string; ulp: string; displayName: string }
  >();
  const kpRatingStats = new Map<
    string,
    { totalWo: number; r5: number; r34: number; r12: number; noR: number; ulp: string; reguName: string }
  >();
  const ulpRatingMap = new Map<string, { totalWo: number; r5: number; r34: number; r12: number; noR: number }>();

  for (const ulp of parsed.ulpList) {
    ulpRatingMap.set(ulp, { totalWo: 0, r5: 0, r34: 0, r12: 0, noR: 0 });
  }

  parsed.regusByUlp.forEach((regusSet, uName) => {
    const stdUlp = getCanonicalUlpName(standardizeUlpName(uName), parsed.ulpList);
    if (!targetUlpFilter || stdUlp === targetUlpFilter) {
      regusSet.forEach((rName) => {
        kpRatingStats.set(`${stdUlp}_${rName}`, {
          totalWo: 0,
          r5: 0,
          r34: 0,
          r12: 0,
          noR: 0,
          ulp: uName,
          reguName: rName,
        });
      });
    }
  });

  let totalRatingWo = 0;
  let totalRating5 = 0;
  let totalRating34 = 0;
  let totalRating12 = 0;
  let totalNoRating = 0;
  const totalWoPlnMobileList: any[][] = [];
  const rating5List: any[][] = [];
  const rating34List: any[][] = [];
  const rating12List: any[][] = [];
  const noRatingList: any[][] = [];

  uniqueWoMap.forEach((wo) => {
    if (!wo.isWithinUlp) return;

    if (wo.isPlnMobile) {
      totalRatingWo++;
      const rowDetail = [wo.id, wo.dateRaw || '-', wo.name || '-', wo.ulp || '-', wo.ratingStr || '-', wo.source || '-'];
      totalWoPlnMobileList.push(rowDetail);
      if (wo.rating === null || wo.ratingStr === '') {
        totalNoRating++;
        noRatingList.push(rowDetail);
      } else if (wo.rating === 5) {
        totalRating5++;
        rating5List.push(rowDetail);
      } else if (wo.rating === 4 || wo.rating === 3) {
        totalRating34++;
        rating34List.push(rowDetail);
      } else if (wo.rating === 2 || wo.rating === 1) {
        totalRating12++;
        rating12List.push(rowDetail);
      }

      const ulpR = ulpRatingMap.get(wo.ulp);
      if (ulpR) {
        ulpR.totalWo++;
        if (wo.rating === null || wo.ratingStr === '') ulpR.noR++;
        else if (wo.rating === 5) ulpR.r5++;
        else if (wo.rating === 4 || wo.rating === 3) ulpR.r34++;
        else if (wo.rating === 2 || wo.rating === 1) ulpR.r12++;
      }
    }

    const kpRegu = wo.regu || 'Unknown';
    if (kpRegu !== 'Unknown' && kpRegu !== 'UNKNOWN') {
      const kpKey = `${wo.ulp}_${kpRegu}`;
      let kStats = kpRatingStats.get(kpKey);
      if (!kStats) {
        kStats = { totalWo: 0, r5: 0, r34: 0, r12: 0, noR: 0, ulp: wo.ulp, reguName: kpRegu };
        kpRatingStats.set(kpKey, kStats);
      }
      if (wo.isPlnMobile) {
        kStats.totalWo++;
        if (wo.rating === null || wo.ratingStr === '') kStats.noR++;
        else if (wo.rating === 5) kStats.r5++;
        else if (wo.rating === 4 || wo.rating === 3) kStats.r34++;
        else if (wo.rating === 2 || wo.rating === 1) kStats.r12++;
      }
    }

    if (wo.nameKey && wo.nameKey !== 'NAMAPETUGAS' && wo.nameKey !== 'NAME') {
      let rStats = officerRatingStats.get(wo.nameKey);
      if (!rStats) {
        rStats = {
          totalWo: 0,
          r5: 0,
          r34: 0,
          r12: 0,
          noR: 0,
          regu: wo.regu,
          ulp: wo.ulp,
          displayName: wo.name,
        };
        officerRatingStats.set(wo.nameKey, rStats);
      }
      if (wo.isPlnMobile) {
        rStats.totalWo++;
        if (wo.rating === null || wo.ratingStr === '') rStats.noR++;
        else if (wo.rating === 5) rStats.r5++;
        else if (wo.rating === 4 || wo.rating === 3) rStats.r34++;
        else if (wo.rating === 2 || wo.rating === 1) rStats.r12++;
      }
    }
  });

  const officerRatings: OfficerRating[] = [];
  let totalFeedbackCount = 0;
  let weightedRatingSum = 0;
  officerRatingStats.forEach((stats) => {
    if (targetUlpFilter && stats.ulp !== targetUlpFilter) return;
    const ratedCount = stats.r5 + stats.r34 + stats.r12;
    totalFeedbackCount += ratedCount;
    weightedRatingSum += stats.r5 * 5 + stats.r34 * 3.5 + stats.r12 * 1.5;
    const pctValue = stats.totalWo > 0 ? Math.round((stats.r5 / stats.totalWo) * 100) : 100;
    officerRatings.push({
      name: stats.displayName,
      ulp: stats.ulp,
      regu: stats.regu,
      totalWoPlnMobile: stats.totalWo,
      rating5: stats.r5,
      rating34: stats.r34,
      rating12: stats.r12,
      noRating: stats.noR,
      percentageKomulatif: `${pctValue}%`,
    });
  });
  officerRatings.sort((a, b) => b.totalWoPlnMobile - a.totalWoPlnMobile || a.name.localeCompare(b.name));

  const kpRatings: KPRating[] = [];
  kpRatingStats.forEach((stats, kpKey) => {
    const rName = stats.reguName || kpKey.split('_')[1] || kpKey;
    const pct = stats.totalWo > 0 ? Math.round((stats.r5 / stats.totalWo) * 100) : 100;
    kpRatings.push({
      namaKp: String(rName || '').toUpperCase(),
      ulp: String(stats.ulp || '').toUpperCase(),
      regu: rName,
      totalWoPlnMobile: stats.totalWo,
      rating5: stats.r5,
      rating34: stats.r34,
      rating12: stats.r12,
      noRating: stats.noR,
      percentageKomulatif: `${pct}%`,
    });
  });
  kpRatings.sort((a, b) => b.totalWoPlnMobile - a.totalWoPlnMobile);

  const ulpRatings: ULPRating[] = Array.from(ulpRatingMap.entries()).map(([name, stats]) => {
    const pct = stats.totalWo > 0 ? Math.round((stats.r5 / stats.totalWo) * 100) : 100;
    return {
      namaUlp: name,
      totalWoPlnMobile: stats.totalWo,
      rating5: stats.r5,
      rating34: stats.r34,
      rating12: stats.r12,
      noRating: stats.noR,
      percentageKomulatif: `${pct}%`,
    };
  });

  return {
    officerRatings,
    kpRatings,
    ulpRatings,
    summary: {
      avgRating: totalFeedbackCount > 0 ? weightedRatingSum / totalFeedbackCount : 5.0,
      totalFeedback: totalFeedbackCount,
    },
    totalWoPlnMobile: totalRatingWo,
    rating5: totalRating5,
    rating34: totalRating34,
    rating12: totalRating12,
    noRating: totalNoRating,
    totalWoPlnMobileList,
    rating5List,
    rating34List,
    rating12List,
    noRatingList,
  };
}
