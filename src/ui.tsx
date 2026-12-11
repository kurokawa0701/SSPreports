// ui.tsx
// 画面共通の小さな部品（アイコン・ヘッダー・切り替えボタン・前回比など）。
// 色や角丸は index.css のトークン（ink / brand / line）に揃える。

import type { ReactNode } from 'react';
import { formatSavedAt } from './draftStorage';
import type { SaveStatus } from './useReportAutosave';
import { toneTextClass } from './tone';

// ---- アイコン（線の太さ・大きさを揃えた最小限のセット） ----

const ICON_PATHS = {
  arrowLeft: 'M19 12H5M11 18l-6-6 6-6',
  plus: 'M12 5v14M5 12h14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  edit: 'M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3zM14 7l3 3',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  printer: 'M7 9V3h10v6M7 17H4v-6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6h-3M7 14h10v7H7z',
  copy: 'M9 9h10v12H9zM5 15V3h10',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  building: 'M4 21V5l8-2v18M12 8h8v13M4 21h16M8 8h.01M8 12h.01M8 16h.01M16 12h.01M16 16h.01',
  file: 'M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h4',
  cloud: 'M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8.5z',
  alert: 'M12 9v4M12 17h.01M10.3 4.3L2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z',
  chevronDown: 'M6 9l6 6 6-6',
  x: 'M6 6l12 12M18 6L6 18',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, size = 16, className = '' }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

// ---- 製品ロゴ（ファビコンと同じ図形） ----

export function ProductMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#0e1b2c" />
      <rect x="7" y="8" width="8" height="16" rx="1.5" fill="#00a1e9" />
      <rect x="17" y="8" width="8" height="16" rx="1.5" fill="#00a1e9" />
      <circle cx="11" cy="15" r="1.6" fill="#fff" />
      <circle cx="21" cy="12" r="1.6" fill="#fff" />
    </svg>
  );
}

/** 画面上部の帯。左に製品名、中央〜右に画面ごとの内容を置く */
export function AppHeader({ children, left }: { children?: ReactNode; left?: ReactNode }) {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-white/90 backdrop-blur print:hidden">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-4 px-5">
        {left ?? (
          <div className="flex items-center gap-2.5">
            <ProductMark />
            <div className="leading-tight">
              <p className="text-[13px] font-bold tracking-wide">SSPレポート</p>
              <p className="text-[10px] font-medium text-slate-500">Neighbor Engineers</p>
            </div>
          </div>
        )}
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">{children}</div>
      </div>
    </header>
  );
}

// ---- 切り替えボタン（還元率など） ----

export function SegmentedControl<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-line bg-white p-0.5">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={`num h-7 rounded-[5px] px-3 text-xs font-bold transition-colors ${
              active ? 'bg-ink text-white' : 'text-ink-soft hover:bg-slate-100'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

// ---- 前回比 ----

/**
 * 前回のレポートとの差を小さく表示する。
 * kind: 'count'（件・名）/ 'yen'（円）/ 'pt'（率の差をポイントで）
 */
export function Delta({
  current,
  previous,
  kind,
  unit = '',
}: {
  current: number;
  previous: number | undefined;
  kind: 'count' | 'yen' | 'pt';
  unit?: string;
}) {
  if (previous === undefined || !Number.isFinite(previous)) return null;
  const diff = current - previous;
  const flat = kind === 'pt' ? Math.abs(diff) < 0.0005 : diff === 0;
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : '±';
  const abs = Math.abs(diff);
  const text =
    kind === 'yen'
      ? `${sign}¥${Math.round(abs).toLocaleString('ja-JP')}`
      : kind === 'pt'
        ? `${sign}${(abs * 100).toFixed(1)}pt`
        : `${sign}${abs}${unit}`;
  const tone = flat ? 'text-slate-500 bg-slate-100' : diff > 0 ? 'text-emerald-700 bg-emerald-50' : 'text-amber-800 bg-amber-50';
  return (
    <span className={`num inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-bold ${tone}`}>
      {flat ? '前回と同じ' : `前回比 ${text}`}
    </span>
  );
}

// ---- 自動保存の状態 ----

export function SaveIndicator({ status }: { status: SaveStatus | undefined }) {
  if (!status || status.state === 'idle') return null;
  const isProblem = status.state === 'error' || status.state === 'conflict';
  const text =
    status.state === 'saving'
      ? '保存中…'
      : status.state === 'saved'
        ? `保存済み ${formatSavedAt(status.at)}`
        : status.state === 'error'
          ? `保存できませんでした（このブラウザに控えがあります）：${status.message}`
          : status.message;
  return (
    <span
      className={`flex min-w-0 items-center gap-1.5 text-xs ${isProblem ? 'font-semibold text-red-700' : 'text-slate-500'}`}
      title="編集内容は自動で保存されます"
    >
      <Icon name={isProblem ? 'alert' : status.state === 'saving' ? 'cloud' : 'check'} size={14} />
      <span className="truncate">{text}</span>
    </span>
  );
}

/** 診断ラベルなどの小さな札 */
export function Tag({ tone, children }: { tone: 'success' | 'warning' | 'info' | 'neutral'; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset ${toneTextClass(tone)}`}>
      {children}
    </span>
  );
}
