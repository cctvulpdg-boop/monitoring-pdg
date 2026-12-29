import React from 'react';

const SkeletonBlock: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse bg-gray-200/80 rounded ${className}`} />
);

const SkeletonCard: React.FC<{ rows?: number }> = ({ rows = 6 }) => (
  <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
    <div className="p-4 bg-gray-100/80 flex items-center gap-3">
      <SkeletonBlock className="w-7 h-7 rounded-md" />
      <SkeletonBlock className="h-3 w-36" />
    </div>
    <div className="p-4 space-y-3">
      <SkeletonBlock className="h-8 w-24" />
      <SkeletonBlock className="h-2.5 w-full rounded-full" />
      <div className="pt-2 space-y-2.5">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-center justify-between gap-3">
            <SkeletonBlock className="h-3 w-28" />
            <SkeletonBlock className="h-3 w-12" />
            <SkeletonBlock className="h-3 w-10" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

const SkeletonTable: React.FC<{ rows?: number }> = ({ rows = 8 }) => (
  <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
    <div className="p-4 bg-indigo-500/80 flex items-center justify-between">
      <div className="flex items-center gap-3">
        <SkeletonBlock className="w-7 h-7 rounded bg-white/30" />
        <SkeletonBlock className="h-3 w-40 bg-white/40" />
      </div>
      <SkeletonBlock className="h-6 w-28 rounded bg-white/30" />
    </div>
    <div className="p-4 space-y-3">
      <div className="grid grid-cols-6 gap-2 pb-2 border-b border-gray-100">
        {Array.from({ length: 6 }).map((_, i) => (
          <SkeletonBlock key={i} className="h-2.5 w-full" />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="grid grid-cols-6 gap-3 py-1.5 border-b border-gray-50 last:border-0">
          <SkeletonBlock className="h-3 col-span-2" />
          <SkeletonBlock className="h-3" />
          <SkeletonBlock className="h-3" />
          <SkeletonBlock className="h-3" />
          <SkeletonBlock className="h-3" />
        </div>
      ))}
    </div>
  </div>
);

export const DashboardSkeleton: React.FC = () => {
  return (
    <div className="min-h-screen flex flex-col bg-slate-50" aria-busy="true" aria-label="Memuat data dashboard">
      {/* Header skeleton */}
      <div className="bg-brand-primary h-16 px-6 flex items-center justify-between shadow-sm">
        <div className="flex items-center gap-3">
          <SkeletonBlock className="w-9 h-9 rounded-lg bg-white/20" />
          <div className="space-y-1.5">
            <SkeletonBlock className="h-3.5 w-52 bg-white/30" />
            <SkeletonBlock className="h-2.5 w-36 bg-white/20" />
          </div>
        </div>
        <div className="hidden md:flex items-center gap-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-8 w-24 rounded-lg bg-white/20" />
          ))}
        </div>
      </div>

      {/* SubHeader skeleton */}
      <div className="bg-white border-b border-gray-200 px-6 py-3 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <SkeletonBlock className="h-6 w-28 rounded" />
          <SkeletonBlock className="h-6 w-28 rounded" />
          <SkeletonBlock className="h-6 w-32 rounded" />
        </div>
        <div className="flex items-center gap-2">
          <SkeletonBlock className="h-8 w-32 rounded-lg" />
          <SkeletonBlock className="h-8 w-32 rounded-lg" />
          <SkeletonBlock className="h-8 w-36 rounded-lg" />
        </div>
      </div>

      {/* Main grid skeleton */}
      <main className="flex-1 p-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 min-h-[600px]">
          <div className="lg:col-span-3 flex flex-col gap-6">
            <SkeletonCard rows={3} />
            <SkeletonCard rows={7} />
          </div>
          <div className="lg:col-span-6 flex flex-col gap-6">
            <SkeletonTable rows={8} />
            <SkeletonTable rows={5} />
          </div>
          <div className="lg:col-span-3 flex flex-col gap-6">
            <SkeletonCard rows={3} />
            <SkeletonCard rows={7} />
          </div>
        </div>
      </main>
    </div>
  );
};
