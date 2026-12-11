// StartScreen.tsx
// アプリの最初の画面。ファイルを用意しなくても、ここで直接データを入力してレポートを作れる。
//  1. 企業を選ぶ（または新しく追加する）
//  2. 前回入力した要員の名簿（名前・提案単価・支援費・営業開始日）が並ぶので、当月の数字だけを入力する
//  3. 「レポートを作成」で、企業の名簿とその月のレポートが保存され、レポート画面が開く
// 企業ごとの過去のレポートも、この画面から開ける。CSV/Excelからの読み込みは補助的に残している。

import { useCallback, useEffect, useState } from 'react';
import type { CsvImportResult } from './csv';
import type { MemberData, ReportSummaryData } from './types';
import FileImportPanel from './FileImportPanel';
import type { ReportDraft } from './draftStorage';
import { formatSavedAt } from './draftStorage';
import type { CompanyDetail, CompanySummary, RosterMember, SavedReport, SavedReportSummary } from './reportsApi';
import {
  createCompany,
  createReport,
  deleteCompany,
  deleteReport,
  getCompany,
  getReport,
  listCompanies,
  updateCompany,
} from './reportsApi';

const NEW_COMPANY = '__new__';
const FORM_DRAFT_KEY = 'ssp-start-form-v1';

interface StartScreenProps {
  /** 前回選んでいた企業（レポート画面から戻ったときに選び直さなくて済むように） */
  initialCompanyId: string | null;
  onCompanyChange: (companyId: string | null) => void;
  /** 保存済み（または今作成した）レポートを開く */
  onOpenReport: (report: SavedReport, startInEditMode: boolean) => void;
  onOpenSample: () => void;
  /** 保存サーバーに保存できていないレポート画面の作業の控え */
  draft?: ReportDraft | null;
  onResumeDraft?: () => void;
  onDiscardDraft?: () => void;
}

interface FormState {
  period: string;
  providerName: string;
  members: MemberData[];
}

type LoadState<T> = { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; message: string };

function newId(): string {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `m-${Date.now()}-${Math.random()}`;
}

function emptyMember(index: number): MemberData {
  return { id: newId(), name: `要員${index}`, proposals: 0, interviews: 0, offers: 0, unitPrice: 0, supportFee: 0 };
}

/** 企業の名簿から、当月入力用の行を作る（数字は0から） */
function membersFromRoster(roster: RosterMember[]): MemberData[] {
  if (roster.length === 0) return [emptyMember(1)];
  return roster.map((r) => ({
    id: r.id || newId(),
    name: r.name,
    proposals: 0,
    interviews: 0,
    offers: 0,
    unitPrice: 0,
    supportFee: r.supportFee ?? 0,
    proposalUnitPrice: r.proposalUnitPrice,
    salesStartDate: r.salesStartDate,
  }));
}

function toRoster(members: MemberData[]): RosterMember[] {
  return members.map((m) => ({
    id: m.id,
    name: m.name.trim(),
    proposalUnitPrice: m.proposalUnitPrice || undefined,
    supportFee: m.supportFee || undefined,
    salesStartDate: m.salesStartDate || undefined,
  }));
}

// 入力途中で画面が閉じても消えないよう、入力欄の内容を企業ごとにこのブラウザへ控えておく
interface FormDraft extends FormState {
  companyKey: string;
}

function loadFormDraft(companyKey: string): FormState | null {
  try {
    const raw = window.localStorage.getItem(FORM_DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as FormDraft;
    if (d.companyKey !== companyKey || !Array.isArray(d.members)) return null;
    return { period: d.period ?? '', providerName: d.providerName ?? '', members: d.members };
  } catch {
    return null;
  }
}

function saveFormDraft(companyKey: string, form: FormState) {
  try {
    window.localStorage.setItem(FORM_DRAFT_KEY, JSON.stringify({ ...form, companyKey }));
  } catch {
    // 保存できない環境では控えを残さないだけ
  }
}

function clearFormDraft() {
  try {
    window.localStorage.removeItem(FORM_DRAFT_KEY);
  } catch {
    // 何もしない
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const inputClass = 'w-full rounded border border-slate-200 px-2 py-1.5 text-sm focus:border-indigo-400 focus:outline-none';
const numberClass = `${inputClass} text-right tabular-nums`;

/** 0 は空欄で表示し、入力しやすくする（空欄のままなら0として扱う） */
function NumberInput({
  value,
  onChange,
  label,
  placeholder = '0',
}: {
  value: number | undefined;
  onChange: (v: number) => void;
  label: string;
  placeholder?: string;
}) {
  return (
    <input
      type="number"
      min={0}
      inputMode="numeric"
      aria-label={label}
      className={numberClass}
      value={value ? value : ''}
      placeholder={placeholder}
      onChange={(e) => {
        const n = Number(e.target.value);
        onChange(Number.isFinite(n) && n > 0 ? n : 0);
      }}
    />
  );
}

const StartScreen: React.FC<StartScreenProps> = ({
  initialCompanyId,
  onCompanyChange,
  onOpenReport,
  onOpenSample,
  draft,
  onResumeDraft,
  onDiscardDraft,
}) => {
  const [companies, setCompanies] = useState<LoadState<CompanySummary[]>>({ status: 'loading' });
  const [selected, setSelected] = useState<string>(initialCompanyId ?? '');
  const [newCompanyName, setNewCompanyName] = useState('');
  const [detail, setDetail] = useState<LoadState<{ company: CompanyDetail; reports: SavedReportSummary[] }> | null>(null);
  const [form, setForm] = useState<FormState>({ period: '', providerName: '', members: [emptyMember(1)] });
  const [openDetails, setOpenDetails] = useState<Record<string, boolean>>({});
  const [showFileImport, setShowFileImport] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const refreshCompanies = useCallback(async () => {
    try {
      const list = await listCompanies();
      setCompanies({ status: 'ok', value: list });
      return list;
    } catch (e) {
      setCompanies({ status: 'error', message: errorMessage(e) });
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshCompanies().then((list) => {
      if (!list) return;
      setSelected((current) => {
        // 前回選んでいた企業が、他の人に削除されていたら選び直してもらう
        if (current && current !== NEW_COMPANY && !list.some((c) => c.id === current)) return list.length === 0 ? NEW_COMPANY : '';
        // まだ1社も無いときは、すぐ入力を始められるように「新しい企業を追加」を開いておく
        if (!current && list.length === 0) return NEW_COMPANY;
        return current;
      });
    });
  }, [refreshCompanies]);

  // 企業を選んだら、その企業の名簿と過去のレポートを読み込み、入力欄を用意する
  const loadCompany = useCallback(async (companyId: string) => {
    setDetail({ status: 'loading' });
    try {
      const value = await getCompany(companyId);
      setDetail({ status: 'ok', value });
      const saved = loadFormDraft(companyId);
      setForm(
        saved ?? {
          period: '',
          providerName: value.company.providerName,
          members: membersFromRoster(value.company.members),
        }
      );
    } catch (e) {
      setDetail({ status: 'error', message: errorMessage(e) });
    }
  }, []);

  useEffect(() => {
    setFormError(null);
    setOpenDetails({});
    if (!selected) {
      setDetail(null);
      return;
    }
    if (selected === NEW_COMPANY) {
      setDetail(null);
      setForm(loadFormDraft(NEW_COMPANY) ?? { period: '', providerName: '', members: [emptyMember(1)] });
      return;
    }
    void loadCompany(selected);
  }, [selected, loadCompany]);

  const selectCompany = (value: string) => {
    setSelected(value);
    onCompanyChange(value && value !== NEW_COMPANY ? value : null);
  };

  const updateForm = (patch: Partial<FormState>) => {
    setForm((prev) => {
      const next = { ...prev, ...patch };
      if (selected) saveFormDraft(selected, next);
      return next;
    });
  };

  const updateMember = (id: string, patch: Partial<MemberData>) =>
    updateForm({ members: form.members.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const addMember = () => updateForm({ members: [...form.members, emptyMember(form.members.length + 1)] });
  const removeMember = (id: string) => {
    const m = form.members.find((x) => x.id === id);
    if (!window.confirm(`「${m?.name || 'この要員'}」を入力欄から外しますか？\n（レポートを作成すると、次回からこの企業の名簿にも表示されなくなります）`)) return;
    updateForm({ members: form.members.filter((x) => x.id !== id) });
  };

  const handleImported = (result: CsvImportResult) => {
    if (!selected && result.clientName) {
      setSelected(NEW_COMPANY);
      setNewCompanyName(result.clientName);
    }
    updateForm({ period: result.period ?? form.period, members: result.members });
    setShowFileImport(false);
  };

  const company = detail?.status === 'ok' ? detail.value.company : null;
  const reports = detail?.status === 'ok' ? detail.value.reports : [];
  const companyName = selected === NEW_COMPANY ? newCompanyName.trim() : (company?.name ?? '');
  const formReady = selected === NEW_COMPANY || (selected !== '' && detail?.status === 'ok');

  const handleCreate = async () => {
    setFormError(null);
    if (!companyName) {
      setFormError('企業名を入力してください。');
      return;
    }
    const members = form.members.filter((m) => m.name.trim());
    if (members.length === 0) {
      setFormError('要員を1名以上入力してください（名前が空の行は保存されません）。');
      return;
    }
    if (!form.period.trim() && !window.confirm('対象期間が空欄です。このまま作成しますか？')) return;
    const samePeriod = reports.find((r) => r.period.trim() && r.period.trim() === form.period.trim());
    if (samePeriod && !window.confirm(`「${form.period.trim()}」のレポートはすでにあります。もう1件新しく作成しますか？\n（既存のレポートを直す場合は、下の一覧から「開く」を押してください）`)) {
      return;
    }

    setBusy('レポートを作成しています…');
    try {
      const roster = toRoster(members);
      const providerName = form.providerName.trim();
      const saved =
        selected === NEW_COMPANY
          ? await createCompany({ name: companyName, providerName, members: roster })
          : await updateCompany(selected, { name: companyName, providerName, members: roster });

      const data: ReportSummaryData = {
        clientName: saved.name,
        period: form.period.trim(),
        headline: '',
        providerName: providerName || undefined,
        members: members.map((m) => ({ ...m, name: m.name.trim() })),
      };
      const created = await createReport(data, { companyId: saved.id });
      clearFormDraft();
      onCompanyChange(saved.id);
      onOpenReport({ ...created, data }, false);
    } catch (e) {
      setFormError(`作成できませんでした：${errorMessage(e)}`);
      void refreshCompanies();
    } finally {
      setBusy(null);
    }
  };

  const handleOpen = async (id: string) => {
    setBusy('レポートを開いています…');
    try {
      onOpenReport(await getReport(id), false);
    } catch (e) {
      window.alert(`レポートを開けませんでした。\n${errorMessage(e)}`);
      if (selected && selected !== NEW_COMPANY) void loadCompany(selected);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteReport = async (r: SavedReportSummary) => {
    if (!window.confirm(`「${r.period || '期間未設定'}」のレポートを削除しますか？\nチーム全員の一覧から消え、元に戻せません。`)) return;
    try {
      await deleteReport(r.id);
    } catch (e) {
      window.alert(`削除できませんでした。\n${errorMessage(e)}`);
    }
    if (selected && selected !== NEW_COMPANY) void loadCompany(selected);
    void refreshCompanies();
  };

  const handleDeleteCompany = async () => {
    if (!company) return;
    if (
      !window.confirm(
        `「${company.name}」を削除しますか？\nこの企業の要員の名簿と、レポート${reports.length}件がすべて削除され、元に戻せません。`
      )
    ) {
      return;
    }
    try {
      await deleteCompany(company.id);
      clearFormDraft();
      selectCompany('');
      void refreshCompanies();
    } catch (e) {
      window.alert(`削除できませんでした。\n${errorMessage(e)}`);
    }
  };

  const companyList = companies.status === 'ok' ? companies.value : [];

  return (
    <div className="min-h-screen bg-slate-100 p-6 flex justify-center">
      <div className="max-w-5xl w-full space-y-6 py-4">
        <div className="text-center">
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">SSP（SES）レポート</h1>
          <p className="mt-1 text-sm text-slate-500">企業を選んで、当月の実績を入力してください</p>
        </div>

        {busy && <p className="rounded-lg bg-slate-900 px-4 py-2 text-center text-sm font-semibold text-white">{busy}</p>}

        {draft && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3">
            <div>
              <p className="text-sm font-bold text-amber-900">保存されていない作業があります</p>
              <p className="mt-1 text-xs text-amber-800">
                {(draft.data.clientName ?? '').trim() || '顧客名未設定'}
                {(draft.data.period ?? '').trim() && `（${(draft.data.period ?? '').trim()}）`}・要員{draft.data.members.length}名
                {formatSavedAt(draft.savedAt) && `（${formatSavedAt(draft.savedAt)} 時点）`}
              </p>
              <p className="mt-1 text-[11px] text-amber-800/80">
                レポート画面で編集中に、通信が切れた・画面が閉じたなどで保存できなかった内容です。このブラウザにだけ残っています。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onResumeDraft}
                disabled={Boolean(busy)}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50"
              >
                続きから再開して保存する
              </button>
              <button
                type="button"
                onClick={onDiscardDraft}
                disabled={Boolean(busy)}
                className="px-3 py-2 text-sm font-semibold rounded-lg border border-amber-200 bg-white text-slate-500 hover:bg-slate-50 disabled:opacity-50"
              >
                破棄する
              </button>
            </div>
          </div>
        )}

        {/* 1. 企業を選ぶ */}
        <section className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-4">
          <h2 className="text-base font-bold text-slate-900">1. 企業</h2>
          {companies.status === 'error' && (
            <div className="rounded-lg border border-red-100 bg-red-50 p-3 text-xs text-red-700 space-y-1">
              <p>企業の一覧を読み込めませんでした：{companies.message}</p>
              <button type="button" onClick={() => void refreshCompanies()} className="font-semibold underline">
                もう一度読み込む
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="企業"
              value={selected}
              onChange={(e) => selectCompany(e.target.value)}
              disabled={companies.status === 'loading' || Boolean(busy)}
              className="min-w-64 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold"
            >
              <option value="">{companies.status === 'loading' ? '読み込み中…' : '企業を選んでください'}</option>
              {companyList.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.lastPeriod ? `（最新：${c.lastPeriod}）` : ''}
                </option>
              ))}
              <option value={NEW_COMPANY}>＋ 新しい企業を追加</option>
            </select>
            {selected === NEW_COMPANY && (
              <input
                aria-label="新しい企業名"
                value={newCompanyName}
                onChange={(e) => setNewCompanyName(e.target.value)}
                placeholder="例）DXインキュベーション株式会社"
                className="flex-1 min-w-64 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                autoFocus
              />
            )}
          </div>
          {detail?.status === 'error' && <p className="text-xs text-red-600">企業の情報を読み込めませんでした：{detail.message}</p>}
        </section>

        {/* 2. 当月の実績を入力する */}
        {formReady && (
          <section className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="text-base font-bold text-slate-900">2. 当月の実績を入力</h2>
              <button
                type="button"
                onClick={() => setShowFileImport((v) => !v)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 underline"
              >
                {showFileImport ? 'ファイルからの読み込みを閉じる' : 'CSV/Excelファイルから読み込む'}
              </button>
            </div>

            {showFileImport && <FileImportPanel onImported={handleImported} />}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="text-xs font-bold text-slate-500">対象期間</span>
                <input
                  value={form.period}
                  onChange={(e) => updateForm({ period: e.target.value })}
                  placeholder="例）2026.12.1 - 2026.12.31"
                  className={`${inputClass} mt-1`}
                />
              </label>
              <label className="block">
                <span className="text-xs font-bold text-slate-500">作成会社名（表紙用・任意）</span>
                <input
                  value={form.providerName}
                  onChange={(e) => updateForm({ providerName: e.target.value })}
                  placeholder="例）ネイバーズ株式会社"
                  className={`${inputClass} mt-1`}
                />
              </label>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-sm">
                <thead>
                  <tr className="text-left text-[11px] font-bold text-slate-500 border-b border-slate-200">
                    <th className="py-2 pr-2 w-40">要員名</th>
                    <th className="py-2 px-1 w-20 text-right">提案</th>
                    <th className="py-2 px-1 w-20 text-right">面談</th>
                    <th className="py-2 px-1 w-20 text-right">オファー</th>
                    <th className="py-2 px-1 w-28 text-right">提案単価</th>
                    <th className="py-2 px-1 w-28 text-right">オファー単価</th>
                    <th className="py-2 px-1 w-24 text-right">支援費</th>
                    <th className="py-2 pl-2 w-28"></th>
                  </tr>
                </thead>
                <tbody>
                  {form.members.map((m) => {
                    const detailsOpen = openDetails[m.id] ?? false;
                    const hasDetails = Boolean(m.salesStartDate || m.salesEndDate || m.closeReason || m.proposalReason);
                    return (
                      <FragmentRow key={m.id}>
                        <tr className="border-b border-slate-100 align-middle">
                          <td className="py-2 pr-2">
                            <input
                              aria-label="要員名"
                              value={m.name}
                              onChange={(e) => updateMember(m.id, { name: e.target.value })}
                              className={inputClass}
                            />
                          </td>
                          <td className="py-2 px-1">
                            <NumberInput label="提案" value={m.proposals} onChange={(v) => updateMember(m.id, { proposals: v })} />
                          </td>
                          <td className="py-2 px-1">
                            <NumberInput label="面談" value={m.interviews} onChange={(v) => updateMember(m.id, { interviews: v })} />
                          </td>
                          <td className="py-2 px-1">
                            <NumberInput label="オファー" value={m.offers} onChange={(v) => updateMember(m.id, { offers: v })} />
                          </td>
                          <td className="py-2 px-1">
                            <NumberInput
                              label="提案単価"
                              placeholder="任意"
                              value={m.proposalUnitPrice}
                              onChange={(v) => updateMember(m.id, { proposalUnitPrice: v || undefined })}
                            />
                          </td>
                          <td className="py-2 px-1">
                            <NumberInput
                              label="オファー単価"
                              placeholder={m.offers > 0 ? '入力' : '—'}
                              value={m.unitPrice}
                              onChange={(v) => updateMember(m.id, { unitPrice: v })}
                            />
                          </td>
                          <td className="py-2 px-1">
                            <NumberInput label="支援費" value={m.supportFee} onChange={(v) => updateMember(m.id, { supportFee: v })} />
                          </td>
                          <td className="py-2 pl-2 whitespace-nowrap text-right">
                            <button
                              type="button"
                              onClick={() => setOpenDetails((prev) => ({ ...prev, [m.id]: !detailsOpen }))}
                              className={`text-xs font-semibold underline ${hasDetails ? 'text-indigo-600' : 'text-slate-400'} hover:text-slate-700`}
                            >
                              {detailsOpen ? '詳細を閉じる' : '詳細'}
                            </button>
                            <button
                              type="button"
                              onClick={() => removeMember(m.id)}
                              className="ml-3 text-xs font-semibold text-red-500 hover:text-red-700"
                            >
                              外す
                            </button>
                          </td>
                        </tr>
                        {detailsOpen && (
                          <tr className="border-b border-slate-100 bg-slate-50/60">
                            <td colSpan={8} className="px-2 py-3">
                              <div className="grid gap-3 sm:grid-cols-4">
                                <label className="block">
                                  <span className="text-[11px] font-bold text-slate-500">営業開始日</span>
                                  <input
                                    type="date"
                                    value={m.salesStartDate ?? ''}
                                    onChange={(e) => updateMember(m.id, { salesStartDate: e.target.value || undefined })}
                                    className={`${inputClass} mt-1`}
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[11px] font-bold text-slate-500">営業終了日（空欄なら期間末まで）</span>
                                  <input
                                    type="date"
                                    value={m.salesEndDate ?? ''}
                                    onChange={(e) => updateMember(m.id, { salesEndDate: e.target.value || undefined })}
                                    className={`${inputClass} mt-1`}
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[11px] font-bold text-slate-500">営業終了理由</span>
                                  <input
                                    value={m.closeReason ?? ''}
                                    onChange={(e) => updateMember(m.id, { closeReason: e.target.value || undefined })}
                                    placeholder="任意（例：オファー確定の為）"
                                    className={`${inputClass} mt-1`}
                                  />
                                </label>
                                <label className="block">
                                  <span className="text-[11px] font-bold text-slate-500">提案が伸びない要因</span>
                                  <input
                                    value={m.proposalReason ?? ''}
                                    onChange={(e) => updateMember(m.id, { proposalReason: e.target.value || undefined })}
                                    placeholder="任意（例：想定単価に合う案件が少ない）"
                                    className={`${inputClass} mt-1`}
                                  />
                                </label>
                              </div>
                            </td>
                          </tr>
                        )}
                      </FragmentRow>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <button
              type="button"
              onClick={addMember}
              className="px-3 py-1.5 text-sm font-semibold rounded-lg border border-dashed border-slate-300 text-slate-600 hover:bg-slate-50"
            >
              ＋ 要員を追加
            </button>

            <p className="text-[11px] text-slate-400">
              要員の名前・提案単価・支援費・営業開始日は企業ごとに保存され、次回この企業を選ぶと入った状態で表示されます。
              診断コメントや今後の対策は、作成後のレポート画面で自動生成され、編集もできます。
            </p>

            {formError && <p className="rounded-lg bg-red-50 border border-red-100 p-3 text-sm text-red-700">{formError}</p>}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void handleCreate()}
                disabled={Boolean(busy)}
                className="px-6 py-2.5 text-sm font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                レポートを作成
              </button>
            </div>
          </section>
        )}

        {/* 3. この企業の過去のレポート */}
        {company && (
          <section className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-bold text-slate-900">{company.name} のレポート</h2>
              <button
                type="button"
                onClick={() => void handleDeleteCompany()}
                className="text-xs font-semibold text-slate-400 hover:text-red-600 underline"
              >
                この企業を削除
              </button>
            </div>
            {reports.length === 0 ? (
              <p className="text-sm text-slate-500">まだレポートはありません。上の入力欄から作成してください。</p>
            ) : (
              <ul className="divide-y divide-slate-100 border-y border-slate-100">
                {reports.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-800">{r.period.trim() || '期間未設定'}</p>
                      <p className="text-xs text-slate-400">
                        {formatSavedAt(r.updatedAt)} 更新{r.updatedBy && `（${r.updatedBy.split('@')[0]}）`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleOpen(r.id)}
                      disabled={Boolean(busy)}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-50"
                    >
                      開く
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteReport(r)}
                      disabled={Boolean(busy)}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-100 text-red-600 hover:bg-red-50 disabled:opacity-50"
                    >
                      削除
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <p className="text-center">
          <button type="button" onClick={onOpenSample} className="text-sm font-semibold text-slate-500 hover:text-slate-800 underline">
            サンプルデータで試す
          </button>
        </p>
      </div>
    </div>
  );
};

/** tbody の中で、1要員分の2行（数字の行・詳細の行）をまとめるための入れ物 */
function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

export default StartScreen;
