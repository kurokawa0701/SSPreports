// tone.ts
// 診断・傾向の色分けに使うクラス名。

/** 診断・傾向の色分け（良い＝緑、課題＝黄、補足＝青、その他＝灰） */
export function toneDotClass(tone: 'success' | 'warning' | 'info' | 'neutral'): string {
  switch (tone) {
    case 'success':
      return 'bg-emerald-500';
    case 'warning':
      return 'bg-amber-500';
    case 'info':
      return 'bg-brand-500';
    default:
      return 'bg-slate-400';
  }
}

export function toneTextClass(tone: 'success' | 'warning' | 'info' | 'neutral'): string {
  switch (tone) {
    case 'success':
      return 'text-emerald-800 bg-emerald-50 ring-emerald-200';
    case 'warning':
      return 'text-amber-900 bg-amber-50 ring-amber-200';
    case 'info':
      return 'text-brand-800 bg-brand-50 ring-brand-200';
    default:
      return 'text-slate-700 bg-slate-100 ring-slate-200';
  }
}
