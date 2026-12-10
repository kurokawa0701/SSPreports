import { useCallback, useEffect, useState } from 'react';
import PerformanceReport from './PerformanceReport';
import UploadScreen from './UploadScreen';
import type { SavedReportsState } from './UploadScreen';
import type { ReportSummaryData } from './types';
import type { ReportDraft } from './draftStorage';
import { clearDraft, loadDraft } from './draftStorage';
import { createReport, deleteReport, getReport, listReports } from './reportsApi';
import { useReportAutosave } from './useReportAutosave';

interface Session {
  /** 開き直すたびに変える（PerformanceReport を作り直し、前のレポートの編集状態を持ち越さないため） */
  key: number;
  data: ReportSummaryData;
  startInEditMode: boolean;
}

function createBlankReport(): ReportSummaryData {
  return {
    clientName: '',
    period: '',
    headline: '',
    members: [
      {
        id: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `m-${Date.now()}`,
        name: '要員1',
        proposals: 0,
        interviews: 0,
        offers: 0,
        unitPrice: 0,
        supportFee: 0,
      },
    ],
  };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  // サーバーに保存できていない作業の控え（あれば初期画面に「続きから再開」を出す）
  const [draft, setDraft] = useState<ReportDraft | null>(() => loadDraft());
  const [savedReports, setSavedReports] = useState<SavedReportsState>({ status: 'loading' });
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const autosave = useReportAutosave();
  const { begin, flush, handleChange, detach } = autosave;

  const refreshList = useCallback(async () => {
    setSavedReports((prev) => (prev.status === 'ok' ? prev : { status: 'loading' }));
    try {
      setSavedReports({ status: 'ok', reports: await listReports() });
    } catch (e) {
      setSavedReports({ status: 'error', message: errorMessage(e) });
    }
  }, []);

  // 初期画面を表示するたびに一覧を取り直す（他の人が保存したレポートも反映するため）
  useEffect(() => {
    if (session) return;
    void refreshList();
  }, [session, refreshList]);

  // タブを閉じる・別のタブに切り替えるときは、待たずにすぐ保存する
  useEffect(() => {
    if (!session) return;
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flush({ keepalive: true });
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [session, flush]);

  const openSession = (data: ReportSummaryData, startInEditMode: boolean, reportId: string | null, baseUpdatedAt: string | null) => {
    begin(reportId, baseUpdatedAt);
    setSession({ key: Date.now(), data, startInEditMode });
  };

  // ファイル読み込み・サンプル：まだサーバーには無い新規レポートとして開く（編集した時点で保存される）
  const handleLoad = (data: ReportSummaryData, editMode: boolean) => openSession(data, editMode, null, null);

  const handleNewBlank = () => openSession(createBlankReport(), true, null, null);

  const handleOpenSaved = async (id: string) => {
    setBusyMessage('レポートを開いています…');
    try {
      const report = await getReport(id);
      openSession(report.data, false, report.id, report.updatedAt);
    } catch (e) {
      window.alert(`レポートを開けませんでした。\n${errorMessage(e)}`);
      void refreshList();
    } finally {
      setBusyMessage(null);
    }
  };

  // 複製：前月のレポートをもとに今月分を作る使い方を想定し、複製したものを編集モードで開く
  const handleDuplicate = async (id: string) => {
    setBusyMessage('レポートを複製しています…');
    try {
      const source = await getReport(id);
      const data: ReportSummaryData = { ...source.data, period: source.data.period ? `${source.data.period}（コピー）` : '' };
      const created = await createReport(data);
      openSession(data, true, created.id, created.updatedAt);
    } catch (e) {
      window.alert(`レポートを複製できませんでした。\n${errorMessage(e)}`);
      void refreshList();
    } finally {
      setBusyMessage(null);
    }
  };

  const handleDelete = async (id: string, label: string) => {
    if (!window.confirm(`「${label}」を削除しますか？\n削除すると、チーム全員の一覧から消え、元に戻せません。`)) return;
    try {
      await deleteReport(id);
    } catch (e) {
      window.alert(`削除できませんでした。\n${errorMessage(e)}`);
    }
    void refreshList();
  };

  const handleResumeDraft = () => {
    if (!draft) return;
    openSession(draft.data, draft.isEditing, draft.reportId ?? null, draft.baseUpdatedAt ?? null);
    // 控えの内容をそのままサーバーへ保存し直す
    handleChange(draft.data, draft.isEditing);
    setDraft(null);
  };

  const handleDiscardDraft = () => {
    if (!window.confirm('保存されていない作業内容を破棄しますか？この操作は元に戻せません。')) return;
    clearDraft();
    setDraft(null);
  };

  const handleBackToUpload = async () => {
    const allSaved = await flush();
    if (
      !allSaved &&
      !window.confirm(
        'まだ保存サーバーに保存できていない変更があります。\nこのブラウザには控えが残るので、一覧の「続きから再開」から戻れます。一覧に戻りますか？'
      )
    ) {
      return;
    }
    setDraft(loadDraft());
    setSession(null);
  };

  if (!session) {
    return (
      <UploadScreen
        onLoad={handleLoad}
        onNewBlank={handleNewBlank}
        savedReports={savedReports}
        onRetryList={() => void refreshList()}
        onOpenSaved={(id) => void handleOpenSaved(id)}
        onDuplicate={(id) => void handleDuplicate(id)}
        onDelete={(id, label) => void handleDelete(id, label)}
        busyMessage={busyMessage}
        draft={draft}
        onResumeDraft={handleResumeDraft}
        onDiscardDraft={handleDiscardDraft}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 py-8 print:bg-white print:py-0">
      <PerformanceReport
        key={session.key}
        data={session.data}
        startInEditMode={session.startInEditMode}
        onBackToUpload={() => void handleBackToUpload()}
        onDataChange={handleChange}
        onResetToSample={detach}
        saveStatus={autosave.status}
      />
    </div>
  );
}

export default App;
