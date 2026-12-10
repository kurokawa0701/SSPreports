// UploadScreen.tsx
// アプリの入口となる画面。
// ・保存済みのレポート（企業・期間ごと）の一覧から、開く／複製／削除ができる
// ・「新規作成（手入力）」で、ファイルを用意せずに空のレポートから入力を始められる
// ・CSV/Excelをドラッグ&ドロップ（またはクリックして選択）しても作成できる
// Excelで月ごとにシートが分かれている場合は、いったんシート選択画面を挟む。

import { useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import type { CsvImportResult } from './csv';
import type { ReportSummaryData } from './types';
import type { PreparedImport } from './fileImport';
import { ACCEPTED_FILE_EXTENSIONS, ACCEPTED_FILE_MIME_TYPES, prepareImport, readMembers } from './fileImport';
import { sampleReportData } from './sampleData';
import type { ReportDraft } from './draftStorage';
import { formatSavedAt } from './draftStorage';
import type { SavedReportSummary } from './reportsApi';

export type SavedReportsState =
  | { status: 'loading' }
  | { status: 'ok'; reports: SavedReportSummary[] }
  | { status: 'error'; message: string };

interface UploadScreenProps {
  onLoad: (data: ReportSummaryData, startInEditMode: boolean) => void;
  onNewBlank: () => void;
  savedReports: SavedReportsState;
  onRetryList: () => void;
  onOpenSaved: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string, label: string) => void;
  /** レポートを開いている・複製している最中のメッセージ（その間は操作できないようにする） */
  busyMessage?: string | null;
  /** 保存サーバーに保存できていない作業の控え。あれば「続きから再開」を表示する */
  draft?: ReportDraft | null;
  onResumeDraft?: () => void;
  onDiscardDraft?: () => void;
}

function buildReportFromImport(result: CsvImportResult): ReportSummaryData {
  return {
    clientName: result.clientName ?? '',
    period: result.period ?? '',
    headline: '',
    members: result.members,
  };
}

function reportLabel(r: { clientName: string; period: string }): string {
  const name = r.clientName.trim() || '顧客名未設定';
  return r.period.trim() ? `${name}（${r.period.trim()}）` : name;
}

/** 「kurokawa@oneness-group.jp」→「kurokawa」。一覧が横に長くならないよう、ドメインは省く */
function shortUser(email: string): string {
  return email.split('@')[0] ?? email;
}

const UploadScreen: React.FC<UploadScreenProps> = ({
  onLoad,
  onNewBlank,
  savedReports,
  onRetryList,
  onOpenSaved,
  onDuplicate,
  onDelete,
  busyMessage,
  draft,
  onResumeDraft,
  onDiscardDraft,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [pendingSheets, setPendingSheets] = useState<
    Extract<PreparedImport, { kind: 'excel-multi' }> | null
  >(null);
  const [filter, setFilter] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const busy = Boolean(busyMessage);

  const finalizeResult = (result: CsvImportResult) => {
    if (result.members.length === 0) {
      setErrors(result.errors.length > 0 ? result.errors : ['要員データを読み取れませんでした。']);
      return;
    }
    setErrors(result.errors);
    // 要約はファイルに含まれないため、レポート画面側で入力（または自動生成）してもらう
    onLoad(buildReportFromImport(result), true);
  };

  // 例外を握りつぶすと「ファイルを選んでも画面が何も変わらない」状態になり、
  // 原因が全く分からなくなるため、必ずエラー表示に変換する。
  const processFile = async (file: File) => {
    setErrors([]);
    try {
      const prepared = await prepareImport(file);
      if (prepared.kind === 'excel-multi') {
        setPendingSheets(prepared);
        return;
      }
      finalizeResult(await readMembers(prepared));
    } catch (e) {
      setErrors([`ファイルの読み込み中にエラーが発生しました：${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const handleSelectSheet = async (sheetName: string) => {
    if (!pendingSheets) return;
    try {
      const result = await readMembers(pendingSheets, sheetName);
      setPendingSheets(null);
      finalizeResult(result);
    } catch (e) {
      setPendingSheets(null);
      setErrors([`シート「${sheetName}」の読み込み中にエラーが発生しました：${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void processFile(file);
    e.target.value = '';
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void processFile(file);
  };

  const keyword = filter.trim().toLowerCase();
  const visibleReports =
    savedReports.status === 'ok'
      ? savedReports.reports.filter(
          (r) => !keyword || `${r.clientName} ${r.period}`.toLowerCase().includes(keyword)
        )
      : [];

  return (
    <div className="min-h-screen bg-slate-100 p-6 flex justify-center">
      <div className="max-w-3xl w-full space-y-6 py-6">
        <div className="text-center">
          <span className="inline-flex items-center justify-center w-14 h-14 rounded-xl bg-slate-900 text-white text-2xl font-bold">
            S
          </span>
          <h1 className="mt-4 text-2xl font-extrabold tracking-tight text-slate-900">SSP（SES）レポート</h1>
          <p className="mt-1 text-sm text-slate-500">保存済みのレポートを開くか、新しく作成してください</p>
        </div>

        {busyMessage && (
          <p className="rounded-lg bg-slate-900 px-4 py-2 text-center text-sm font-semibold text-white">{busyMessage}</p>
        )}

        {draft && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
            <div>
              <p className="text-sm font-bold text-amber-900">保存されていない作業があります</p>
              <p className="mt-1 text-xs text-amber-800">
                {reportLabel({ clientName: draft.data.clientName ?? '', period: draft.data.period ?? '' })}
                ・要員{draft.data.members.length}名
                {formatSavedAt(draft.savedAt) && `（${formatSavedAt(draft.savedAt)} 時点）`}
              </p>
              <p className="mt-1 text-[11px] text-amber-800/80">
                通信が切れた・画面が閉じたなどで、保存サーバーに保存できなかった内容です。このブラウザにだけ残っています。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onResumeDraft}
                disabled={busy}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50 transition-colors"
              >
                続きから再開して保存する
              </button>
              <button
                type="button"
                onClick={onDiscardDraft}
                disabled={busy}
                className="px-3 py-2 text-sm font-semibold rounded-lg border border-amber-200 bg-white text-slate-500 hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                破棄する
              </button>
            </div>
          </div>
        )}

        <section className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-slate-900">保存済みのレポート</h2>
            <button
              type="button"
              onClick={onNewBlank}
              disabled={busy}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 transition-colors"
            >
              ＋ 新規作成（手入力）
            </button>
          </div>

          {savedReports.status === 'loading' && <p className="text-sm text-slate-400">読み込み中…</p>}

          {savedReports.status === 'error' && (
            <div className="rounded-lg border border-red-100 bg-red-50 p-3 text-xs text-red-700 space-y-2">
              <p>保存済みのレポートを読み込めませんでした：{savedReports.message}</p>
              <button type="button" onClick={onRetryList} className="font-semibold underline">
                もう一度読み込む
              </button>
            </div>
          )}

          {savedReports.status === 'ok' && savedReports.reports.length === 0 && (
            <p className="text-sm text-slate-500">
              まだ保存されたレポートはありません。「新規作成」またはファイルの読み込みから始めてください。編集した内容は自動で保存され、ここに表示されます。
            </p>
          )}

          {savedReports.status === 'ok' && savedReports.reports.length > 0 && (
            <>
              {savedReports.reports.length > 5 && (
                <input
                  type="search"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="企業名・期間で絞り込み"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              )}
              <ul className="divide-y divide-slate-100 border-y border-slate-100">
                {visibleReports.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                    <button
                      type="button"
                      onClick={() => onOpenSaved(r.id)}
                      disabled={busy}
                      className="min-w-0 flex-1 text-left disabled:opacity-50"
                    >
                      <p className="truncate text-sm font-semibold text-slate-800 hover:text-indigo-600">
                        {r.clientName.trim() || '顧客名未設定'}
                      </p>
                      <p className="text-xs text-slate-500">
                        {r.period.trim() || '期間未設定'}
                        <span className="ml-2 text-slate-400">
                          {formatSavedAt(r.updatedAt)} 更新{r.updatedBy && `（${shortUser(r.updatedBy)}）`}
                        </span>
                      </p>
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenSaved(r.id)}
                        disabled={busy}
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-50"
                      >
                        開く
                      </button>
                      <button
                        type="button"
                        onClick={() => onDuplicate(r.id)}
                        disabled={busy}
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                      >
                        複製
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(r.id, reportLabel(r))}
                        disabled={busy}
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-100 text-red-600 hover:bg-red-50 disabled:opacity-50"
                      >
                        削除
                      </button>
                    </div>
                  </li>
                ))}
                {visibleReports.length === 0 && (
                  <li className="py-3 text-sm text-slate-400">「{filter}」に一致するレポートはありません。</li>
                )}
              </ul>
            </>
          )}
        </section>

        <section className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-4">
          <h2 className="text-sm font-bold text-slate-700">ファイルから作成する</h2>
          {pendingSheets ? (
            <div className="text-left space-y-3">
              <p className="text-sm font-semibold text-slate-700">
                複数のシートが見つかりました。読み込むシートを選んでください。
              </p>
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {pendingSheets.sheetNames.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => void handleSelectSheet(name)}
                    className="w-full text-left px-4 py-2.5 rounded-lg border border-slate-200 hover:border-slate-400 hover:bg-slate-50 text-sm font-medium text-slate-700 transition-colors"
                  >
                    {name}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setPendingSheets(null)}
                className="text-xs font-semibold text-slate-400 hover:text-slate-600 underline"
              >
                キャンセルしてファイルを選び直す
              </button>
            </div>
          ) : (
            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              role="button"
              tabIndex={0}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed p-8 cursor-pointer transition-colors ${
                isDragOver ? 'border-slate-900 bg-slate-50' : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50/50'
              }`}
            >
              <p className="text-sm font-semibold text-slate-700">CSV/Excelファイルをここにドラッグ&ドロップ</p>
              <p className="text-xs text-slate-400">またはクリックしてファイルを選択</p>
              <input
                ref={fileInputRef}
                type="file"
                accept={`${ACCEPTED_FILE_EXTENSIONS},${ACCEPTED_FILE_MIME_TYPES}`}
                className="hidden"
                onChange={handleChange}
              />
            </div>
          )}

          {errors.length > 0 && (
            <div className="text-left p-3 rounded-lg bg-red-50 border border-red-100 text-xs text-red-700 space-y-1">
              <p className="font-semibold">読み込みに失敗しました：</p>
              {errors.map((err) => (
                <p key={err}>・{err}</p>
              ))}
            </div>
          )}
        </section>

        {!pendingSheets && (
          <p className="text-center">
            <button
              type="button"
              onClick={() => onLoad(sampleReportData, false)}
              className="text-sm font-semibold text-slate-500 hover:text-slate-800 underline"
            >
              サンプルデータで試す
            </button>
          </p>
        )}
      </div>
    </div>
  );
};

export default UploadScreen;
