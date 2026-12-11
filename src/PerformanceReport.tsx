// PerformanceReport.tsx
// レポート画面。上部の操作バー（戻る・保存状態・還元率・編集・PDF）と、
// 顧客に提出する「書類」本体（表紙／サマリー／ファネル／傾向と対策／要員別詳細）からなる。
// 書類部分は画面でも印刷（PDF）でも同じ見た目になるよう、紙面を模したレイアウトにしている。
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
// レポート作成元（自社）のロゴ。顧客企業によらず、どのレポートでも同じロゴを表示する。
import providerLogoUrl from './assets/neighbor-engineers-logo.png';
import type { Diagnosis, DiagnosisTone, FunnelOverride, MemberCalculation, MemberData, ProfitScenario, ReportSummaryData, TrendItem } from './types';
import {
  INTERVIEW_RATE_LOW_THRESHOLD,
  OFFER_RATE_GOOD_THRESHOLD,
  buildActionPlan,
  buildAutoHeadline,
  buildOverallTrends,
  diagnoseMember,
  evaluateAbove,
  getMemberActionText,
  groupDiagnoses,
} from './diagnostics';
import { getSalesPeriodInfo, parseReportPeriod } from './salesPeriod';
import type { CsvImportResult } from './csv';
import FileImportPanel from './FileImportPanel';
import { sampleReportData } from './sampleData';
import type { SaveStatus } from './useReportAutosave';
import { AppHeader, Delta, Icon, SaveIndicator, SegmentedControl, Tag } from './ui';
import { toneDotClass } from './tone';

interface PerformanceReportProps {
  data?: ReportSummaryData;
  // 作成直後など、未入力項目を埋めてもらうため編集モードで開始する
  startInEditMode?: boolean;
  // 指定すると操作バーに「戻る」ボタンが表示され、最初の画面に戻れる
  onBackToUpload?: () => void;
  // 内容が変わるたびに呼ばれる（自動保存用）。サンプルデータを開いただけの状態では呼ばれない
  onDataChange?: (data: ReportSummaryData, isEditing: boolean) => void;
  // 「サンプルデータに戻す」を押したときに呼ばれる（開いていたレポートを上書きしないよう紐づけを外す）
  onResetToSample?: () => void;
  // 自動保存の状態（操作バーに表示する）
  saveStatus?: SaveStatus;
  // 同じ企業の1つ前のレポート。あれば主要な数字に前回比を出す
  previous?: { period: string; data: ReportSummaryData } | null;
  // サンプルデータを表示しているか（保存されない旨を表示する）
  isSample?: boolean;
}

const RETURN_RATE_OPTIONS = [0.6, 0.7, 0.8];

// 費用対効果シミュレーションで使う固定の基準額（35万円換算）。
// 元のExcelレポート（SSPレポートテンプレート）の計算方法に合わせている。
const COST_EFFECTIVENESS_BASELINE = 350000;

/**
 * 表紙に出す宛名を組み立てる。
 * Excelの顧客名セルは「顧客名：株式会社◯◯様」のように敬称込みで入力される運用のため、
 * 一律に「様」を付けると「株式会社◯◯様 様」と二重になる。既に敬称が付いている場合はそのまま使う。
 */
function formatClientName(clientName: string): string {
  const name = clientName.trim();
  if (!name) return '顧客名未設定 様';
  return /(様|御中)$/.test(name) ? name : `${name} 様`;
}

function createEmptyMember(index: number): MemberData {
  return {
    id: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `m-${Date.now()}-${index}`,
    name: `要員${index}`,
    proposals: 0,
    interviews: 0,
    offers: 0,
    unitPrice: 0,
    supportFee: 0,
  };
}

// 売上として計上できるのはオファーを獲得した分だけ。オファー0件の要員に単価が入っていても
// 売上・実質粗利には乗せない（提案しただけでは売上は発生しないため）。
const wonUnitPrice = (m: MemberData) => (m.offers > 0 ? m.unitPrice : 0);

/** 合計値（今回・前回の両方で同じ計算をするために切り出している） */
function summarize(members: MemberData[], returnRate: number) {
  const revenue = members.reduce((sum, m) => sum + wonUnitPrice(m), 0);
  const supportFee = members.reduce((sum, m) => sum + m.supportFee, 0);
  const proposals = members.reduce((sum, m) => sum + m.proposals, 0);
  const interviews = members.reduce((sum, m) => sum + m.interviews, 0);
  const offers = members.reduce((sum, m) => sum + m.offers, 0);
  // オファーを獲得した要員数。平均単価はこの人数を母数にする。
  // 稼働要員数（＝営業した全員）で割ると、オファーが出ていない要員の分だけ薄まり、
  // 実際に獲得できた単価の水準より大幅に低い金額が出てしまうため。
  const offerMembers = members.filter((m) => m.offers > 0).length;
  return {
    revenue,
    supportFee,
    proposals,
    interviews,
    offers,
    offerMembers,
    memberCount: members.length,
    averageWon: offerMembers > 0 ? Math.round(revenue / offerMembers) : 0,
    grossProfit: revenue * (1 - returnRate) - supportFee,
    interviewRate: proposals > 0 ? interviews / proposals : 0,
    offerRate: interviews > 0 ? offers / interviews : 0,
  };
}

const yen = (amount: number) =>
  new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 }).format(amount);

const rate = (numerator: number, denominator: number) =>
  denominator === 0 ? '0.0%' : `${((numerator / denominator) * 100).toFixed(1)}%`;

/** 書類の章（01 サマリー など） */
function DocSection({
  no,
  title,
  action,
  className = '',
  children,
}: {
  no: string;
  title: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`mt-14 print:mt-6 ${className}`}>
      <div className="doc-heading">
        <span className="doc-no">{no}</span>
        <h2>{title}</h2>
        {action && <div className="ml-auto print:hidden">{action}</div>}
      </div>
      <div className="mt-6 print:mt-3">{children}</div>
    </section>
  );
}

/** 「全体の傾向」の点の色の選択肢 */
const TREND_TONES: { tone: DiagnosisTone; label: string }[] = [
  { tone: 'success', label: '良い点（緑）' },
  { tone: 'warning', label: '課題（黄）' },
  { tone: 'info', label: '情報（青）' },
  { tone: 'neutral', label: 'その他（灰）' },
];

/** 「自動生成に戻す」リンク */
function ResetToAuto({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="btn btn-ghost btn-sm text-brand-700 print:hidden">
      <Icon name="sparkle" size={13} />
      自動生成に戻す
    </button>
  );
}

const PerformanceReport: React.FC<PerformanceReportProps> = ({
  data: initialData,
  startInEditMode = false,
  onBackToUpload,
  onDataChange,
  onResetToSample,
  saveStatus,
  previous,
  isSample,
}) => {
  const [data, setData] = useState<ReportSummaryData>(() => initialData ?? sampleReportData);
  const [isEditing, setIsEditing] = useState(startInEditMode);
  const [selectedReturnRate, setSelectedReturnRate] = useState(0.7);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [showImport, setShowImport] = useState(false);
  // 印刷/PDF出力時に、主要セクションをそれぞれ新しいページから始めるかどうか。
  // 紙に印刷して配布する場合はセクションが混ざらない方が読みやすく、
  // メールでPDFを送るだけの場合はページ数を抑えたい、という二つの使い方があるため切り替え可能にしている。
  const [sectionPerPage, setSectionPerPage] = useState(true);

  // 自動保存：内容が変わるたびに親（App）へ知らせ、保存サーバーとブラウザの控えに保存してもらう。
  // 開いた直後（まだ何も変えていない状態）と、サンプルデータを開いただけの状態は保存しない。
  // （開いた時点のデータと同じオブジェクトのままなら未変更とみなす。StrictMode で effect が2回走っても誤保存しない）
  const openedDataRef = useRef(data);
  const onDataChangeRef = useRef(onDataChange);
  useEffect(() => {
    onDataChangeRef.current = onDataChange;
  }, [onDataChange]);
  useEffect(() => {
    if (data === openedDataRef.current || data === sampleReportData) return;
    onDataChangeRef.current?.(data, isEditing);
  }, [data, isEditing]);

  // 印刷（Ctrl+P）時のファイル名の初期値になるよう、タブのタイトルを顧客名・期間にしておく
  useEffect(() => {
    const original = document.title;
    const parts = [data.clientName.trim(), data.period.trim(), 'SSPレポート'].filter(Boolean);
    document.title = parts.join('_');
    return () => {
      document.title = original;
    };
  }, [data.clientName, data.period]);

  // レポート期間の自由入力から開始日・終了日を推定する。
  // 要員の営業開始日／終了日と突き合わせて「通期で営業できたのか」を判定するために使う。
  const reportPeriodRange = useMemo(() => parseReportPeriod(data.period), [data.period]);

  // --- 自動計算ロジック ---
  const calculatedData = useMemo(() => {
    const totals = summarize(data.members, selectedReturnRate);

    // 実質粗利・費用対効果シミュレーション (60%, 70%, 80% 還元の3パターン比較)
    // 実質粗利 = 売上単価の合計 × (1 - 還元率) - 支援費の合計
    // 費用対効果 = 実質粗利 ÷ 固定費用基準額（35万円換算）× 100
    // ※支援費は還元率に関わらず一定のコストのため、どのシナリオでも同額を控除する
    const profitData: ProfitScenario[] = RETURN_RATE_OPTIONS.map((r) => {
      const grossProfit = totals.revenue * (1 - r) - totals.supportFee;
      return { returnRate: r * 100, grossProfit, costEffectiveness: (grossProfit / COST_EFFECTIVENESS_BASELINE) * 100 };
    });

    // 要員個別の診断はチーム平均の面談移行率に対する相対評価で行う（固定%だと、チーム全体の水準が
    // 低い/高い時期に全員が同じ診断に一律で分類されてしまうため）
    const memberCalculations: MemberCalculation[] = data.members.map((m) => {
      const autoDiagnosis = diagnoseMember(m, { teamInterviewRate: totals.interviewRate, reportPeriod: reportPeriodRange });
      // 診断コメントはdiagnosisNoteで上書き可能。ラベル・トーン（分類）は自動診断のまま維持し、文章のみ差し替える。
      const diagnosis: Diagnosis = m.diagnosisNote?.trim() ? { ...autoDiagnosis, comment: m.diagnosisNote } : autoDiagnosis;
      return {
        ...m,
        salesPeriod: getSalesPeriodInfo(m, reportPeriodRange),
        returnRate: selectedReturnRate * 100,
        baseCost: wonUnitPrice(m) * selectedReturnRate,
        grossProfit: wonUnitPrice(m) * (1 - selectedReturnRate) - m.supportFee,
        diagnosis,
        autoDiagnosisComment: autoDiagnosis.comment,
      };
    });

    const diagnosisGroups = groupDiagnoses(memberCalculations.map((m) => ({ name: m.name, diagnosis: m.diagnosis })));
    const counts = { totalProposals: totals.proposals, totalInterviews: totals.interviews, totalOffers: totals.offers };

    return {
      totals,
      profitData,
      memberCalculations,
      diagnosisGroups,
      actionPlan: buildActionPlan(diagnosisGroups),
      overallTrends: buildOverallTrends(counts, diagnosisGroups, totals.offerMembers),
      autoHeadline: buildAutoHeadline(counts),
      interviewEvaluation: evaluateAbove(totals.interviewRate, INTERVIEW_RATE_LOW_THRESHOLD, '非常に高い水準', '改善の余地あり'),
      offerEvaluation: evaluateAbove(totals.offerRate, OFFER_RATE_GOOD_THRESHOLD, '良好な水準', '重要課題'),
    };
  }, [data.members, selectedReturnRate, reportPeriodRange]);

  const prev = useMemo(
    () => (previous ? summarize(previous.data.members, selectedReturnRate) : null),
    [previous, selectedReturnRate]
  );

  const { totals } = calculatedData;
  const displayedHeadline = data.headline.trim() ? data.headline : calculatedData.autoHeadline;

  // 「今後の対策」は actionPlanText に「1項目＝1行」で保持している。
  // 表示側は空行を除外するが、編集側は空行もそのまま項目として扱う
  // （入力途中で本文を消した行が画面から消えてしまわないようにするため）。
  const displayedActionPlanItems = data.actionPlanText?.trim()
    ? data.actionPlanText.split('\n').map((s) => s.trim()).filter(Boolean)
    : calculatedData.actionPlan;
  const actionPlanEditItems = data.actionPlanText ? data.actionPlanText.split('\n') : calculatedData.actionPlan;

  // 「02 活動ファネルと収益性」の表示値。手修正（funnelOverride / profitOverride）があればそれを優先する。
  const fo = data.funnelOverride ?? {};
  const funnel = {
    proposals: fo.proposals ?? totals.proposals,
    interviews: fo.interviews ?? totals.interviews,
    offers: fo.offers ?? totals.offers,
  };
  const funnelInterviewRate = funnel.proposals > 0 ? funnel.interviews / funnel.proposals : 0;
  const funnelOfferRate = funnel.interviews > 0 ? funnel.offers / funnel.interviews : 0;
  const autoInterviewEvaluation = evaluateAbove(funnelInterviewRate, INTERVIEW_RATE_LOW_THRESHOLD, '非常に高い水準', '改善の余地あり');
  const autoOfferEvaluation = evaluateAbove(funnelOfferRate, OFFER_RATE_GOOD_THRESHOLD, '良好な水準', '重要課題');
  const profitRows = calculatedData.profitData.map((p) => {
    const o = data.profitOverride?.rows?.[String(p.returnRate)] ?? {};
    const grossProfit = o.grossProfit ?? p.grossProfit;
    const costEffectiveness =
      o.costEffectiveness ?? (o.grossProfit !== undefined ? (grossProfit / COST_EFFECTIVENESS_BASELINE) * 100 : p.costEffectiveness);
    return { ...p, grossProfit, costEffectiveness };
  });
  const autoProfitNote = `実質粗利＝売上獲得金額×（1−還元率）−支援費合計（${yen(totals.supportFee)}）。費用対効果＝実質粗利÷35万円。`;
  const hasSection02Override = Boolean(data.funnelOverride || data.profitOverride);

  // 「03 全体の傾向」の表示値
  const trends: TrendItem[] = data.trendsOverride ?? calculatedData.overallTrends;

  // --- 編集ハンドラ ---
  const updateHeaderField = (
    patch: Partial<Pick<ReportSummaryData, 'clientName' | 'period' | 'headline' | 'actionPlanText' | 'providerName'>>
  ) => {
    setData((p) => ({ ...p, ...patch }));
  };

  // 項目単位の編集（1つの巨大なテキストエリアだと、どこが1項目なのか分からず編集しづらいため）。
  // 全項目が空になった場合は自動生成に戻す。
  const writeActionPlanItems = (items: string[]) => {
    // 1項目1行で保持するため、テキストエリア内で改行されても行が分裂しないよう空白に置き換える
    const normalized = items.map((s) => s.replace(/\r?\n/g, ' '));
    updateHeaderField({ actionPlanText: normalized.some((s) => s.trim()) ? normalized.join('\n') : '' });
  };
  const updateActionPlanItem = (index: number, value: string) =>
    writeActionPlanItems(actionPlanEditItems.map((s, i) => (i === index ? value : s)));
  const removeActionPlanItem = (index: number) => writeActionPlanItems(actionPlanEditItems.filter((_, i) => i !== index));
  const addActionPlanItem = () => writeActionPlanItems([...actionPlanEditItems, '']);

  const updateFunnel = (patch: Partial<FunnelOverride>) =>
    setData((p) => ({ ...p, funnelOverride: { ...p.funnelOverride, ...patch } }));
  const updateProfitRow = (returnRate: number, patch: { grossProfit?: number; costEffectiveness?: number }) =>
    setData((p) => {
      const rows = p.profitOverride?.rows ?? {};
      const key = String(returnRate);
      return { ...p, profitOverride: { ...p.profitOverride, rows: { ...rows, [key]: { ...rows[key], ...patch } } } };
    });
  const updateProfitNote = (note: string) => setData((p) => ({ ...p, profitOverride: { ...p.profitOverride, note } }));
  const resetSection02 = () => setData((p) => ({ ...p, funnelOverride: undefined, profitOverride: undefined }));

  const writeTrends = (items: TrendItem[]) => setData((p) => ({ ...p, trendsOverride: items }));
  const updateTrend = (index: number, patch: Partial<TrendItem>) =>
    writeTrends(trends.map((t, i) => (i === index ? { ...t, ...patch } : t)));
  const removeTrend = (index: number) => writeTrends(trends.filter((_, i) => i !== index));
  const addTrend = () => writeTrends([...trends, { tone: 'neutral', title: '', detail: '' }]);
  const resetSection03 = () => setData((p) => ({ ...p, actionPlanText: '', trendsOverride: undefined }));

  const updateMember = (id: string, patch: Partial<MemberData>) => {
    setData((p) => ({ ...p, members: p.members.map((m) => (m.id === id ? { ...m, ...patch } : m)) }));
  };
  const removeMember = (id: string) => {
    const m = data.members.find((x) => x.id === id);
    if (!window.confirm(`「${m?.name || 'この要員'}」をレポートから削除しますか？`)) return;
    setData((p) => ({ ...p, members: p.members.filter((x) => x.id !== id) }));
  };
  const addMember = () => {
    setData((p) => ({ ...p, members: [...p.members, createEmptyMember(p.members.length + 1)] }));
  };

  const applyImportResult = (result: CsvImportResult) => {
    setImportErrors(result.errors);
    setShowImport(false);
    setData((p) => ({
      ...p,
      members: result.members,
      // すでに入力済みの顧客名・期間は上書きしない
      clientName: p.clientName.trim() ? p.clientName : (result.clientName ?? p.clientName),
      period: p.period.trim() ? p.period : (result.period ?? p.period),
    }));
  };

  const handleReset = () => {
    if (!window.confirm('編集内容を破棄してサンプルデータに戻しますか？')) return;
    setData(sampleReportData);
    setImportErrors([]);
    onResetToSample?.();
  };

  const handleDownloadPdf = () => {
    // 編集中に印刷すると入力欄がそのまま印刷されてしまうため、
    // 印刷前に必ず編集モードを終了し、整形済みの表示に切り替えてから印刷する。
    if (isEditing) {
      setIsEditing(false);
      requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
    } else {
      window.print();
    }
  };

  const hasMembers = calculatedData.memberCalculations.length > 0;
  const returnRateLabel = `${Math.round(selectedReturnRate * 100)}%還元`;
  const issuedAt = new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' });

  const numInput = 'field num h-8 px-2 text-right';

  return (
    <div className={`min-h-screen ${sectionPerPage ? 'section-per-page' : ''}`}>
      {/* ---- 操作バー（印刷しない） ---- */}
      <AppHeader
        left={
          <div className="flex min-w-0 items-center gap-3">
            {onBackToUpload && (
              <button type="button" onClick={onBackToUpload} className="btn btn-ghost btn-sm -ml-2">
                <Icon name="arrowLeft" size={15} />
                企業一覧
              </button>
            )}
            <span className="h-5 w-px bg-line" />
            <div className="min-w-0 leading-tight">
              <p className="truncate text-[13px] font-bold">{data.clientName.trim() || '顧客名未設定'}</p>
              <p className="num truncate text-[11px] text-slate-500">{data.period.trim() || '期間未設定'}</p>
            </div>
          </div>
        }
      >
        <div className="hidden min-w-0 md:flex">
          <SaveIndicator status={saveStatus} />
        </div>
        <div className="hidden items-center gap-2 lg:flex">
          <span className="text-[11px] font-bold text-slate-500">還元率</span>
          <SegmentedControl
            label="還元率"
            value={selectedReturnRate}
            onChange={setSelectedReturnRate}
            options={RETURN_RATE_OPTIONS.map((r) => ({ value: r, label: `${r * 100}%` }))}
          />
        </div>
        <span className="mx-1 hidden h-5 w-px bg-line lg:block" />
        <button
          type="button"
          onClick={() => setIsEditing((v) => !v)}
          className={`btn btn-sm ${isEditing ? 'btn-accent' : 'btn-outline'}`}
        >
          <Icon name={isEditing ? 'check' : 'edit'} size={14} />
          {isEditing ? '編集を終える' : '編集する'}
        </button>
        <button type="button" onClick={handleDownloadPdf} className="btn btn-primary btn-sm">
          <Icon name="printer" size={14} />
          PDFで保存
        </button>
      </AppHeader>

      {/* ---- 案内帯（印刷しない） ---- */}
      {(isEditing || isSample || importErrors.length > 0) && (
        <div className="border-b border-line bg-white print:hidden">
          <div className="mx-auto max-w-[1080px] space-y-3 px-5 py-3">
            {isSample && !isEditing && (
              <p className="flex items-center gap-2 text-xs text-slate-600">
                <Icon name="sparkle" size={14} className="text-brand-600" />
                サンプルデータを表示しています。編集しても保存されません。
              </p>
            )}
            {isEditing && (
              <div className="flex flex-wrap items-center gap-3">
                <p className="flex flex-1 items-center gap-2 text-xs font-semibold text-brand-800">
                  <Icon name="edit" size={14} />
                  編集モード：書類上の文章や数字を直接書き換えられます。
                  {onDataChange ? '変更は自動で保存されます。' : 'サンプルのため保存はされません。'}
                </p>
                <button type="button" onClick={() => setShowImport((v) => !v)} className="btn btn-outline btn-sm">
                  <Icon name={showImport ? 'x' : 'upload'} size={14} />
                  {showImport ? '閉じる' : 'CSV/Excelで要員を置き換える'}
                </button>
                {!onDataChange && (
                  <button type="button" onClick={handleReset} className="btn btn-danger-ghost btn-sm">
                    サンプルデータに戻す
                  </button>
                )}
              </div>
            )}
            {isEditing && showImport && <FileImportPanel onImported={applyImportResult} />}
            {importErrors.length > 0 && (
              <div className="space-y-1 rounded-md bg-red-50 p-3 text-xs text-red-800">
                <p className="font-bold">ファイル読み込みで一部の行をスキップしました：</p>
                {importErrors.map((err) => (
                  <p key={err}>・{err}</p>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="px-5 py-10 print:p-0">
        <article className="mx-auto max-w-[1080px] rounded-xl border border-line bg-white px-6 py-10 md:px-10 xl:px-14 xl:py-14 shadow-[0_1px_2px_rgba(14,27,44,0.04),0_12px_32px_-16px_rgba(14,27,44,0.18)] print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
          {/* ---- 表紙（印刷時のみ） ---- */}
          <div className="print-cover relative hidden print:flex print:min-h-[268mm] print:break-after-page print:flex-col">
            <div className="absolute inset-y-0 left-0 w-2 bg-brand-500" />
            <div className="flex flex-1 flex-col pl-12">
              <img src={providerLogoUrl} alt="Neighbor Engineers" className="mt-4 h-20 w-auto self-start" />
              <div className="mt-[70mm]">
                <p className="text-[12px] font-bold tracking-[0.3em] text-brand-700">SSP（SES）ACTIVITY REPORT</p>
                <p className="mt-6 text-[34px] font-bold leading-tight">{formatClientName(data.clientName)}</p>
                <p className="mt-4 text-lg font-medium text-ink-soft">SSP（SES）活動レポート</p>
                <div className="mt-10 h-px w-24 bg-ink" />
                <p className="num mt-6 text-base font-semibold">対象期間　{data.period || '未設定'}</p>
              </div>
              <div className="mt-auto space-y-1 pb-4 text-sm text-ink-soft">
                {data.providerName?.trim() && <p className="font-bold text-ink">{data.providerName}</p>}
                <p>発行日　{issuedAt}</p>
              </div>
            </div>
          </div>

          {/* ---- 書類の見出し ---- */}
          <header className="flex items-start justify-between gap-10 border-b border-line pb-10 print:pb-4">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold tracking-[0.25em] text-brand-700">SSP（SES）ACTIVITY REPORT</p>
              {isEditing ? (
                <input
                  aria-label="顧客名"
                  className="field mt-3 h-12 max-w-xl text-2xl font-bold"
                  value={data.clientName}
                  placeholder="顧客名"
                  onChange={(e) => updateHeaderField({ clientName: e.target.value })}
                />
              ) : (
                <h1 className="mt-3 text-[30px] font-bold leading-tight print:mt-1 print:text-2xl">{formatClientName(data.clientName)}</h1>
              )}
              <dl className="mt-5 flex flex-wrap gap-x-10 gap-y-3 text-sm print:mt-3">
                <div>
                  <dt className="label">対象期間</dt>
                  <dd className="mt-1 font-semibold">
                    {isEditing ? (
                      <input
                        aria-label="対象期間"
                        className="field num h-8 w-60"
                        value={data.period}
                        onChange={(e) => updateHeaderField({ period: e.target.value })}
                      />
                    ) : (
                      <span className="num">{data.period || '未設定'}</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="label">対象要員</dt>
                  <dd className="mt-1 font-semibold">
                    <span className="num">{totals.memberCount}</span>名
                  </dd>
                </div>
                <div>
                  <dt className="label">作成</dt>
                  <dd className="mt-1 font-semibold">
                    {isEditing ? (
                      <input
                        aria-label="作成会社名"
                        className="field h-8 w-56"
                        placeholder="例）株式会社◯◯"
                        value={data.providerName ?? ''}
                        onChange={(e) => updateHeaderField({ providerName: e.target.value })}
                      />
                    ) : (
                      data.providerName?.trim() || 'Neighbor Engineers'
                    )}
                  </dd>
                </div>
              </dl>
            </div>
            <img src={providerLogoUrl} alt="Neighbor Engineers" className="h-16 w-auto shrink-0 print:h-12" />
          </header>

          {/* ---- 01 サマリー ---- */}
          <DocSection
            no="01"
            title="サマリー"
            className="!mt-10 print:!mt-6"
            action={isEditing && data.headline.trim() ? <ResetToAuto onClick={() => updateHeaderField({ headline: '' })} /> : undefined}
          >
            {isEditing ? (
              <textarea
                aria-label="サマリー"
                className="field text-[15px]"
                rows={3}
                value={data.headline.trim() ? data.headline : calculatedData.autoHeadline}
                onChange={(e) => updateHeaderField({ headline: e.target.value })}
              />
            ) : (
              <p className="border-l-[3px] border-brand-500 pl-5 text-[15px] font-medium leading-8 print:leading-7">{displayedHeadline}</p>
            )}

            <div className="mt-8 grid grid-cols-2 border-y border-line md:grid-cols-4 print:mt-5 print:grid-cols-4">
              {[
                {
                  label: '売上獲得金額',
                  note: 'オファー単価の合計',
                  value: yen(totals.revenue),
                  delta: <Delta current={totals.revenue} previous={prev?.revenue} kind="yen" />,
                  strong: true,
                },
                {
                  label: '実質粗利',
                  note: `${returnRateLabel}・支援費控除後`,
                  value: yen(totals.grossProfit),
                  delta: <Delta current={totals.grossProfit} previous={prev?.grossProfit} kind="yen" />,
                },
                {
                  label: 'オファー獲得',
                  note: `${totals.memberCount}名中 ${totals.offerMembers}名`,
                  value: (
                    <>
                      {totals.offers}
                      <span className="ml-1 text-sm font-semibold text-slate-500">件</span>
                    </>
                  ),
                  delta: <Delta current={totals.offers} previous={prev?.offers} kind="count" unit="件" />,
                },
                {
                  label: '獲得平均単価',
                  note: 'オファー獲得者の平均',
                  value: yen(totals.averageWon),
                  delta: <Delta current={totals.averageWon} previous={prev?.averageWon} kind="yen" />,
                },
              ].map((kpi, i) => (
                <div
                  key={kpi.label}
                  className={`px-5 py-6 print:py-3 ${i > 0 ? 'md:border-l print:border-l' : ''} ${i % 2 === 1 ? 'border-l md:border-l' : ''} ${i >= 2 ? 'border-t md:border-t-0 print:border-t-0' : ''} border-line`}
                >
                  <p className="text-xs font-bold">{kpi.label}</p>
                  <p className="text-[11px] text-slate-500">{kpi.note}</p>
                  <p className={`num mt-3 font-bold tracking-tight ${kpi.strong ? 'text-[28px] text-brand-700' : 'text-2xl'} print:text-xl`}>
                    {kpi.value}
                  </p>
                  {prev && <div className="mt-2 h-5">{kpi.delta}</div>}
                </div>
              ))}
            </div>
            {previous && (
              <p className="mt-3 text-[11px] text-slate-500">
                前回比は、前回のレポート（<span className="num">{previous.period || '期間未設定'}</span>）との差です。
              </p>
            )}
          </DocSection>

          {/* ---- 02 活動ファネルと収益性 ---- */}
          <DocSection
            no="02"
            title="活動ファネルと収益性"
            action={isEditing && hasSection02Override ? <ResetToAuto onClick={resetSection02} /> : undefined}
          >
            {isEditing && hasMembers && (
              <p className="-mt-2 mb-5 text-[11px] text-slate-500 print:hidden">
                この欄の数字と文言は直接書き換えられます。書き換えた内容はこの欄の表示だけに反映され、サマリーや要員別の詳細の数字は変わりません。
              </p>
            )}
            {hasMembers ? (
              <div className="grid gap-12 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] print:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] print:gap-8">
                {/* ファネル */}
                <div>
                  <p className="label">提案からオファーまで</p>
                  <div className="mt-4">
                    {[
                      { key: 'proposals' as const, label: '提案', value: funnel.proposals, width: funnel.proposals > 0 ? 100 : 0, color: 'bg-ink' },
                      {
                        key: 'interviews' as const,
                        label: '面談',
                        value: funnel.interviews,
                        width: funnel.proposals > 0 ? Math.min(100, (funnel.interviews / funnel.proposals) * 100) : 0,
                        color: 'bg-brand-600',
                        conversion: {
                          label: '面談移行率',
                          rateKey: 'interviewRateText' as const,
                          labelKey: 'interviewLabel' as const,
                          value: fo.interviewRateText ?? rate(funnel.interviews, funnel.proposals),
                          tone: autoInterviewEvaluation.tone,
                          tag: fo.interviewLabel ?? autoInterviewEvaluation.label,
                          delta: <Delta current={totals.interviewRate} previous={prev?.interviewRate} kind="pt" />,
                        },
                      },
                      {
                        key: 'offers' as const,
                        label: 'オファー',
                        value: funnel.offers,
                        width: funnel.proposals > 0 ? Math.max(Math.min(100, (funnel.offers / funnel.proposals) * 100), funnel.offers > 0 ? 3 : 0) : 0,
                        color: 'bg-brand-500',
                        conversion: {
                          label: 'オファー獲得率',
                          rateKey: 'offerRateText' as const,
                          labelKey: 'offerLabel' as const,
                          value: fo.offerRateText ?? rate(funnel.offers, funnel.interviews),
                          tone: autoOfferEvaluation.tone,
                          tag: fo.offerLabel ?? autoOfferEvaluation.label,
                          delta: <Delta current={totals.offerRate} previous={prev?.offerRate} kind="pt" />,
                        },
                      },
                    ].map((stage) => (
                      <div key={stage.label}>
                        {stage.conversion && (
                          <div className="flex flex-wrap items-center gap-2 py-3 pl-[72px] text-xs print:py-1.5">
                            <span className="text-slate-400">↓</span>
                            <span className="text-slate-500">{stage.conversion.label}</span>
                            {isEditing ? (
                              <>
                                <input
                                  aria-label={stage.conversion.label}
                                  className="field num h-7 w-20 text-sm font-bold"
                                  value={stage.conversion.value}
                                  onChange={(e) => updateFunnel({ [stage.conversion.rateKey]: e.target.value })}
                                />
                                <input
                                  aria-label={`${stage.conversion.label}の評価`}
                                  className="field h-7 w-36 text-[11px] font-bold"
                                  placeholder="評価（空欄で非表示）"
                                  value={stage.conversion.tag}
                                  onChange={(e) => updateFunnel({ [stage.conversion.labelKey]: e.target.value })}
                                />
                              </>
                            ) : (
                              <>
                                <span className="num text-sm font-bold">{stage.conversion.value}</span>
                                {stage.conversion.tag.trim() && <Tag tone={stage.conversion.tone}>{stage.conversion.tag}</Tag>}
                              </>
                            )}
                            {!data.funnelOverride && stage.conversion.delta}
                          </div>
                        )}
                        <div className="flex items-center gap-4">
                          <span className="w-14 shrink-0 text-right text-xs font-bold text-ink-soft">{stage.label}</span>
                          <div className="h-3 flex-1 overflow-hidden rounded-sm bg-slate-100">
                            <div className={`h-full rounded-sm ${stage.color}`} style={{ width: `${stage.width}%` }} />
                          </div>
                          {isEditing ? (
                            <span className="flex w-24 shrink-0 items-center justify-end gap-1">
                              <input
                                type="number"
                                min={0}
                                aria-label={`${stage.label}件数`}
                                className="field num h-8 w-16 text-right font-bold"
                                value={stage.value}
                                onChange={(e) => updateFunnel({ [stage.key]: Number(e.target.value) || 0 })}
                              />
                              <span className="text-xs font-semibold text-slate-500">件</span>
                            </span>
                          ) : (
                            <span className="num w-16 shrink-0 text-right text-xl font-bold">
                              {stage.value}
                              <span className="ml-0.5 text-xs font-semibold text-slate-500">件</span>
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 還元率別シミュレーション */}
                <div>
                  <p className="label">還元率別の実質粗利と費用対効果</p>
                  <table className="mt-4 w-full text-sm">
                    <thead>
                      <tr className="border-b border-ink text-[11px] font-bold text-slate-500">
                        <th className="py-2 text-left font-bold">還元率</th>
                        <th className="py-2 text-right font-bold">実質粗利</th>
                        <th className="py-2 text-right font-bold">費用対効果</th>
                      </tr>
                    </thead>
                    <tbody>
                      {profitRows.map((p) => {
                        const active = Math.round(p.returnRate) === Math.round(selectedReturnRate * 100);
                        return (
                          <tr key={p.returnRate} className={`border-b border-line ${active ? 'bg-brand-50' : ''}`}>
                            <td className="py-3 pl-2 font-semibold print:py-1.5">
                              <span className="num">{p.returnRate}%</span>還元
                              {active && <span className="ml-2 text-[10px] font-bold text-brand-700 print:hidden">表示中</span>}
                            </td>
                            {isEditing ? (
                              <>
                                <td className="py-2 text-right">
                                  <input
                                    type="number"
                                    aria-label={`${p.returnRate}%還元の実質粗利`}
                                    className="field num h-8 w-32 text-right"
                                    value={Math.round(p.grossProfit)}
                                    onChange={(e) => updateProfitRow(p.returnRate, { grossProfit: Number(e.target.value) || 0 })}
                                  />
                                </td>
                                <td className="py-2 pr-2 text-right">
                                  <span className="inline-flex items-center gap-1">
                                    <input
                                      type="number"
                                      aria-label={`${p.returnRate}%還元の費用対効果`}
                                      className="field num h-8 w-20 text-right"
                                      value={Math.round(p.costEffectiveness)}
                                      onChange={(e) => updateProfitRow(p.returnRate, { costEffectiveness: Number(e.target.value) || 0 })}
                                    />
                                    <span className="text-xs text-slate-500">%</span>
                                  </span>
                                </td>
                              </>
                            ) : (
                              <>
                                <td className={`num py-3 text-right font-semibold print:py-1.5 ${p.grossProfit < 0 ? 'text-slate-400' : ''}`}>{yen(p.grossProfit)}</td>
                                <td className="num py-3 pr-2 text-right text-base font-bold text-brand-700 print:py-1.5">{p.costEffectiveness.toFixed(0)}%</td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {isEditing ? (
                    <textarea
                      aria-label="還元率表の注記"
                      className="field mt-3 text-[11px] leading-relaxed"
                      rows={2}
                      value={data.profitOverride?.note ?? autoProfitNote}
                      onChange={(e) => updateProfitNote(e.target.value)}
                    />
                  ) : (
                    (data.profitOverride?.note ?? autoProfitNote).trim() && (
                      <p className="mt-3 whitespace-pre-line text-[11px] leading-relaxed text-slate-500">{data.profitOverride?.note ?? autoProfitNote}</p>
                    )
                  )}
                </div>
              </div>
            ) : (
              <p className="rounded-md border border-dashed border-line py-10 text-center text-sm text-slate-400">要員データがありません</p>
            )}
          </DocSection>

          {/* ---- 03 全体の傾向と対策 ---- */}
          <DocSection
            no="03"
            title="全体の傾向と対策"
            className="print:break-inside-avoid"
            action={isEditing && (data.actionPlanText?.trim() || data.trendsOverride) ? <ResetToAuto onClick={resetSection03} /> : undefined}
          >
            {hasMembers ? (
              <div className="grid gap-12 md:grid-cols-2 print:grid-cols-2 print:gap-8">
                <div>
                  <p className="label">全体の傾向</p>
                  {isEditing ? (
                    <div className="mt-4 space-y-4">
                      {trends.map((trend, idx) => (
                        <div key={idx} className="flex items-start gap-3">
                          <div className="mt-2 flex shrink-0 flex-col gap-1.5" role="radiogroup" aria-label="色">
                            {TREND_TONES.map((t) => (
                              <button
                                key={t.tone}
                                type="button"
                                role="radio"
                                aria-checked={trend.tone === t.tone}
                                aria-label={t.label}
                                title={t.label}
                                onClick={() => updateTrend(idx, { tone: t.tone })}
                                className={`h-3 w-3 rounded-full ${toneDotClass(t.tone)} ${trend.tone === t.tone ? 'ring-2 ring-ink ring-offset-1' : 'opacity-40 hover:opacity-100'}`}
                              />
                            ))}
                          </div>
                          <div className="flex-1 space-y-2">
                            <input
                              aria-label="傾向の見出し"
                              className="field h-9 text-sm font-bold"
                              placeholder="見出し（例：面談移行率 60.9%）"
                              value={trend.title}
                              onChange={(e) => updateTrend(idx, { title: e.target.value })}
                            />
                            <textarea
                              aria-label="傾向の本文"
                              className="field text-[13px]"
                              rows={2}
                              placeholder="本文"
                              value={trend.detail}
                              onChange={(e) => updateTrend(idx, { detail: e.target.value })}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => removeTrend(idx)}
                            aria-label="この傾向を削除"
                            className="btn btn-ghost btn-sm mt-1 px-2 text-slate-400 hover:text-red-700"
                          >
                            <Icon name="x" size={14} />
                          </button>
                        </div>
                      ))}
                      <button type="button" onClick={addTrend} className="btn btn-ghost btn-sm ml-6 text-brand-700">
                        <Icon name="plus" size={14} />
                        傾向を追加
                      </button>
                    </div>
                  ) : (
                    <ul className="mt-2 divide-y divide-line">
                      {trends
                        .filter((t) => t.title.trim() || t.detail.trim())
                        .map((trend, idx) => (
                          <li key={`${idx}-${trend.title}`} className="flex gap-3 py-4 print:break-inside-avoid print:py-2">
                            <span className={`mt-[7px] h-2 w-2 shrink-0 rounded-full ${toneDotClass(trend.tone)}`} />
                            <div>
                              <p className="text-sm font-bold">{trend.title}</p>
                              <p className="mt-1 whitespace-pre-line text-[13px] leading-relaxed text-ink-soft">{trend.detail}</p>
                            </div>
                          </li>
                        ))}
                    </ul>
                  )}
                </div>
                <div>
                  <p className="label">今後の対策</p>
                  {isEditing ? (
                    <div className="mt-4 space-y-3">
                      {/* 1項目ごとにテキストエリアを分ける。番号は表示側と同じ順序で振られる。 */}
                      {actionPlanEditItems.map((action, idx) => (
                        <div key={idx} className="flex items-start gap-3">
                          <span className="num mt-2 w-6 shrink-0 text-sm font-bold text-brand-600">{String(idx + 1).padStart(2, '0')}</span>
                          <textarea
                            className="field flex-1 text-[13px]"
                            rows={3}
                            placeholder="対策を入力"
                            value={action}
                            onChange={(e) => updateActionPlanItem(idx, e.target.value)}
                          />
                          <button
                            type="button"
                            onClick={() => removeActionPlanItem(idx)}
                            aria-label="この対策を削除"
                            className="btn btn-ghost btn-sm mt-1 px-2 text-slate-400 hover:text-red-700"
                          >
                            <Icon name="x" size={14} />
                          </button>
                        </div>
                      ))}
                      <button type="button" onClick={addActionPlanItem} className="btn btn-ghost btn-sm ml-7 text-brand-700">
                        <Icon name="plus" size={14} />
                        対策を追加
                      </button>
                    </div>
                  ) : (
                    <ol className="mt-2 divide-y divide-line">
                      {displayedActionPlanItems.map((action, idx) => {
                        // 「見出し：本文」の形なら見出しを太字にする
                        const [head, ...rest] = action.split('：');
                        const body = rest.join('：');
                        return (
                          <li key={`${idx}-${action}`} className="flex gap-4 py-4 print:break-inside-avoid print:py-2">
                            <span className="num w-6 shrink-0 text-sm font-bold text-brand-600">{String(idx + 1).padStart(2, '0')}</span>
                            <p className="text-[13px] leading-relaxed text-ink-soft">
                              {body ? (
                                <>
                                  <span className="block text-sm font-bold text-ink">{head}</span>
                                  {body}
                                </>
                              ) : (
                                action
                              )}
                            </p>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
              </div>
            ) : (
              <p className="rounded-md border border-dashed border-line py-10 text-center text-sm text-slate-400">要員データがありません</p>
            )}
          </DocSection>

          {/* ---- 04 要員別の詳細 ---- */}
          <DocSection no="04" title="要員別の詳細" className="print-section">
            {!hasMembers ? (
              <div className="rounded-md border border-dashed border-line py-10 text-center text-slate-400">
                <p className="font-semibold">要員データがありません</p>
                <p className="mt-1 text-sm">「編集する」から要員を追加してください。</p>
              </div>
            ) : (
              <>
                {/* 画面表示用。数値は1行目にまとめ、文章（コメント・対策・理由）は2行目に全幅で表示する */}
                <div className="-mx-2 overflow-x-auto print:hidden">
                  <table className="w-full min-w-[900px] text-sm">
                    <thead>
                      <tr className="whitespace-nowrap border-b border-ink text-[11px] font-bold text-slate-500">
                        <th className="w-8 px-2 py-2.5 text-left font-bold">#</th>
                        <th className="px-2 py-2.5 text-left font-bold">要員・営業期間</th>
                        <th className="px-2 py-2.5 text-right font-bold">提案</th>
                        <th className="px-2 py-2.5 text-right font-bold">面談（移行率）</th>
                        <th className="px-2 py-2.5 text-right font-bold">オファー</th>
                        <th className="px-2 py-2.5 text-right font-bold">提案単価</th>
                        <th className="px-2 py-2.5 text-right font-bold">オファー単価</th>
                        <th className="px-2 py-2.5 text-right font-bold">支援費</th>
                        <th className="px-2 py-2.5 text-right font-bold">
                          実質粗利
                          <span className="block text-[10px] font-medium">{returnRateLabel}</span>
                        </th>
                        {isEditing && <th className="w-10" />}
                      </tr>
                    </thead>
                    {calculatedData.memberCalculations.map((m, idx) => {
                      const actionText = m.actionNote?.trim() ? m.actionNote : getMemberActionText(m.diagnosis.label);
                      return (
                        <tbody key={m.id} className="border-b border-line">
                          <tr className="align-top">
                            <td className="num px-2 pb-2 pt-5 text-xs text-slate-400">{String(idx + 1).padStart(2, '0')}</td>
                            <td className="px-2 pb-2 pt-4">
                              {isEditing ? (
                                <div className="flex flex-col gap-1.5">
                                  <input
                                    aria-label="要員名"
                                    className="field h-8 w-36 font-semibold"
                                    value={m.name}
                                    onChange={(e) => updateMember(m.id, { name: e.target.value })}
                                  />
                                  <input
                                    type="date"
                                    aria-label="営業開始日"
                                    className="field h-8 w-36 text-xs"
                                    value={m.salesStartDate ?? ''}
                                    onChange={(e) => updateMember(m.id, { salesStartDate: e.target.value || undefined })}
                                  />
                                  <input
                                    type="date"
                                    aria-label="営業終了日（空欄なら期間末まで継続）"
                                    className="field h-8 w-36 text-xs"
                                    value={m.salesEndDate ?? ''}
                                    onChange={(e) => updateMember(m.id, { salesEndDate: e.target.value || undefined })}
                                  />
                                </div>
                              ) : (
                                <>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="whitespace-nowrap font-bold">{m.name}</span>
                                    <Tag tone={m.diagnosis.tone}>{m.diagnosis.label}</Tag>
                                  </div>
                                  {/* 途中終了した要員は提案数が少なくなるため、営業日数を明示する */}
                                  <span className="num mt-1 block whitespace-nowrap text-xs text-slate-500">
                                    {m.salesPeriod ? `${m.salesPeriod.label}（${m.salesPeriod.days}日間）` : '営業期間 未入力'}
                                  </span>
                                </>
                              )}
                            </td>
                            <td className="num px-2 pb-2 pt-4 text-right">
                              {isEditing ? (
                                <input type="number" aria-label="提案" className={`${numInput} w-16`} value={m.proposals} onChange={(e) => updateMember(m.id, { proposals: Number(e.target.value) })} />
                              ) : (
                                m.proposals
                              )}
                            </td>
                            <td className="num whitespace-nowrap px-2 pb-2 pt-4 text-right">
                              {isEditing ? (
                                <input type="number" aria-label="面談" className={`${numInput} w-16`} value={m.interviews} onChange={(e) => updateMember(m.id, { interviews: Number(e.target.value) })} />
                              ) : (
                                <>
                                  {m.interviews}
                                  <span className="ml-1 text-xs text-slate-400">（{rate(m.interviews, m.proposals)}）</span>
                                </>
                              )}
                            </td>
                            <td className="num px-2 pb-2 pt-4 text-right font-bold">
                              {isEditing ? (
                                <input type="number" aria-label="オファー" className={`${numInput} w-16`} value={m.offers} onChange={(e) => updateMember(m.id, { offers: Number(e.target.value) })} />
                              ) : (
                                m.offers
                              )}
                            </td>
                            <td className="num whitespace-nowrap px-2 pb-2 pt-4 text-right text-slate-500">
                              {isEditing ? (
                                <input
                                  type="number"
                                  aria-label="提案単価"
                                  className={`${numInput} w-28`}
                                  placeholder="任意"
                                  value={m.proposalUnitPrice ?? ''}
                                  onChange={(e) => updateMember(m.id, { proposalUnitPrice: e.target.value === '' ? undefined : Number(e.target.value) })}
                                />
                              ) : m.proposalUnitPrice !== undefined ? (
                                yen(m.proposalUnitPrice)
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="num whitespace-nowrap px-2 pb-2 pt-4 text-right font-bold">
                              {isEditing ? (
                                <input type="number" aria-label="オファー単価" className={`${numInput} w-28`} value={m.unitPrice} onChange={(e) => updateMember(m.id, { unitPrice: Number(e.target.value) })} />
                              ) : m.offers > 0 ? (
                                yen(m.unitPrice)
                              ) : (
                                <span className="font-normal text-slate-400">—</span>
                              )}
                            </td>
                            <td className="num whitespace-nowrap px-2 pb-2 pt-4 text-right">
                              {isEditing ? (
                                <input type="number" aria-label="支援費" className={`${numInput} w-24`} value={m.supportFee} onChange={(e) => updateMember(m.id, { supportFee: Number(e.target.value) })} />
                              ) : (
                                yen(m.supportFee)
                              )}
                            </td>
                            <td className={`num whitespace-nowrap px-2 pb-2 pt-4 text-right font-bold ${m.grossProfit < 0 ? 'text-slate-400' : 'text-brand-700'}`}>
                              {yen(m.grossProfit)}
                            </td>
                            {isEditing && (
                              <td className="px-2 pb-2 pt-4 text-right">
                                <button
                                  type="button"
                                  onClick={() => removeMember(m.id)}
                                  aria-label={`${m.name}を削除`}
                                  className="btn btn-ghost btn-sm px-2 text-slate-400 hover:text-red-700"
                                >
                                  <Icon name="trash" size={14} />
                                </button>
                              </td>
                            )}
                          </tr>
                          <tr>
                            <td />
                            <td colSpan={isEditing ? 9 : 8} className="px-2 pb-5 pt-2">
                              <div className="grid gap-6 md:grid-cols-2">
                                <div>
                                  <p className="label">コメント</p>
                                  {isEditing ? (
                                    <textarea
                                      aria-label={`${m.name}のコメント`}
                                      className="field mt-1.5 text-xs"
                                      rows={4}
                                      value={m.diagnosisNote?.trim() ? m.diagnosisNote : m.autoDiagnosisComment}
                                      onChange={(e) => updateMember(m.id, { diagnosisNote: e.target.value })}
                                    />
                                  ) : (
                                    <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">{m.diagnosis.comment}</p>
                                  )}
                                </div>
                                <div>
                                  <p className="label">今後の対策</p>
                                  {isEditing ? (
                                    <textarea
                                      aria-label={`${m.name}の今後の対策`}
                                      className="field mt-1.5 text-xs"
                                      rows={4}
                                      value={actionText}
                                      onChange={(e) => updateMember(m.id, { actionNote: e.target.value })}
                                    />
                                  ) : (
                                    <p className="mt-1.5 whitespace-pre-line text-[13px] leading-relaxed text-ink-soft">{actionText}</p>
                                  )}
                                </div>
                              </div>
                              {isEditing ? (
                                <div className="mt-4 grid gap-6 md:grid-cols-2">
                                  <label className="block">
                                    <span className="label">営業終了理由</span>
                                    <input
                                      className="field mt-1.5 h-8 text-xs"
                                      placeholder="任意（例：条件不一致）"
                                      value={m.closeReason ?? ''}
                                      onChange={(e) => updateMember(m.id, { closeReason: e.target.value })}
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="label">提案が伸びない要因</span>
                                    <input
                                      className="field mt-1.5 h-8 text-xs"
                                      placeholder="任意（例：想定単価に合う案件が少ない）"
                                      value={m.proposalReason ?? ''}
                                      onChange={(e) => updateMember(m.id, { proposalReason: e.target.value })}
                                    />
                                  </label>
                                </div>
                              ) : (
                                (m.closeReason?.trim() || m.proposalReason?.trim()) && (
                                  <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-1 text-xs">
                                    {m.closeReason?.trim() && (
                                      <div className="flex gap-2">
                                        <dt className="font-bold text-slate-500">営業終了理由</dt>
                                        <dd>{m.closeReason}</dd>
                                      </div>
                                    )}
                                    {m.proposalReason?.trim() && (
                                      <div className="flex gap-2">
                                        <dt className="font-bold text-slate-500">提案が伸びない要因</dt>
                                        <dd>{m.proposalReason}</dd>
                                      </div>
                                    )}
                                  </dl>
                                )
                              )}
                            </td>
                          </tr>
                        </tbody>
                      );
                    })}
                  </table>
                  {isEditing && (
                    <button type="button" onClick={addMember} className="btn btn-ghost btn-sm mt-3 text-brand-700">
                      <Icon name="plus" size={14} />
                      要員を追加
                    </button>
                  )}
                </div>

                {/* 印刷用レイアウト（A4縦）。横長の表は用紙幅に収まらないため、要員1名ごとのブロックを縦に並べる */}
                <div className="hidden print:block">
                  {calculatedData.memberCalculations.map((m, idx) => (
                    <div key={m.id} className="border-b border-line py-4 print:break-inside-avoid">
                      <div className="flex items-baseline justify-between gap-3">
                        <div className="flex items-baseline gap-3">
                          <span className="num text-[10px] font-bold text-brand-600">{String(idx + 1).padStart(2, '0')}</span>
                          <span className="text-sm font-bold">{m.name}</span>
                          {m.salesPeriod && (
                            <span className="num text-[10px] text-slate-500">
                              営業 {m.salesPeriod.label}（{m.salesPeriod.days}日）
                            </span>
                          )}
                        </div>
                        <Tag tone={m.diagnosis.tone}>{m.diagnosis.label}</Tag>
                      </div>
                      <div className="mt-2 grid grid-cols-5 gap-2 rounded-md bg-slate-50 px-3 py-2 text-[10px]">
                        <div>
                          <p className="text-slate-500">提案 → 面談 → オファー</p>
                          <p className="num text-xs font-bold">
                            {m.proposals} → {m.interviews} → {m.offers}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-500">面談移行率</p>
                          <p className="num text-xs font-bold">{rate(m.interviews, m.proposals)}</p>
                        </div>
                        <div>
                          {/* オファー獲得者はオファー単価、未獲得者は提案単価を出す（単価欄が¥0のまま並ぶのを避ける） */}
                          <p className="text-slate-500">{m.offers > 0 ? 'オファー単価' : '提案単価'}</p>
                          <p className="num text-xs font-bold">
                            {m.offers > 0 ? yen(m.unitPrice) : m.proposalUnitPrice !== undefined ? yen(m.proposalUnitPrice) : '—'}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-500">支援費</p>
                          <p className="num text-xs font-bold">{yen(m.supportFee)}</p>
                        </div>
                        <div>
                          <p className="text-slate-500">実質粗利（{returnRateLabel}）</p>
                          <p className={`num text-xs font-bold ${m.grossProfit < 0 ? 'text-slate-500' : 'text-brand-700'}`}>{yen(m.grossProfit)}</p>
                        </div>
                      </div>
                      {(m.proposalReason || m.closeReason) && (
                        <p className="mt-2 text-[10px] text-slate-500">
                          {m.proposalReason && `提案が伸びない要因：${m.proposalReason}　`}
                          {m.closeReason && `営業終了理由：${m.closeReason}`}
                        </p>
                      )}
                      <div className="mt-2 grid grid-cols-2 gap-5">
                        <div>
                          <p className="text-[9px] font-bold text-slate-500">コメント</p>
                          <p className="mt-0.5 text-[10.5px] leading-relaxed text-ink-soft">{m.diagnosis.comment}</p>
                        </div>
                        <div>
                          <p className="text-[9px] font-bold text-slate-500">今後の対策</p>
                          <p className="mt-0.5 whitespace-pre-line text-[10.5px] leading-relaxed text-ink-soft">
                            {m.actionNote?.trim() ? m.actionNote : getMemberActionText(m.diagnosis.label)}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </DocSection>

          {/* ---- 書類の末尾 ---- */}
          <footer className="mt-16 flex items-center justify-between border-t border-line pt-5 text-[11px] text-slate-500 print:mt-10">
            <span>{data.providerName?.trim() || 'Neighbor Engineers'} ・ SSP（SES）活動レポート</span>
            <span className="num">発行日 {issuedAt}</span>
          </footer>
        </article>

        {/* 印刷設定（印刷しない） */}
        <div className="mx-auto mt-6 flex max-w-[1080px] flex-wrap items-center justify-between gap-4 print:hidden">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={sectionPerPage}
              onChange={(e) => setSectionPerPage(e.target.checked)}
              className="h-4 w-4 accent-[#0088c7]"
            />
            PDFでは「要員別の詳細」を新しいページから始める（印刷して配布する場合におすすめ）
          </label>
          <button type="button" onClick={handleDownloadPdf} className="btn btn-primary">
            <Icon name="printer" size={15} />
            PDFで保存
          </button>
        </div>
      </div>
    </div>
  );
};

export default PerformanceReport;
