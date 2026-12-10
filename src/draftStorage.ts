// draftStorage.ts
// 編集中のレポートをブラウザ（localStorage）に一時保存する。
// レポートは保存サーバー（データベース）に自動保存されるが、通信が切れている・ログインが切れた・
// 保存の途中で画面が落ちた、といった場合に作業が消えないよう、編集のたびにこのブラウザにも控えを残す。
// サーバーへの保存が成功したら控えは消す。つまり控えが残っている＝サーバーに未保存の作業がある、という意味になる。

import type { ReportSummaryData } from './types';

// 保存形式を変えるときはキーの末尾を上げる（古い形式のデータを誤って読み込まないため）
const STORAGE_KEY = 'ssp-report-draft-v1';

export interface ReportDraft {
  /** 保存日時（ISO 8601） */
  savedAt: string;
  /** 編集モードで作業していたか（再開時に同じモードで開くため） */
  isEditing: boolean;
  data: ReportSummaryData;
  /** 保存サーバー上のレポートID（まだ一度もサーバーに保存していない新規レポートは null） */
  reportId?: string | null;
  /** 最後にサーバーから読み込んだ／保存した時点の更新日時（他の人の更新との衝突検知に使う） */
  baseUpdatedAt?: string | null;
}

function isReportDraft(value: unknown): value is ReportDraft {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ReportDraft>;
  return (
    typeof v.savedAt === 'string' &&
    typeof v.isEditing === 'boolean' &&
    !!v.data &&
    typeof v.data === 'object' &&
    Array.isArray(v.data.members)
  );
}

/** 一時保存を読み込む。保存がない・壊れている・ブラウザが保存を許可していない場合は null */
export function loadDraft(): ReportDraft | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isReportDraft(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 一時保存する。保存できたら true（容量超過・保存禁止の設定などでは false） */
export function saveDraft(draft: Omit<ReportDraft, 'savedAt'>): boolean {
  try {
    const value: ReportDraft = { ...draft, savedAt: new Date().toISOString() };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** 一時保存を削除する */
export function clearDraft(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 保存が禁止されている環境では、消すものもないため何もしない
  }
}

/** 「12/9 15:30」形式の表示用文字列 */
export function formatSavedAt(savedAt: string): string {
  const d = new Date(savedAt);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}
