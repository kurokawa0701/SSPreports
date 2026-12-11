// PerformanceReport.tsx
import { useEffect, useMemo, useRef, useState } from 'react';
// レポート作成元（自社）のロゴ。顧客企業によらず、どのレポートでも同じロゴを表示する。
import providerLogoUrl from './assets/neighbor-engineers-logo.png';
import type { ChangeEvent, DragEvent } from 'react';
import type {
  Diagnosis,
  MemberCalculation,
  MemberData,
  ProfitScenario,
  ReportSummaryData,
  ReturnRateOption,
} from './types';
import {
  INTERVIEW_RATE_LOW_THRESHOLD,
  OFFER_RATE_GOOD_THRESHOLD,
  buildActionPlan,
  buildOverallTrends,
  buildAutoHeadline,
  buildOverallDiagnosisSummary,
  diagnoseMember,
  evaluateAbove,
  getMemberActionText,
  groupDiagnoses,
  toneBadgeClasses,
  toneCardClasses,
} from './diagnostics';
import { getSalesPeriodInfo, parseReportPeriod } from './salesPeriod';
import type { CsvImportResult } from './csv';
import type { PreparedImport } from './fileImport';
import { ACCEPTED_FILE_EXTENSIONS, ACCEPTED_FILE_MIME_TYPES, prepareImport, readMembers } from './fileImport';
import { sampleReportData } from './sampleData';
import { formatSavedAt } from './draftStorage';
import type { SaveStatus } from './useReportAutosave';

// プロップスの定義
interface PerformanceReportProps {
  data?: ReportSummaryData;
  // アップロード画面から遷移した直後は、顧客名などの未入力項目を埋めてもらうため
  // 編集モードで開始する
  startInEditMode?: boolean;
  // 指定するとヘッダーに「最初の画面に戻る」ボタンが表示され、初期画面に戻れる
  onBackToUpload?: () => void;
  // 内容が変わるたびに呼ばれる（自動保存用）。サンプルデータを開いただけの状態では呼ばれない
  onDataChange?: (data: ReportSummaryData, isEditing: boolean) => void;
  // 「サンプルデータに戻す」を押したときに呼ばれる（開いていたレポートを上書きしないよう紐づけを外す）
  onResetToSample?: () => void;
  // 自動保存の状態（ヘッダーに表示する）
  saveStatus?: SaveStatus;
}

const RETURN_RATE_OPTIONS: ReturnRateOption[] = [
  { rateLabel: '60%還元', returnRate: 0.6 },
  { rateLabel: '70%還元', returnRate: 0.7 },
  { rateLabel: '80%還元', returnRate: 0.8 },
];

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

// コンポーネント本体
const PerformanceReport: React.FC<PerformanceReportProps> = ({
  data: initialData,
  startInEditMode = false,
  onBackToUpload,
  onDataChange,
  onResetToSample,
  saveStatus,
}) => {
  const [data, setData] = useState<ReportSummaryData>(() => initialData ?? sampleReportData);
  const [isEditing, setIsEditing] = useState(startInEditMode);
  const [selectedReturnRate, setSelectedReturnRate] = useState(0.7);
  const [importErrors, setImportErrors] = useState<string[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [pendingSheets, setPendingSheets] = useState<Extract<PreparedImport, { kind: 'excel-multi' }> | null>(null);
  const [copied, setCopied] = useState(false);
  // 印刷/PDF出力時に、主要セクションをそれぞれ新しいページから始めるかどうか。
  // 紙に印刷して配布する場合はセクションが混ざらない方が読みやすく、
  // メールでPDFを送るだけの場合はページ数を抑えたい、という二つの使い方があるため切り替え可能にしている。
  const [sectionPerPage, setSectionPerPage] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  // レポート期間の自由入力から開始日・終了日を推定する。
  // 要員の営業開始日／終了日と突き合わせて「通期で営業できたのか」を判定するために使う。
  const reportPeriodRange = useMemo(() => parseReportPeriod(data.period), [data.period]);

  // --- 自動計算ロジック ---
  const calculatedData = useMemo(() => {
    // 売上として計上できるのはオファーを獲得した分だけ。オファー0件の要員に単価が入っていても
    // 売上・実質粗利には乗せない（提案しただけでは売上は発生しないため）。
    const wonUnitPrice = (m: MemberData) => (m.offers > 0 ? m.unitPrice : 0);
    const totalUnitPrices = data.members.reduce((sum, m) => sum + wonUnitPrice(m), 0);
    const totalOffers = data.members.reduce((sum, m) => sum + m.offers, 0);
    const totalInterviews = data.members.reduce((sum, m) => sum + m.interviews, 0);
    const totalProposals = data.members.reduce((sum, m) => sum + m.proposals, 0);
    const totalSupportFee = data.members.reduce((sum, m) => sum + m.supportFee, 0);

    // オファーを獲得した要員数。平均単価はこの人数を母数にする。
    // 稼働要員数（＝営業した全員）で割ると、オファーが出ていない要員の分だけ薄まり、
    // 実際に獲得できた単価の水準より大幅に低い金額が出てしまうため。
    const offerMemberCount = data.members.filter((m) => m.offers > 0).length;
    const averageWonUnitPrice = offerMemberCount > 0 ? Math.round(totalUnitPrices / offerMemberCount) : 0;

    // 実質粗利・費用対効果シミュレーション (60%, 70%, 80% 還元の3パターン比較)
    // 実質粗利 = 売上単価の合計 × (1 - 還元率) - 支援費の合計
    // 費用対効果 = 実質粗利 ÷ 固定費用基準額（35万円換算）× 100
    // ※35万円は元のExcelレポート（SSPレポートテンプレート）の計算方法に合わせた固定の基準値
    // ※支援費は還元率に関わらず一定のコストのため、どのシナリオでも同額を控除する
    const RETURN_RATE_SCENARIOS = [0.6, 0.7, 0.8];
    const profitData: ProfitScenario[] = RETURN_RATE_SCENARIOS.map((rate) => {
      const grossProfit = totalUnitPrices * (1 - rate) - totalSupportFee;
      const costEffectiveness = (grossProfit / COST_EFFECTIVENESS_BASELINE) * 100;
      return {
        returnRate: rate * 100,
        grossProfit,
        costEffectiveness,
      };
    });

    // 要員個別の診断はチーム平均の面談移行率に対する相対評価で行う（固定%だと、チーム全体の水準が
    // 低い/高い時期に全員が同じ診断に一律で分類されてしまうため）
    const teamInterviewRateForDiagnosis = totalProposals > 0 ? totalInterviews / totalProposals : 0;

    // 各要員の還元率・原価・実質粗利・診断 (還元率はUIで選択可能)
    // 実質粗利 = 売上単価 - 還元額（売上単価×還元率） - 支援費
    const memberCalculations: MemberCalculation[] = data.members.map((m) => {
      const grossProfit = wonUnitPrice(m) * (1 - selectedReturnRate) - m.supportFee;
      const autoDiagnosis = diagnoseMember(m, {
        teamInterviewRate: teamInterviewRateForDiagnosis,
        reportPeriod: reportPeriodRange,
      });
      // 診断コメントはdiagnosisNoteで上書き可能（要員ごとに編集して送付できるようにするため）。
      // ラベル・トーン（分類）は自動診断のまま維持し、文章のみ差し替える。
      const diagnosis: Diagnosis = m.diagnosisNote?.trim()
        ? { ...autoDiagnosis, comment: m.diagnosisNote }
        : autoDiagnosis;
      return {
        ...m,
        salesPeriod: getSalesPeriodInfo(m, reportPeriodRange),
        returnRate: selectedReturnRate * 100,
        baseCost: wonUnitPrice(m) * selectedReturnRate,
        grossProfit,
        diagnosis,
        autoDiagnosisComment: autoDiagnosis.comment,
      };
    });

    const diagnosisGroups = groupDiagnoses(
      memberCalculations.map((m) => ({ name: m.name, diagnosis: m.diagnosis }))
    );

    const actionPlan = buildActionPlan(diagnosisGroups);
    const overallTrends = buildOverallTrends(
      { totalProposals, totalInterviews, totalOffers },
      diagnosisGroups,
      offerMemberCount
    );

    // ファネル分析の面談移行率・オファー獲得率としきい値による良否判定
    const interviewRate = totalProposals > 0 ? totalInterviews / totalProposals : 0;
    const offerRate = totalInterviews > 0 ? totalOffers / totalInterviews : 0;
    const interviewEvaluation = evaluateAbove(
      interviewRate,
      INTERVIEW_RATE_LOW_THRESHOLD,
      '非常に高い水準',
      '改善の余地あり'
    );
    const offerEvaluation = evaluateAbove(offerRate, OFFER_RATE_GOOD_THRESHOLD, '良好な水準', '重要課題');

    // 選択中の還元率における実質粗利（全体実績カードのKPI用）
    const selectedGrossProfit = totalUnitPrices * (1 - selectedReturnRate) - totalSupportFee;

    // ファネルのバー幅（提案数を100%とした割合）
    const interviewBarWidth = totalProposals > 0 ? Math.min(100, (totalInterviews / totalProposals) * 100) : 0;
    const offerBarWidth = totalProposals > 0 ? Math.min(100, (totalOffers / totalProposals) * 100) : 0;

    return {
      totalUnitPrices,
      totalOffers,
      totalInterviews,
      totalProposals,
      totalSupportFee,
      offerMemberCount,
      averageWonUnitPrice,
      profitData,
      memberCalculations,
      diagnosisGroups,
      actionPlan,
      overallTrends,
      interviewRate,
      offerRate,
      interviewEvaluation,
      offerEvaluation,
      selectedGrossProfit,
      interviewBarWidth,
      offerBarWidth,
    };
  }, [data.members, selectedReturnRate, reportPeriodRange]);

  // 要約欄が未入力のときに表示する自動生成テキスト（実績から都度計算）
  const autoHeadline = useMemo(
    () =>
      buildAutoHeadline({
        totalProposals: calculatedData.totalProposals,
        totalInterviews: calculatedData.totalInterviews,
        totalOffers: calculatedData.totalOffers,
      }),
    [calculatedData.totalProposals, calculatedData.totalInterviews, calculatedData.totalOffers]
  );
  const displayedHeadline = data.headline.trim() ? data.headline : autoHeadline;

  // 「今後の対策」は actionPlanText に「1項目＝1行」で保持している。
  // 表示側は空行を除外するが、編集側は空行もそのまま項目として扱う
  // （入力途中で本文を消した行が画面から消えてしまわないようにするため）。
  const displayedActionPlanItems = data.actionPlanText?.trim()
    ? data.actionPlanText.split('\n').map((s) => s.trim()).filter(Boolean)
    : calculatedData.actionPlan;
  const actionPlanEditItems = data.actionPlanText ? data.actionPlanText.split('\n') : calculatedData.actionPlan;

  // 項目単位の編集（1つの巨大なテキストエリアだと、どこが1項目なのか分からず編集しづらいため）。
  // 全項目が空になった場合は自動生成に戻す。
  const writeActionPlanItems = (items: string[]) => {
    // 1項目1行で保持するため、テキストエリア内で改行されても行が分裂しないよう空白に置き換える
    const normalized = items.map((s) => s.replace(/\r?\n/g, ' '));
    updateHeaderField({ actionPlanText: normalized.some((s) => s.trim()) ? normalized.join('\n') : '' });
  };
  const updateActionPlanItem = (index: number, value: string) =>
    writeActionPlanItems(actionPlanEditItems.map((s, i) => (i === index ? value : s)));
  const removeActionPlanItem = (index: number) =>
    writeActionPlanItems(actionPlanEditItems.filter((_, i) => i !== index));
  const addActionPlanItem = () => writeActionPlanItems([...actionPlanEditItems, '']);

  // 「全体診断（コピペ用）」の自動生成テキスト。要員別診断カードと内容が重複しないよう、
  // 個々のコメントを列挙するのではなく、実績サマリー・診断内訳・今後の対策に絞った総括文にしている。
  const autoDiagnosisSummaryText = buildOverallDiagnosisSummary(
    {
      totalProposals: calculatedData.totalProposals,
      totalInterviews: calculatedData.totalInterviews,
      totalOffers: calculatedData.totalOffers,
    },
    calculatedData.diagnosisGroups
  );
  const displayedDiagnosisSummaryText = data.diagnosisSummaryText?.trim()
    ? data.diagnosisSummaryText
    : autoDiagnosisSummaryText;

  // --- ヘルパー関数 ---
  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 }).format(
      amount
    );

  const calculateRate = (numerator: number, denominator: number) => {
    if (denominator === 0) return '0.0%';
    return `${((numerator / denominator) * 100).toFixed(1)}%`;
  };

  // --- 編集ハンドラ ---
  const updateHeaderField = (
    patch: Partial<
      Pick<
        ReportSummaryData,
        'clientName' | 'period' | 'headline' | 'actionPlanText' | 'diagnosisSummaryText' | 'providerName'
      >
    >
  ) => {
    setData((prev) => ({ ...prev, ...patch }));
  };

  const updateMember = (id: string, patch: Partial<MemberData>) => {
    setData((prev) => ({
      ...prev,
      members: prev.members.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    }));
  };

  const removeMember = (id: string) => {
    setData((prev) => ({ ...prev, members: prev.members.filter((m) => m.id !== id) }));
  };

  const addMember = () => {
    setData((prev) => ({ ...prev, members: [...prev.members, createEmptyMember(prev.members.length + 1)] }));
  };

  const applyImportResult = (result: CsvImportResult) => {
    setImportErrors(result.errors);
    if (result.members.length > 0) {
      setData((prev) => ({
        ...prev,
        members: result.members,
        // すでに入力済みの顧客名・期間は上書きしない
        clientName: prev.clientName.trim() ? prev.clientName : (result.clientName ?? prev.clientName),
        period: prev.period.trim() ? prev.period : (result.period ?? prev.period),
      }));
    }
  };

  // 例外を握りつぶすと「読み込んでも数字が変わらない」状態になり原因が追えないため、
  // 必ずエラー表示に変換する。
  const processImportFile = async (file: File) => {
    setImportErrors([]);
    try {
      const prepared = await prepareImport(file);
      if (prepared.kind === 'excel-multi') {
        setPendingSheets(prepared);
        return;
      }
      applyImportResult(await readMembers(prepared));
    } catch (e) {
      setImportErrors([`ファイルの読み込み中にエラーが発生しました：${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const handleSelectSheet = async (sheetName: string) => {
    if (!pendingSheets) return;
    try {
      const result = await readMembers(pendingSheets, sheetName);
      setPendingSheets(null);
      applyImportResult(result);
    } catch (e) {
      setPendingSheets(null);
      setImportErrors([`シート「${sheetName}」の読み込み中にエラーが発生しました：${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  const handleCsvChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void processImportFile(file);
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
    if (file) void processImportFile(file);
  };

  const handleReset = () => {
    if (!window.confirm('編集内容を破棄してサンプルデータに戻しますか？')) return;
    setData(sampleReportData);
    setImportErrors([]);
    onResetToSample?.();
  };

  const handleCopyDiagnosis = async () => {
    const text = displayedDiagnosisSummaryText;
    const showCopied = () => {
      setCopied(true);
      if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
      copyResetTimer.current = setTimeout(() => setCopied(false), 1800);
    };
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      showCopied();
    } catch {
      showCopied();
    }
  };

  const handleDownloadPdf = () => {
    // 編集中に印刷すると入力欄がそのまま印刷されてしまうため、
    // 印刷前に必ず編集モードを終了し、整形済みの表示に切り替えてから印刷する。
    if (isEditing) {
      setIsEditing(false);
      // setIsEditingの反映（再描画）を待ってから印刷ダイアログを開く
      requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
    } else {
      window.print();
    }
  };

  const hasMembers = calculatedData.memberCalculations.length > 0;

  return (
    <div
      className={`max-w-[1200px] mx-auto p-6 bg-white shadow-lg rounded-xl space-y-8 font-sans text-slate-900 border border-slate-100 print:shadow-none print:border-0 print:rounded-none print:max-w-none print:p-0 print:space-y-4 ${
        sectionPerPage ? 'section-per-page' : ''
      }`}
    >
      {/* 表紙（PDF/印刷時のみ表示。社外提出を想定した1枚目） */}
      <div className="hidden print:flex print:flex-col print:items-center print:justify-center print:text-center print:min-h-[240mm] print:break-after-page">
        <img
          src={providerLogoUrl}
          alt="Neighbor Engineers"
          className="w-44 h-auto mb-10"
        />
        <h1 className="text-3xl font-extrabold text-slate-900 mb-3">{formatClientName(data.clientName)}</h1>
        <p className="text-base text-slate-500 mb-12">SSP（SES）レポート</p>
        <div className="text-sm text-slate-500 space-y-2">
          <p>対象期間：{data.period || '未設定'}</p>
          {data.providerName?.trim() && <p>作成：{data.providerName}</p>}
        </div>
      </div>

      {/* ヘッダー */}
      <header className="border-b border-slate-100 pb-6 print:pb-3 print:border-slate-300">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={providerLogoUrl}
              alt="Neighbor Engineers"
              className="shrink-0 h-14 w-auto print:hidden"
            />
            <div className="min-w-0">
              {isEditing ? (
                <input
                  className="text-sm font-medium text-slate-500 border border-slate-200 rounded px-2 py-1 w-64"
                  value={data.clientName}
                  onChange={(e) => updateHeaderField({ clientName: e.target.value })}
                />
              ) : (
                <p className="text-sm font-medium text-slate-500">{data.clientName}</p>
              )}
              <h1 className="text-2xl font-extrabold tracking-tight">SSP（SES）レポート</h1>
            </div>
          </div>
          <div className="flex items-center gap-2 print:hidden">
            {saveStatus && saveStatus.state !== 'idle' && (
              <span
                className={`max-w-xs text-xs ${
                  saveStatus.state === 'error' || saveStatus.state === 'conflict'
                    ? 'text-red-600 font-semibold'
                    : 'text-slate-400'
                }`}
                title="編集内容は自動で保存されます"
              >
                {saveStatus.state === 'saving' && '保存中…'}
                {saveStatus.state === 'saved' && `保存済み ${formatSavedAt(saveStatus.at)}`}
                {saveStatus.state === 'error' && `保存できませんでした（このブラウザには控えがあります）：${saveStatus.message}`}
                {saveStatus.state === 'conflict' && saveStatus.message}
              </span>
            )}
            {onBackToUpload && (
              <button
                type="button"
                onClick={onBackToUpload}
                className="px-3 py-1.5 text-sm font-semibold rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 transition-colors"
              >
                最初の画面に戻る
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsEditing((v) => !v)}
              className={`px-3 py-1.5 text-sm font-semibold rounded-lg border transition-colors ${
                isEditing
                  ? 'bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-500'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {isEditing ? '編集を終える' : 'データを編集'}
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {isEditing ? (
            <>
              <label className="flex items-center gap-1.5 text-xs text-slate-400 print:hidden">
                作成会社名（表紙用）
                <input
                  className="text-sm font-medium rounded-full bg-white text-slate-600 border border-slate-200 px-3 py-1"
                  placeholder="例）株式会社◯◯"
                  value={data.providerName ?? ''}
                  onChange={(e) => updateHeaderField({ providerName: e.target.value })}
                />
              </label>
              <input
                className="text-sm font-semibold rounded-full bg-slate-50 text-slate-600 border border-slate-200 px-3 py-1 text-right"
                value={data.period}
                onChange={(e) => updateHeaderField({ period: e.target.value })}
              />
            </>
          ) : (
            <p className="px-3 py-1 text-sm font-semibold rounded-full bg-slate-50 text-slate-600 border border-slate-100">
              {data.period}
            </p>
          )}
        </div>

        <div className="mt-6 p-5 rounded-2xl bg-white border border-slate-100 shadow-sm flex gap-4 items-start">
          <span className="shrink-0 w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3l1.9 4.9L19 9.8l-4.1 3 1.5 5L12 15l-4.4 2.8 1.5-5L5 9.8l5.1-1.9z" />
            </svg>
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-indigo-600 tracking-wide">サマリー</span>
              {isEditing && data.headline.trim() && (
                <button
                  type="button"
                  onClick={() => updateHeaderField({ headline: '' })}
                  className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline print:hidden"
                >
                  自動生成に戻す
                </button>
              )}
            </div>
            {isEditing ? (
              <textarea
                className="mt-2 block w-full rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 text-sm leading-relaxed text-slate-900"
                rows={3}
                value={data.headline.trim() ? data.headline : autoHeadline}
                onChange={(e) => updateHeaderField({ headline: e.target.value })}
              />
            ) : (
              <p className="text-slate-900 leading-relaxed font-medium mt-1">{displayedHeadline}</p>
            )}
          </div>
        </div>

        {/* データ取り込みパネル。「PDFをダウンロード」からは編集モードを抜けてから印刷するため
            通常は現れないが、編集中にブラウザのCtrl+Pで直接印刷された場合の保険として印刷対象から外す。 */}
        {isEditing && (
          <div className="mt-4 space-y-3 print:hidden">
            {pendingSheets ? (
              <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                <p className="text-sm font-semibold text-slate-700">
                  複数のシートが見つかりました。読み込むシートを選んでください。
                </p>
                <div className="flex flex-wrap gap-2">
                  {pendingSheets.sheetNames.map((name) => (
                    <button
                      key={name}
                      type="button"
                      onClick={() => void handleSelectSheet(name)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 hover:border-slate-400 hover:bg-slate-50 text-sm font-medium text-slate-700 transition-colors"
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
                  キャンセル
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
                className={`flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed p-8 text-center cursor-pointer transition-colors ${
                  isDragOver ? 'border-slate-900 bg-slate-50' : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50/50'
                }`}
              >
                <p className="text-sm font-semibold text-slate-700">
                  CSV/Excelファイルをここにドラッグ&ドロップ、またはクリックして選択
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={`${ACCEPTED_FILE_EXTENSIONS},${ACCEPTED_FILE_MIME_TYPES}`}
                  className="hidden"
                  onChange={handleCsvChange}
                />
              </div>
            )}
            {/* 保存されるレポートでは、誤って中身をサンプルに置き換えないようにボタンを出さない */}
            {!onDataChange && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleReset}
                className="px-3 py-1.5 text-sm font-semibold rounded-lg border border-red-200 text-red-600 hover:bg-red-50 transition-colors"
              >
                サンプルデータに戻す
              </button>
            </div>
            )}
          </div>
        )}
        {importErrors.length > 0 && (
          <div className="mt-3 p-3 rounded-lg bg-red-50 border border-red-100 text-xs text-red-700 space-y-1">
            <p className="font-semibold">ファイル読み込みで一部の行をスキップしました：</p>
            {importErrors.map((err) => (
              <p key={err}>・{err}</p>
            ))}
          </div>
        )}
      </header>

      {/* サマリー: 2x2クアドラント（印刷時は縦1列にして、A4縦表示でも読みやすくする） */}
      <div className="print-quadrants grid grid-cols-1 lg:grid-cols-2 gap-6 print:grid-cols-1 print:gap-3">
        {/* 全体実績 */}
        <section className="p-6 print:p-4 bg-slate-50 rounded-2xl border border-slate-100 print:bg-white print:border-slate-300 print:break-inside-avoid">
          <h2 className="text-lg font-bold mb-4">全体実績</h2>
          <div className="flex flex-col gap-3.5">
            <div className="p-5 bg-gradient-to-br from-green-50 to-emerald-50 rounded-xl border border-green-100 text-center">
              <p className="text-sm font-semibold text-green-800">売上獲得金額（合計単価）</p>
              <p className="font-display text-4xl font-extrabold mt-1 text-green-600 tabular-nums break-all">
                {formatCurrency(calculatedData.totalUnitPrices)}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-3 print:gap-2">
              <div className="p-4 print:p-3 bg-white rounded-xl border border-slate-200 text-center">
                <p className="text-xs text-slate-500">稼働要員数</p>
                <p className="font-display text-2xl font-extrabold mt-1.5 tabular-nums">
                  {data.members.length}
                  <span className="text-xs font-semibold text-slate-500 ml-0.5">名</span>
                </p>
              </div>
              {/* オファー人数。平均単価の母数がこの人数であることを読み手に示すため、隣に並べる */}
              <div className="p-4 print:p-3 bg-white rounded-xl border border-slate-200 text-center">
                <p className="text-xs text-slate-500">オファー人数</p>
                <p className="font-display text-2xl font-extrabold mt-1.5 tabular-nums">
                  {calculatedData.offerMemberCount}
                  <span className="text-xs font-semibold text-slate-500 ml-0.5">名</span>
                </p>
              </div>
              <div className="p-4 print:p-3 bg-white rounded-xl border border-slate-200 text-center">
                <p className="text-xs text-slate-500">要員平均単価</p>
                <p className="font-display text-xl font-extrabold mt-1.5 tabular-nums break-all">
                  {formatCurrency(calculatedData.averageWonUnitPrice)}
                </p>
                <p className="text-[10px] text-slate-400 mt-0.5">オファー獲得者の平均</p>
              </div>
            </div>
            <div className="p-4 bg-gradient-to-br from-green-50 to-emerald-50 rounded-xl border border-green-100 text-center">
              <p className="text-xs font-semibold text-green-800">実質粗利（{selectedReturnRate * 100}%還元・支援費控除後）</p>
              <p className="font-display text-2xl font-extrabold mt-1.5 text-green-600 tabular-nums">
                {formatCurrency(calculatedData.selectedGrossProfit)}
              </p>
              {calculatedData.totalSupportFee > 0 && (
                <p className="text-[11px] text-green-700/70 mt-1">
                  支援費合計 {formatCurrency(calculatedData.totalSupportFee)} を控除済み
                </p>
              )}
            </div>
          </div>
        </section>

        {/* ファネル分析（「全体実績」と同じページに置くため print-section は付けない） */}
        <section className="p-6 print:p-4 bg-slate-50 rounded-2xl border border-slate-100 print:bg-white print:border-slate-300 print:break-inside-avoid flex flex-col">
          <h2 className="text-lg font-bold mb-4">ファネル分析</h2>
          {hasMembers ? (
            <div className="flex-1 flex flex-col justify-center">
              {/* 提案 */}
              <div className="flex items-center gap-3">
                <div className="w-14 shrink-0 text-xs font-bold text-slate-600 text-right">提案</div>
                <div className="flex-1 h-11 bg-slate-100 rounded-xl overflow-hidden">
                  <div className="h-full rounded-xl bg-gradient-to-r from-slate-700 to-slate-500" style={{ width: '100%' }} />
                </div>
                <div className="w-16 shrink-0 font-display text-xl font-extrabold tabular-nums">
                  {calculatedData.totalProposals}
                  <span className="text-xs font-semibold text-slate-500 ml-0.5">件</span>
                </div>
              </div>

              {/* 面談移行率コネクタ */}
              <div className="flex items-center gap-2 py-2 pl-[68px]">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 5v14M6 13l6 6 6-6" />
                </svg>
                <span className="text-xs text-slate-500">面談移行率</span>
                <span className="text-sm font-extrabold text-slate-900 tabular-nums">
                  {calculateRate(calculatedData.totalInterviews, calculatedData.totalProposals)}
                </span>
                <span
                  className={`inline-block px-2.5 py-1 rounded-full text-[11px] font-semibold ${toneBadgeClasses(calculatedData.interviewEvaluation.tone)}`}
                >
                  {calculatedData.interviewEvaluation.label}
                </span>
              </div>

              {/* 面談 */}
              <div className="flex items-center gap-3">
                <div className="w-14 shrink-0 text-xs font-bold text-slate-600 text-right">面談</div>
                <div className="flex-1 h-11 bg-slate-100 rounded-xl overflow-hidden">
                  <div
                    className="h-full rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500"
                    style={{ width: `${calculatedData.interviewBarWidth}%` }}
                  />
                </div>
                <div className="w-16 shrink-0 font-display text-xl font-extrabold tabular-nums">
                  {calculatedData.totalInterviews}
                  <span className="text-xs font-semibold text-slate-500 ml-0.5">件</span>
                </div>
              </div>

              {/* オファー獲得率コネクタ */}
              <div className="flex items-center gap-2 py-2 pl-[68px]">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 5v14M6 13l6 6 6-6" />
                </svg>
                <span className="text-xs text-slate-500">オファー獲得率</span>
                <span className="text-sm font-extrabold text-slate-900 tabular-nums">
                  {calculateRate(calculatedData.totalOffers, calculatedData.totalInterviews)}
                </span>
                <span
                  className={`inline-block px-2.5 py-1 rounded-full text-[11px] font-semibold ${toneBadgeClasses(calculatedData.offerEvaluation.tone)}`}
                >
                  {calculatedData.offerEvaluation.label}
                </span>
              </div>

              {/* オファー */}
              <div className="flex items-center gap-3">
                <div className="w-14 shrink-0 text-xs font-bold text-amber-600 text-right">オファー</div>
                <div className="flex-1 h-11 bg-slate-100 rounded-xl overflow-hidden">
                  <div
                    className="h-full rounded-xl bg-gradient-to-r from-amber-500 to-amber-400"
                    style={{ width: `${Math.max(calculatedData.offerBarWidth, calculatedData.totalOffers > 0 ? 6 : 0)}%` }}
                  />
                </div>
                <div className="w-16 shrink-0 font-display text-xl font-extrabold tabular-nums">
                  {calculatedData.totalOffers}
                  <span className="text-xs font-semibold text-slate-500 ml-0.5">件</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center p-6 text-center rounded-xl border border-dashed border-slate-200 text-slate-400 text-sm">
              要員データがありません
            </div>
          )}
        </section>

        {/* 還元率別の実質粗利と対効果。ここから新しいページを始め、
            続く「全体の傾向と対策」と同じページに収める */}
        <section className="print-section p-6 print:p-4 bg-slate-50 rounded-2xl border border-slate-100 print:bg-white print:border-slate-300 print:break-inside-avoid">
          <h2 className="text-lg font-bold mb-1">還元率別の実質粗利と対効果</h2>
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-white text-slate-500 font-medium">
                <tr>
                  <th className="p-3 text-left">還元率</th>
                  <th className="p-3 text-right">実質粗利</th>
                  <th className="p-3 text-right">費用対効果</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {calculatedData.profitData.map((profit) => {
                  return (
                    <tr key={profit.returnRate} className="bg-white/60">
                      <td className="p-3 font-medium text-slate-700">{profit.returnRate}%還元</td>
                      <td className="p-3 text-right font-semibold tabular-nums">{formatCurrency(profit.grossProfit)}</td>
                      <td className="p-3 text-right font-bold text-indigo-600 tabular-nums">
                        {profit.costEffectiveness.toFixed(0)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* 全体の傾向と対策。左にチーム全体の傾向、右に今後の対策。要員数に応じて高さが変わるため、ブロック単位ではなく
            カード単位で改ページを避ける（ブロック全体をavoidにすると用紙下部が大きく空く） */}
        <section className="p-6 print:p-4 bg-slate-50 rounded-2xl border border-slate-100 print:bg-white print:border-slate-300">
          <h2 className="text-lg font-bold mb-4 print:break-after-avoid">全体の傾向と対策</h2>
          {hasMembers ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-3">
                <p className="text-xs font-bold text-slate-500">全体の傾向</p>
                {calculatedData.overallTrends.map((trend) => (
                  <div key={trend.title} className={`p-3 rounded-xl print:break-inside-avoid ${toneCardClasses(trend.tone)}`}>
                    <p className="font-bold text-sm">{trend.title}</p>
                    <p className="text-xs mt-1 leading-relaxed opacity-90">{trend.detail}</p>
                  </div>
                ))}
              </div>
              <div className="space-y-2">
                <p className="text-xs font-bold text-slate-500">今後の対策</p>
                {isEditing ? (
                  <div className="space-y-2">
                    {/* 1項目ごとにテキストエリアを分ける。番号は表示側と同じ順序で振られる。 */}
                    {actionPlanEditItems.map((action, idx) => (
                      <div key={idx} className="flex items-start gap-2">
                        <span className="shrink-0 mt-1.5 w-6 h-6 rounded-full bg-slate-900 text-white text-xs font-bold flex items-center justify-center">
                          {idx + 1}
                        </span>
                        <textarea
                          className="flex-1 min-w-0 rounded-lg border border-indigo-200 bg-indigo-50/40 p-2 text-xs leading-relaxed text-slate-900"
                          rows={3}
                          placeholder="対策を入力"
                          value={action}
                          onChange={(e) => updateActionPlanItem(idx, e.target.value)}
                        />
                        <button
                          type="button"
                          onClick={() => removeActionPlanItem(idx)}
                          className="shrink-0 mt-1.5 text-xs font-semibold text-red-500 hover:text-red-700"
                        >
                          削除
                        </button>
                      </div>
                    ))}
                    <div className="flex items-center gap-4 pl-8">
                      <button
                        type="button"
                        onClick={addActionPlanItem}
                        className="text-xs font-semibold text-slate-600 hover:text-slate-900"
                      >
                        ＋ 対策を追加
                      </button>
                      {data.actionPlanText?.trim() && (
                        <button
                          type="button"
                          onClick={() => updateHeaderField({ actionPlanText: '' })}
                          className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline print:hidden"
                        >
                          自動生成に戻す
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {displayedActionPlanItems.map((action, idx) => (
                      <div key={`${idx}-${action}`} className="flex gap-3 p-3 bg-white rounded-xl border border-slate-200 print:break-inside-avoid">
                        <span className="shrink-0 w-6 h-6 rounded-full bg-slate-900 text-white text-xs font-bold flex items-center justify-center">
                          {idx + 1}
                        </span>
                        <p className="text-xs leading-relaxed text-slate-700">{action}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="p-6 text-center rounded-xl border border-dashed border-slate-200 text-slate-400 text-sm">
              要員データがありません
            </div>
          )}
        </section>
      </div>

      {/* 要員別診断 & ファネル図 */}
      <section className="print-section space-y-8 print:space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold border-l-4 border-indigo-600 pl-3 print:break-after-avoid">要員別詳細データ</h2>
          <div className="flex items-center gap-3 print:hidden">
            <span className="text-sm font-semibold text-slate-500">還元率</span>
            <div className="inline-flex gap-1 bg-slate-100 p-1 rounded-2xl border border-slate-200">
              {RETURN_RATE_OPTIONS.map((opt) => {
                const isActive = Math.round(opt.returnRate * 100) === Math.round(selectedReturnRate * 100);
                return (
                  <button
                    key={opt.returnRate}
                    type="button"
                    onClick={() => setSelectedReturnRate(opt.returnRate)}
                    className={`rounded-xl px-4 py-1.5 text-sm font-bold transition-colors ${
                      isActive ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    {opt.returnRate * 100}%
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {!hasMembers ? (
          <div className="p-10 text-center rounded-xl border border-dashed border-slate-200 text-slate-400">
            <p className="font-semibold">要員データがありません</p>
            <p className="text-sm mt-1">「データを編集」から要員を追加するか、CSVを読み込んでください。</p>
          </div>
        ) : (
          <>
          <div className="overflow-x-auto rounded-xl border border-slate-100 shadow-inner print:hidden">
            {/* 画面表示用。数値は1行目にまとめ、文章（診断コメント・対策・理由）は
                各要員の2行目に全幅で表示する。列を詰め込むと文章列が1〜2文字幅に潰れて読めなくなるため。 */}
            <table className="member-detail-table w-full min-w-[960px] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 font-semibold">
                <tr className="whitespace-nowrap">
                  <th className="px-4 py-3 text-left w-10">#</th>
                  <th className="px-4 py-3 text-left">氏名・営業期間</th>
                  <th className="px-4 py-3 text-right">提案単価</th>
                  <th className="px-4 py-3 text-right">オファー単価</th>
                  <th className="px-4 py-3 text-right">支援費</th>
                  <th className="px-4 py-3 text-center">提案</th>
                  <th className="px-4 py-3 text-center">面談（移行率）</th>
                  <th className="px-4 py-3 text-center">オファー</th>
                  <th className="px-4 py-3 text-right">
                    実質粗利
                    <span className="block text-[10px] font-normal text-slate-400">
                      {selectedReturnRate * 100}%還元・支援費控除後
                    </span>
                  </th>
                  <th className="px-4 py-3 text-left">診断</th>
                  {isEditing && <th className="px-4 py-3 text-center">操作</th>}
                </tr>
              </thead>
              {calculatedData.memberCalculations.map((m, idx) => {
                const actionText = m.actionNote?.trim() ? m.actionNote : getMemberActionText(m.diagnosis.label);
                const hasReasons = Boolean(m.closeReason?.trim() || m.proposalReason?.trim());
                return (
                  <tbody key={m.id} className="border-t border-slate-200 first:border-t-0">
                    <tr className="align-top">
                      <td className="px-4 pt-4 pb-2 font-mono text-xs text-slate-400">{idx + 1}</td>
                      <td className="px-4 pt-4 pb-2">
                        {isEditing ? (
                          <div className="flex flex-col gap-1">
                            <input
                              className="w-32 rounded border border-slate-200 px-2 py-1 font-semibold"
                              value={m.name}
                              onChange={(e) => updateMember(m.id, { name: e.target.value })}
                            />
                            <input
                              type="date"
                              aria-label="営業開始日"
                              className="w-36 rounded border border-slate-200 px-2 py-1 text-xs"
                              value={m.salesStartDate ?? ''}
                              onChange={(e) => updateMember(m.id, { salesStartDate: e.target.value || undefined })}
                            />
                            <input
                              type="date"
                              aria-label="営業終了日（空欄なら期間末まで継続）"
                              className="w-36 rounded border border-slate-200 px-2 py-1 text-xs"
                              value={m.salesEndDate ?? ''}
                              onChange={(e) => updateMember(m.id, { salesEndDate: e.target.value || undefined })}
                            />
                          </div>
                        ) : (
                          <>
                            <span className="block font-bold text-slate-800 whitespace-nowrap">{m.name}</span>
                            {/* 途中終了した要員は提案数が少なくなるため、営業日数を明示する */}
                            <span className="block mt-0.5 text-xs text-slate-400 whitespace-nowrap tabular-nums">
                              {m.salesPeriod ? `${m.salesPeriod.label}（${m.salesPeriod.days}日間）` : '営業期間 未入力'}
                            </span>
                          </>
                        )}
                      </td>
                      <td className="px-4 pt-4 pb-2 text-right text-slate-500 whitespace-nowrap tabular-nums">
                        {isEditing ? (
                          <input
                            type="number"
                            className="w-28 rounded border border-slate-200 px-2 py-1 text-right"
                            placeholder="任意"
                            value={m.proposalUnitPrice ?? ''}
                            onChange={(e) =>
                              updateMember(m.id, {
                                proposalUnitPrice: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                          />
                        ) : m.proposalUnitPrice !== undefined ? (
                          formatCurrency(m.proposalUnitPrice)
                        ) : (
                          '－'
                        )}
                      </td>
                      <td className="px-4 pt-4 pb-2 text-right font-bold whitespace-nowrap tabular-nums">
                        {isEditing ? (
                          <input
                            type="number"
                            className="w-28 rounded border border-slate-200 px-2 py-1 text-right"
                            value={m.unitPrice}
                            onChange={(e) => updateMember(m.id, { unitPrice: Number(e.target.value) })}
                          />
                        ) : m.offers > 0 ? (
                          formatCurrency(m.unitPrice)
                        ) : (
                          <span className="font-normal text-slate-400">－</span>
                        )}
                      </td>
                      <td className="px-4 pt-4 pb-2 text-right whitespace-nowrap tabular-nums">
                        {isEditing ? (
                          <input
                            type="number"
                            className="w-24 rounded border border-slate-200 px-2 py-1 text-right"
                            value={m.supportFee}
                            onChange={(e) => updateMember(m.id, { supportFee: Number(e.target.value) })}
                          />
                        ) : (
                          formatCurrency(m.supportFee)
                        )}
                      </td>
                      <td className="px-4 pt-4 pb-2 text-center tabular-nums">
                        {isEditing ? (
                          <input
                            type="number"
                            className="w-16 rounded border border-slate-200 px-2 py-1 text-center"
                            value={m.proposals}
                            onChange={(e) => updateMember(m.id, { proposals: Number(e.target.value) })}
                          />
                        ) : (
                          m.proposals
                        )}
                      </td>
                      <td className="px-4 pt-4 pb-2 text-center whitespace-nowrap tabular-nums">
                        {isEditing ? (
                          <input
                            type="number"
                            className="w-16 rounded border border-slate-200 px-2 py-1 text-center"
                            value={m.interviews}
                            onChange={(e) => updateMember(m.id, { interviews: Number(e.target.value) })}
                          />
                        ) : (
                          <>
                            {m.interviews}
                            <span className="ml-1 text-xs text-slate-400">（{calculateRate(m.interviews, m.proposals)}）</span>
                          </>
                        )}
                      </td>
                      <td className="px-4 pt-4 pb-2 text-center tabular-nums">
                        {isEditing ? (
                          <input
                            type="number"
                            className="w-16 rounded border border-slate-200 px-2 py-1 text-center"
                            value={m.offers}
                            onChange={(e) => updateMember(m.id, { offers: Number(e.target.value) })}
                          />
                        ) : (
                          m.offers
                        )}
                      </td>
                      <td
                        className={`px-4 pt-4 pb-2 text-right font-bold whitespace-nowrap tabular-nums ${
                          m.grossProfit < 0 ? 'text-slate-400' : 'text-indigo-700'
                        }`}
                      >
                        {formatCurrency(m.grossProfit)}
                      </td>
                      <td className="px-4 pt-4 pb-2">
                        <span
                          className={`inline-block whitespace-nowrap px-3 py-1 rounded-full text-xs font-semibold ${toneBadgeClasses(m.diagnosis.tone)}`}
                        >
                          {m.diagnosis.label}
                        </span>
                      </td>
                      {isEditing && (
                        <td className="px-4 pt-4 pb-2 text-center">
                          <button
                            type="button"
                            onClick={() => removeMember(m.id)}
                            className="text-red-500 hover:text-red-700 text-xs font-semibold"
                          >
                            削除
                          </button>
                        </td>
                      )}
                    </tr>
                    <tr>
                      <td />
                      <td colSpan={isEditing ? 10 : 9} className="px-4 pt-1 pb-5">
                        <div className="grid gap-3 md:grid-cols-2">
                          <div className="rounded-lg bg-slate-50 px-4 py-3">
                            <p className="text-[11px] font-bold text-slate-400 mb-1">診断コメント</p>
                            {isEditing ? (
                              <textarea
                                className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs leading-relaxed"
                                rows={3}
                                value={m.diagnosisNote?.trim() ? m.diagnosisNote : m.autoDiagnosisComment}
                                onChange={(e) => updateMember(m.id, { diagnosisNote: e.target.value })}
                              />
                            ) : (
                              <p className="text-xs leading-relaxed text-slate-600">{m.diagnosis.comment}</p>
                            )}
                          </div>
                          <div className="rounded-lg bg-indigo-50/60 px-4 py-3">
                            <p className="text-[11px] font-bold text-indigo-400 mb-1">今後の対策</p>
                            {isEditing ? (
                              <textarea
                                className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs leading-relaxed"
                                rows={3}
                                value={actionText}
                                onChange={(e) => updateMember(m.id, { actionNote: e.target.value })}
                              />
                            ) : (
                              <p className="text-xs leading-relaxed text-slate-700 whitespace-pre-line">{actionText}</p>
                            )}
                          </div>
                        </div>
                        {isEditing ? (
                          <div className="mt-3 grid gap-3 md:grid-cols-2 text-xs">
                            <label className="flex flex-col gap-1 text-slate-500">
                              営業終了理由
                              <input
                                className="rounded border border-slate-200 px-2 py-1 text-slate-800"
                                placeholder="任意（例：条件不一致）"
                                value={m.closeReason ?? ''}
                                onChange={(e) => updateMember(m.id, { closeReason: e.target.value })}
                              />
                            </label>
                            <label className="flex flex-col gap-1 text-slate-500">
                              提案が伸びない要因
                              <input
                                className="rounded border border-slate-200 px-2 py-1 text-slate-800"
                                placeholder="任意（例：想定単価に合う案件が少ない）"
                                value={m.proposalReason ?? ''}
                                onChange={(e) => updateMember(m.id, { proposalReason: e.target.value })}
                              />
                            </label>
                          </div>
                        ) : (
                          hasReasons && (
                            <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-500">
                              {m.closeReason?.trim() && (
                                <div className="flex gap-2">
                                  <dt className="font-semibold text-slate-400">営業終了理由</dt>
                                  <dd>{m.closeReason}</dd>
                                </div>
                              )}
                              {m.proposalReason?.trim() && (
                                <div className="flex gap-2">
                                  <dt className="font-semibold text-slate-400">提案が伸びない要因</dt>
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
              <div className="p-3 bg-slate-50 border-t border-slate-100">
                <button
                  type="button"
                  onClick={addMember}
                  className="text-sm font-semibold text-slate-600 hover:text-slate-900"
                >
                  ＋ 要員を追加
                </button>
              </div>
            )}
          </div>

          {/* 印刷用レイアウト（A4縦表示を想定）。画面表示用の横長な表は用紙幅に収まらず読みにくいため、
              印刷時のみ要員1名ごとのカードを縦に並べる構成に切り替える。 */}
          <div className="hidden print:block space-y-3">
            {calculatedData.memberCalculations.map((m, idx) => (
              <div key={m.id} className="print:break-inside-avoid rounded-xl border border-slate-300 overflow-hidden">
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-slate-100 border-b border-slate-300">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-slate-400">{String(idx + 1).padStart(2, '0')}</span>
                    <span className="font-bold text-sm">{m.name}</span>
                  </div>
                  <span
                    className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-semibold ${toneBadgeClasses(m.diagnosis.tone)}`}
                  >
                    {m.diagnosis.label}
                  </span>
                </div>

                <div className="grid grid-cols-4 divide-x divide-slate-200 border-b border-slate-200 text-center">
                  {/* オファーが出た要員はオファー単価（提案単価があれば差額を併記）、
                      オファー未獲得の要員は提案単価を出す。単価欄が¥0のまま並ぶのを避けるため。 */}
                  <div className="px-2 py-2">
                    {m.offers > 0 ? (
                      <>
                        <p className="text-[9px] text-slate-400">オファー単価</p>
                        <p className="text-xs font-bold tabular-nums">{formatCurrency(m.unitPrice)}</p>
                        {m.proposalUnitPrice !== undefined && m.proposalUnitPrice !== m.unitPrice && (
                          <p className="text-[8px] text-slate-400 tabular-nums">
                            提案 {formatCurrency(m.proposalUnitPrice)}
                          </p>
                        )}
                      </>
                    ) : (
                      <>
                        <p className="text-[9px] text-slate-400">提案単価</p>
                        <p className="text-xs font-bold tabular-nums">
                          {m.proposalUnitPrice !== undefined ? formatCurrency(m.proposalUnitPrice) : '－'}
                        </p>
                        <p className="text-[8px] text-slate-400">オファー未獲得</p>
                      </>
                    )}
                  </div>
                  <div className="px-2 py-2">
                    <p className="text-[9px] text-slate-400">支援費</p>
                    <p className="text-xs font-bold tabular-nums">{formatCurrency(m.supportFee)}</p>
                  </div>
                  <div className={`px-2 py-2 ${m.grossProfit < 0 ? 'bg-slate-50' : 'bg-emerald-50'}`}>
                    <p className={`text-[9px] ${m.grossProfit < 0 ? 'text-slate-500' : 'text-emerald-700'}`}>
                      実質粗利（{selectedReturnRate * 100}%還元）
                    </p>
                    <p
                      className={`text-xs font-extrabold tabular-nums ${
                        m.grossProfit < 0 ? 'text-slate-500' : 'text-emerald-700'
                      }`}
                    >
                      {formatCurrency(m.grossProfit)}
                    </p>
                  </div>
                  <div className="px-2 py-2">
                    <p className="text-[9px] text-slate-400">面談移行率</p>
                    <p className="text-xs font-bold tabular-nums">{calculateRate(m.interviews, m.proposals)}</p>
                  </div>
                </div>

                <div className="px-4 py-2 border-b border-slate-200 text-[11px] text-slate-600 flex items-center gap-3 flex-wrap">
                  <span>
                    提案 <b className="tabular-nums">{m.proposals}</b>件
                  </span>
                  <span className="text-slate-300">→</span>
                  <span>
                    面談 <b className="tabular-nums">{m.interviews}</b>件
                  </span>
                  <span className="text-slate-300">→</span>
                  <span>
                    オファー <b className="tabular-nums">{m.offers}</b>件
                  </span>
                  {/* 営業期間。提案数の絶対値だけでは妥当性が判断できないため、
                      印刷レイアウトでも実績のすぐ隣に日数を出す。 */}
                  {m.salesPeriod && (
                    <span className="text-slate-400">
                      営業 {m.salesPeriod.label}
                      <b className="tabular-nums">（{m.salesPeriod.days}日）</b>
                    </span>
                  )}
                  {m.closeReason && <span className="ml-auto text-slate-400">営業終了理由：{m.closeReason}</span>}
                </div>

                {/* 提案が伸びない要因。提案数が少ない場合に「稼働していない」と誤読されないよう、
                    入力があれば印刷レイアウトにも必ず表示する。 */}
                {m.proposalReason && (
                  <div className="px-4 py-1.5 border-b border-slate-200 text-[10px] text-slate-500">
                    提案が伸びない要因：{m.proposalReason}
                  </div>
                )}

                <div className="px-4 py-3 grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-[10px] font-bold text-slate-500 mb-1">診断結果</p>
                    <p className="text-[11px] leading-relaxed text-slate-600">{m.diagnosis.comment}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold text-slate-500 mb-1">今後の対策</p>
                    <p className="text-[11px] leading-relaxed text-slate-600 whitespace-pre-line">
                      {m.actionNote?.trim() ? m.actionNote : getMemberActionText(m.diagnosis.label)}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
          </>
        )}

      </section>

      {/* 診断コピペ用まとめ */}
      {hasMembers && (
        <section className="print-section space-y-4 print:space-y-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h2 className="text-xl font-bold border-l-4 border-indigo-600 pl-3 print:break-after-avoid">全体診断（コピペ用）</h2>
            <button
              type="button"
              onClick={() => void handleCopyDiagnosis()}
              className={`px-3 py-1.5 text-sm font-bold rounded-lg border transition-colors print:hidden ${
                copied
                  ? 'border-green-200 bg-green-50 text-green-700'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {copied ? 'コピーしました ✓' : 'テキストをコピー'}
            </button>
          </div>
          <div className="p-6 print:p-0 bg-white rounded-2xl border border-slate-100 print:border-0 space-y-2">
            {isEditing ? (
              <>
                <textarea
                  className="block w-full rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 text-xs leading-relaxed text-slate-900"
                  rows={10}
                  value={data.diagnosisSummaryText?.trim() ? data.diagnosisSummaryText : autoDiagnosisSummaryText}
                  onChange={(e) => updateHeaderField({ diagnosisSummaryText: e.target.value })}
                />
                {data.diagnosisSummaryText?.trim() && (
                  <button
                    type="button"
                    onClick={() => updateHeaderField({ diagnosisSummaryText: '' })}
                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline print:hidden"
                  >
                    自動生成に戻す
                  </button>
                )}
              </>
            ) : (
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-600 p-4 rounded-xl border border-dashed border-slate-200 max-h-80 overflow-y-auto print:max-h-none print:overflow-visible">
                {displayedDiagnosisSummaryText}
              </p>
            )}
          </div>
        </section>
      )}

      {/* フッター */}
      <footer className="border-t border-slate-100 pt-6 flex flex-col items-center gap-3 print:hidden">
        <label className="flex items-center gap-2 text-sm text-slate-500 cursor-pointer">
          <input
            type="checkbox"
            checked={sectionPerPage}
            onChange={(e) => setSectionPerPage(e.target.checked)}
            className="w-4 h-4 accent-indigo-600"
          />
          セクションごとに改ページする（印刷して配布する場合におすすめ）
        </label>
        <button
          type="button"
          onClick={handleDownloadPdf}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-500 transition-colors"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3v12" />
            <path d="M7 10l5 5 5-5" />
            <path d="M5 21h14" />
          </svg>
          PDFをダウンロード
        </button>
      </footer>
    </div>
  );
};

export default PerformanceReport;
