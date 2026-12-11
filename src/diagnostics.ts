// diagnostics.ts
// 要員ごとの提案〜面談〜オファーの実績から、傾向診断コメントを生成するロジック。
// 以前は「提案1・面談1・オファー0」のような完全一致パターンでのみ診断が出ていたため、
// デモデータ以外の実データでは診断が一切表示されなかった。
// ここでは比率ベースのルールに置き換え、任意の数値でも診断が出るようにしている。
// しきい値は事業判断で調整可能な値なので、定数として上部にまとめている。

import type { Diagnosis, MemberData } from './types';
import type { ReportPeriodRange, SalesPeriodInfo } from './salesPeriod';
import { formatPace, getSalesPeriodInfo, monthlyProposalPace } from './salesPeriod';

/** 提案数がこの件数未満の場合は、統計的に判断材料が不足しているとみなす */
export const MIN_SAMPLE_PROPOSALS = 3;

/** 面談数のうちオファーに至った割合がこれ以上なら「良好」と判断する */
export const OFFER_RATE_GOOD_THRESHOLD = 0.2;

/** 提案数のうち面談に至った割合がこれ未満なら「提案先ミスマッチ」の疑いと判断する（チーム全体の評価・ファネル分析に使用） */
export const INTERVIEW_RATE_LOW_THRESHOLD = 0.5;

/**
 * 要員個別の診断は、固定の絶対値（%）ではなく「チーム平均の面談移行率」に対する相対評価で行う。
 * 業種・時期によってチーム全体の面談移行率の水準自体が大きく変動するため、
 * 30%や50%といった固定しきい値では実データにおいて全員が同じ診断（例：全員「提案先ミスマッチ」）に
 * 一律で分類されてしまう問題があった。チーム平均と比較することで、平均が低い時期でも
 * 相対的に良い/悪いを個別に判定できるようにしている。
 */
/** チーム平均の面談移行率に対して、この比率未満なら明確な「提案先ミスマッチ」と判定する */
export const RELATIVE_INTERVIEW_SEVERE_RATIO = 0.5;
/** チーム平均の面談移行率に対して、この比率未満なら「改善余地あり」と判定する（severeとの間は軽度な課題） */
export const RELATIVE_INTERVIEW_LOW_RATIO = 1.0;

/**
 * 面談移行率の絶対的な下限水準。
 * 相対評価だけで判定すると、チーム全体が低調な月に「チーム平均は上回っているが実際は10%」という要員へ
 * 「書類段階は通過できている」という事実と食い違う診断が出てしまう。
 * この水準を下回る場合は、チーム平均との比較に関わらず書類（スキルシート）段階の課題として扱う。
 * 事業判断で調整可能な値。
 */
export const INTERVIEW_RATE_ABSOLUTE_FLOOR = 0.2;

/** 面談数がこの件数未満の場合、面談〜オファー段階の傾向を断定せず、その旨をコメントに添える */
export const MIN_SAMPLE_INTERVIEWS = 3;

export interface DiagnosisContext {
  /** チーム全体の面談移行率（面談数合計 ÷ 提案数合計）。個別診断の相対評価の基準値として使う */
  teamInterviewRate: number;
  /**
   * レポート期間（「2026/08/01〜2026/08/31」等の自由入力）から推定した開始日・終了日。
   * 要員の営業開始日／終了日と突き合わせ、「通期で営業できたのか、途中で終了したのか」を判定する。
   * 読み取れない場合はstart/endともnullでよい（その場合は営業日数だけで判断する）。
   */
  reportPeriod?: ReportPeriodRange;
}

const pct = (n: number) => `${(n * 100).toFixed(0)}%`;

/**
 * 診断ラベルの一覧。
 * ラベル文字列は ACTION_RECOMMENDATIONS のキー・UIのグルーピングキーを兼ねるため定数化している。
 *
 * 【命名の方針（2026-09 改定）】
 * このレポートは、営業代行を委託いただいているクライアント企業（要員の所属元）に対して
 * 「提案〜オファー獲得の過程でどこに課題があるか」を伝えるための資料である。そのため:
 *  - 「提案未実施」「判断材料不足」のように、営業代行側の稼働不足やツール不備を疑わせる表現は使わない。
 *    提案数が伸びない要因は「条件に合致する案件の母数」の問題として表現し、実際の要因は入力欄で明記する。
 *  - 「スキル・面談力OK」「スキルアンマッチ」のように要員の能力を断定する表現も使わない。
 *    書類段階（提案→面談）と面談段階（面談→オファー）は別の要因で決まるため、
 *    ラベルはファネル上のどこで止まっているかという事実に留め、原因の解釈はコメント側で述べる。
 */
export const DIAGNOSIS_LABELS = {
  /** 提案0件。合致する案件が確保できていない */
  noOpportunity: '提案機会なし',
  /** 提案が少数。評価できる母数に達していない */
  limitedOpportunity: '提案機会が限定的',
  /** オファー獲得済み（能力面は断定しない） */
  offerWon: 'オファー獲得',
  /** 提案はあるが面談0件。書類段階で止まっている */
  noInterview: '面談未到達',
  /** 面談移行率がチーム平均を大きく下回る */
  interviewRateLow: '面談移行が低位',
  /** 面談移行率がチーム平均をやや下回る */
  interviewRateSlightlyLow: '面談移行にやや課題',
  /** 面談は平均以上に取れているがオファー0件 */
  offerConversionIssue: 'オファー転換に課題',
  /**
   * 案件延長などで対象期間の途中で営業を終了した／途中から開始したため、
   * 提案数の絶対値では評価できないケース。
   * 「提案機会なし／限定的」と分類してしまうと、実際は期間が短かっただけなのに
   * 案件確保の問題として読まれてしまうため、専用のラベルを分けている。
   */
  shortSalesPeriod: '営業期間が短期',
} as const;

/**
 * 「提案が伸びない要因」(proposalReason) が入力されている場合、コメント末尾に補足する。
 * なぜ提案できていないかを明示しないと、読み手に営業活動の稼働不足やツール不備と
 * 受け取られかねないため、提案数が0件〜少数のケースでは要因の記載を優先的に反映する。
 */
function appendProposalReason(comment: string, m: MemberData): string {
  const reason = m.proposalReason?.trim();
  if (!reason) return comment;
  return `${comment}（要因：${reason}）`;
}

/**
 * 営業終了理由（closeReason）が入力されている場合、コメント末尾に補足する。
 * オファーに至らず終了したケースでは、推測ではなく実際の終了理由を診断に反映する。
 * すでにオファーが出ている（成約）ケースでは終了理由は付けない。
 */
function appendCloseReason(comment: string, m: MemberData): string {
  if (m.offers > 0) return comment;
  const reason = m.closeReason?.trim();
  if (!reason) return comment;
  return `${comment}（終了理由：${reason}）`;
}

/**
 * 営業期間の注記をコメント末尾に付ける。
 * 通期（レポート期間の頭から末まで）営業できていた要員には付けない。
 * 途中開始・途中終了の要員だけに付けることで、「提案数が少ないのは期間が短いからだ」という
 * 前提を読み手が判断できるようにする。
 */
function appendSalesPeriod(comment: string, sp: SalesPeriodInfo | null, proposals: number): string {
  if (!sp || !sp.isPartial) return comment;
  const pace = monthlyProposalPace(proposals, sp.days);
  const paceNote = proposals > 0 ? `・月換算${formatPace(pace)}件ペース` : '';
  return `${comment}（営業期間：${sp.label}の${sp.days}日間${paceNote}）`;
}

export function diagnoseMember(m: MemberData, context: DiagnosisContext): Diagnosis {
  const salesPeriod = getSalesPeriodInfo(m, context.reportPeriod);

  // withPeriodNote=false は、コメント本文ですでに営業期間に言及している診断（営業期間が短期）用。
  // 二重に「（営業期間：…）」が付くのを防ぐ。
  const finalize = (d: Diagnosis, withPeriodNote = true): Diagnosis => ({
    ...d,
    comment: withPeriodNote
      ? appendSalesPeriod(appendCloseReason(d.comment, m), salesPeriod, m.proposals)
      : appendCloseReason(d.comment, m),
  });

  const interviewRate = m.proposals > 0 ? m.interviews / m.proposals : 0;
  const offerRate = m.interviews > 0 ? m.offers / m.interviews : 0;
  const teamRate = context.teamInterviewRate;

  // 1. オファーが1件でもあれば、その時点で営業活動は完了（成約）とみなし最優先の高評価とする。
  //    提案数の多寡・営業期間の長短に関わらず、この判定を最初に行う
  //    （提案2社でオファー1件の要員が「提案機会が限定的」に分類されてしまうのを防ぐため）。
  //    オファーからの転換率の高低は、営業終了後の指標のため評価には使わない。
  //    ただし書類段階（面談移行率）が強かったのか、面談で挽回したのかは読み手にとって重要なため、
  //    能力を断定するラベルではなく事実のみのラベルとし、水準はコメントで示す。
  if (m.offers > 0) {
    // 面談を経ずにオファーへ至ったケース（書類のみで決まった等）は転換率を出しても意味がないため文面を分ける
    // 文体は、実際の利用者が書いたレポート（です・ます調、件数は「件」、事実→評価の順）に合わせている。
    const funnelNote =
      m.interviews > 0
        ? `提案${m.proposals}件・面談${m.interviews}件・オファー${m.offers}件（オファー獲得率${pct(offerRate)}）で、オファーを獲得しました。`
        : `提案${m.proposals}件でオファー${m.offers}件を獲得しました（面談の記録なし）。`;
    const stageNote =
      m.interviews === 0
        ? ''
        : teamRate > 0 && interviewRate < teamRate
          ? `面談移行率は${pct(interviewRate)}（チーム平均${pct(teamRate)}）と平均を下回るものの、面談からは着実にオファーにつなげています。スキルシートの訴求を強化できれば、さらに面談の機会を増やせると考えています。`
          : `面談移行率も${pct(interviewRate)}（チーム平均${pct(teamRate)}）と、書類段階から順調に進みました。`;
    return finalize({
      tone: 'success',
      label: DIAGNOSIS_LABELS.offerWon,
      comment: `${funnelNote}${stageNote}`,
    });
  }

  // 2. 営業期間そのものが短いケース。
  //    案件延長などで対象期間の途中で営業を終了した要員は、提案数の絶対値で見ると必ず少なくなる。
  //    「営業日数が2週間未満」または「月換算のペースでは評価に足る提案ができている」場合は、
  //    案件の母数の問題ではなく期間の問題として切り分ける（オファー獲得済みの要員は上で成功として返している）。
  if (salesPeriod && m.proposals < MIN_SAMPLE_PROPOSALS) {
    const pace = monthlyProposalPace(m.proposals, salesPeriod.days);
    const paceIsAdequate = pace >= MIN_SAMPLE_PROPOSALS;
    if (salesPeriod.isShort || paceIsAdequate) {
      const body = paceIsAdequate
        ? `営業期間は${salesPeriod.days}日間（${salesPeriod.label}）で、提案は${m.proposals}件でした。月換算では${formatPace(pace)}件ペースにあたり、提案数が少ないのは営業期間が短いためです。`
        : `営業期間が${salesPeriod.days}日間（${salesPeriod.label}）と短く、提案は${m.proposals}件でした。提案先の選定から提出までが一巡しておらず、提案数で評価できる段階ではありません。`;
      return finalize(
        {
          tone: 'neutral',
          label: DIAGNOSIS_LABELS.shortSalesPeriod,
          comment: appendProposalReason(body, m),
        },
        false
      );
    }
  }

  // 3. 提案が0件・少数のケースは、要員の能力ではなく「提案できる案件の母数」の問題として扱う。
  if (m.proposals === 0) {
    return finalize({
      tone: 'neutral',
      label: DIAGNOSIS_LABELS.noOpportunity,
      comment: appendProposalReason(
        '対象期間中は、条件に合致する案件がなく、提案に至りませんでした。想定単価・稼働条件・対応領域を見直すことで、提案できる案件を確保できる可能性があります。',
        m
      ),
    });
  }

  if (m.proposals < MIN_SAMPLE_PROPOSALS) {
    return finalize({
      tone: 'neutral',
      label: DIAGNOSIS_LABELS.limitedOpportunity,
      comment: appendProposalReason(
        `提案数が${m.proposals}件と少なく、接点がほとんど作れていません。条件に合致する案件が限られていたことが想定されます。`,
        m
      ),
    });
  }

  // 4. 面談が1件も獲得できていない → 書類（スキルシート）段階で止まっているケース
  if (m.interviews === 0) {
    return finalize({
      tone: 'warning',
      label: DIAGNOSIS_LABELS.noInterview,
      comment: `提案${m.proposals}件・面談0件で、書類段階で見送りとなっています。要件の経験年数・技術範囲に届かないと見られた、提案時点で案件が充足していた、希望案件が幅広くスキルシートの訴求が分散している、といった可能性があります。`,
    });
  }

  // 5. ここから先は面談移行率の評価。チーム平均との相対評価を基本としつつ、
  //    絶対水準の下限（INTERVIEW_RATE_ABSOLUTE_FLOOR）も併せて見る。
  //    相対評価のみだと、チーム全体が低調な月に「平均は上回るが実際は10%」という要員へ
  //    「書類段階は通過できている」という事実と食い違う診断が出てしまうため。
  const relativeRatio = teamRate > 0 ? interviewRate / teamRate : interviewRate > 0 ? Infinity : 0;

  if (interviewRate < INTERVIEW_RATE_ABSOLUTE_FLOOR) {
    const relativeNote =
      relativeRatio >= RELATIVE_INTERVIEW_LOW_RATIO
        ? `チーム平均${pct(teamRate)}は上回っているものの、水準としては低く、書類段階に課題が残っています。`
        : `チーム平均${pct(teamRate)}も下回っており、書類段階での訴求に課題があります。`;
    return finalize({
      tone: 'warning',
      label: DIAGNOSIS_LABELS.interviewRateLow,
      comment: `提案${m.proposals}件に対して面談${m.interviews}件（面談移行率${pct(interviewRate)}）でした。${relativeNote}案件の要件とスキルシートの訴求が合っていない可能性があります。`,
    });
  }

  if (relativeRatio < RELATIVE_INTERVIEW_SEVERE_RATIO) {
    return finalize({
      tone: 'warning',
      label: DIAGNOSIS_LABELS.interviewRateLow,
      comment: `提案${m.proposals}件に対して面談${m.interviews}件（面談移行率${pct(interviewRate)}）で、チーム平均${pct(teamRate)}を大きく下回っています。案件の要件とスキルシートの訴求が合っていない可能性があります。`,
    });
  }

  if (relativeRatio < RELATIVE_INTERVIEW_LOW_RATIO) {
    return finalize({
      tone: 'info',
      label: DIAGNOSIS_LABELS.interviewRateSlightlyLow,
      comment: `提案${m.proposals}件に対して面談${m.interviews}件（面談移行率${pct(interviewRate)}、チーム平均${pct(teamRate)}）でした。大きな問題ではありませんが、提案先を絞り込むことで面談移行率を高められると考えています。`,
    });
  }

  // 6. 書類段階は絶対水準・チーム平均の双方をクリアしているがオファーが1件もない
  //    → 課題は面談〜選考の段階にあると判断できる
  const sampleNote =
    m.interviews < MIN_SAMPLE_INTERVIEWS
      ? `ただし面談は${m.interviews}件と少ないため、次期の面談結果とあわせて判断します。`
      : '';
  return finalize({
    tone: 'info',
    label: DIAGNOSIS_LABELS.offerConversionIssue,
    comment: `提案${m.proposals}件に対して面談${m.interviews}件（面談移行率${pct(interviewRate)}、チーム平均${pct(teamRate)}以上）と、書類段階は通過できていますが、オファーには至っていません。面談での経歴の伝え方や、条件面のすり合わせに課題がある可能性があります。${sampleNote}`,
  });
}

export interface OverallTotals {
  totalProposals: number;
  totalInterviews: number;
  totalOffers: number;
}

/**
 * ヘッダーの「要約」欄が未入力のときに使う自動生成テキスト。
 * 以前は特定の会社向けに書かれた固定文（面談移行率95.2%等）がそのまま表示されていたが、
 * 実際の集計結果（面談移行率・オファー獲得率）から都度組み立てるようにした。
 * ユーザーが要約欄に文字を入力すればそちらが優先され、空に戻すと再び自動生成に戻る。
 */
export function buildAutoHeadline(totals: OverallTotals): string {
  const { totalProposals, totalInterviews, totalOffers } = totals;

  if (totalProposals === 0) {
    return '提案実績がまだありません。要員データを入力すると、実績に応じた要約がここに自動生成されます。';
  }

  const interviewRate = totalInterviews / totalProposals;
  const offerRate = totalInterviews > 0 ? totalOffers / totalInterviews : 0;
  const interviewPct = pct(interviewRate);
  const offerPct = pct(offerRate);

  const interviewGood = interviewRate >= INTERVIEW_RATE_LOW_THRESHOLD;
  const offerGood = totalOffers > 0 && offerRate >= OFFER_RATE_GOOD_THRESHOLD;

  // 実際の利用者が書いたサマリーに合わせ、「実績の事実 → 評価 → 次期の改善」の順に、です・ます調で書く。
  const result =
    totalOffers > 0
      ? `${totalProposals}件の提案を行い、面談${totalInterviews}件・オファー${totalOffers}件を獲得しました。`
      : `${totalProposals}件の提案を行いましたが、面談${totalInterviews}件・オファー${totalOffers}件という結果でした。`;

  if (interviewGood && offerGood) {
    return `${result}面談移行率（${interviewPct}）・オファー獲得率（${offerPct}）ともに良好な水準です。次期は、オファーに至った案件の特徴を整理し、他の要員の提案にも活かします。`;
  }
  if (interviewGood && !offerGood) {
    return `${result}面談移行率は${interviewPct}と高い水準ですが、オファー獲得率は${offerPct}にとどまり、面談からオファーにつなげる段階が課題と捉えています。次期は、要員ごとに面談での経歴の伝え方と条件面のすり合わせを見直します。`;
  }
  if (!interviewGood && offerGood) {
    return `${result}面談移行率は${interviewPct}と伸び悩んでいますが、面談からのオファー獲得率は${offerPct}と良好です。次期は、経歴との合致度が高い案件に提案先を絞り、面談の機会を増やします。`;
  }
  if (totalInterviews === 0) {
    return `${result}面談移行率・オファー獲得率ともに0%であり、重要な改善課題と捉えています。次期は、新着案件への即日提案と、要員ごとに訴求軸を絞った提案で改善します。`;
  }
  return `${result}面談移行率（${interviewPct}）・オファー獲得率（${offerPct}）ともに伸び悩んでおり、改善課題と捉えています。次期は、提案先の選定とスキルシートの訴求内容を見直します。`;
}

export function toneBadgeClasses(tone: DiagnosisToneLike): string {
  // whitespace-nowrap: 日本語は単語間にスペースがないため、幅の狭いセル内では
  // 文字の途中で改行されてしまう（例:「スキルアンマッチ」の「チ」だけ次行に落ちる）。
  // バッジは折り返さず1行で表示する。
  switch (tone) {
    case 'success':
      return 'whitespace-nowrap bg-green-50 text-green-800 border border-green-200';
    case 'warning':
      return 'whitespace-nowrap bg-amber-50 text-amber-800 border border-amber-200';
    case 'info':
      return 'whitespace-nowrap bg-indigo-50 text-indigo-700 border border-indigo-200';
    default:
      return 'whitespace-nowrap bg-slate-100 text-slate-600 border border-slate-200';
  }
}

/** ティア別カードの背景・左アクセント線のスタイル（toneBadgeClassesのカード版） */
export function toneCardClasses(tone: DiagnosisToneLike): string {
  switch (tone) {
    case 'success':
      return 'bg-green-50 border border-green-200 border-l-4 border-l-green-500 text-green-900';
    case 'warning':
      return 'bg-amber-50 border border-amber-200 border-l-4 border-l-amber-500 text-amber-900';
    case 'info':
      return 'bg-indigo-50 border border-indigo-200 border-l-4 border-l-indigo-500 text-indigo-900';
    default:
      return 'bg-slate-50 border border-slate-200 border-l-4 border-l-slate-400 text-slate-700';
  }
}

type DiagnosisToneLike = Diagnosis['tone'];

export interface RateEvaluation {
  tone: 'success' | 'warning';
  label: string;
}

/** ファネル分析の矢印部分で使う、しきい値ベースの良否判定 */
export function evaluateAbove(
  rate: number,
  threshold: number,
  goodLabel: string,
  badLabel: string
): RateEvaluation {
  return rate >= threshold ? { tone: 'success', label: goodLabel } : { tone: 'warning', label: badLabel };
}

/**
 * 診断ラベルごとの、チーム全体の「今後の対策」1項目分の文。
 * 実際の利用者が書いたレポートの【今後の改善策】に合わせ、「見出し：本文」の形で、
 * 本文は「〜する。」と言い切る短い文にしている。1項目＝1行で保持するため改行は入れないこと。
 */
export const ACTION_RECOMMENDATIONS: Record<string, string> = {
  [DIAGNOSIS_LABELS.offerWon]:
    '成功要因の横展開：オファーに至った案件の特徴と、面談で評価された点を整理し、他の要員の提案に活かす。',
  [DIAGNOSIS_LABELS.noInterview]:
    '訴求の最適化：要員ごとに訴求軸を絞り、希望案件のうち経歴との合致度が高いものから優先して提案する。スキルシートの冒頭に実績と資格を配置する。',
  [DIAGNOSIS_LABELS.interviewRateLow]:
    '提案先の見直し：案件の要件とスキルシートの訴求を突き合わせ、合致度が高い案件に提案先を絞る。',
  [DIAGNOSIS_LABELS.interviewRateSlightlyLow]:
    '提案先の絞り込み：要員の経歴・志向により合う案件に絞り、面談移行率を高める。',
  [DIAGNOSIS_LABELS.offerConversionIssue]:
    '面談対策の強化：想定質問への準備、経歴の伝え方、条件面の事前すり合わせを行い、面談からオファーへの転換を高める。',
  [DIAGNOSIS_LABELS.limitedOpportunity]:
    '提案数の確保：想定単価・稼働条件・勤務地を本人と確認し、条件を広げられる範囲で提案できる案件を増やす。',
  [DIAGNOSIS_LABELS.noOpportunity]:
    '提案できる案件の確保：想定単価・稼働条件・対応領域を本人と確認し、まず提案先となる案件を確保する。',
  [DIAGNOSIS_LABELS.shortSalesPeriod]:
    '営業開始の前倒し：営業期間が短い要員は提案数ではなく月換算のペースで評価し、次回は稼働終了予定日から逆算して営業を早めに始める。',
};

/**
 * 診断ラベルごとの、要員別の「今後の対策」。
 * 実際の利用者は要員ごとに2〜3項目の番号付きリストで具体策を書いているため、それに合わせて複数項目で持つ。
 */
export const MEMBER_ACTION_RECOMMENDATIONS: Record<string, string[]> = {
  [DIAGNOSIS_LABELS.offerWon]: ['オファーに至った案件の特徴と、面談で評価された点を整理し、他の要員の提案に活かす。'],
  [DIAGNOSIS_LABELS.noInterview]: [
    '訴求軸を1つに絞り、希望案件のうち経歴との合致度が高いものから優先して提案する。',
    '直近の主要実績と資格をスキルシートの冒頭に置き、古い案件は圧縮する。',
    '新着案件に即日提案し、案件の充足による見送りを減らす。',
  ],
  [DIAGNOSIS_LABELS.interviewRateLow]: [
    '案件の要件とスキルシートの訴求を突き合わせ、合致度が高い案件に提案先を絞る。',
    '強みとなる実績を、数字を添えてスキルシートの冒頭に置く。',
  ],
  [DIAGNOSIS_LABELS.interviewRateSlightlyLow]: ['経歴・志向により合う案件に提案先を絞り、面談移行率を高める。'],
  [DIAGNOSIS_LABELS.offerConversionIssue]: [
    '面談で聞かれやすい質問への回答と、経歴の伝え方を事前に準備する。',
    '単価・稼働条件などの条件面を、面談前にすり合わせる。',
  ],
  [DIAGNOSIS_LABELS.limitedOpportunity]: [
    '想定単価・稼働条件・勤務地を本人と確認し、条件を広げられる範囲で提案先を増やす。',
    '提案数の確保を優先し、新着案件に即日提案する。',
  ],
  [DIAGNOSIS_LABELS.noOpportunity]: ['想定単価・稼働条件・対応領域を本人と確認し、提案できる案件を確保する。'],
  [DIAGNOSIS_LABELS.shortSalesPeriod]: [
    '営業期間が短いため、提案数ではなく月換算のペースで評価する。',
    '次回は稼働終了予定日から逆算し、営業を早めに始める。',
  ],
};

/** 診断ラベル1件分の、チーム全体の対策文を返す（全体の「今後の対策」・全体診断で使う） */
export function getActionRecommendation(label: string): string {
  return ACTION_RECOMMENDATIONS[label] ?? `${label}：状況を確認し、必要な対策を検討する。`;
}

/**
 * 要員別詳細データの「今後の対策」欄に出す自動生成テキスト。
 * 複数項目は「1. 〜」形式で改行区切りにする（表示側は whitespace-pre-line で改行を反映する）。
 */
export function getMemberActionText(label: string): string {
  const items = MEMBER_ACTION_RECOMMENDATIONS[label] ?? ['状況を確認し、必要な対策を検討する。'];
  return items.length === 1 ? items[0] : items.map((s, i) => `${i + 1}. ${s}`).join('\n');
}

/** 実際に発生している診断ラベルの分だけ、重複なく対策リストを組み立てる */
export function buildActionPlan(groups: { label: string; entries?: unknown[] }[]): string[] {
  const seen = new Set<string>();
  const plan: string[] = [];
  // チーム全体の対策として、該当する要員が多い課題から並べ、成功事例の横展開は最後に置く
  const ordered = groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => {
      const aWon = a.g.label === DIAGNOSIS_LABELS.offerWon ? 1 : 0;
      const bWon = b.g.label === DIAGNOSIS_LABELS.offerWon ? 1 : 0;
      if (aWon !== bWon) return aWon - bWon;
      const diff = (b.g.entries?.length ?? 0) - (a.g.entries?.length ?? 0);
      return diff !== 0 ? diff : a.i - b.i;
    })
    .map((x) => x.g);
  for (const g of ordered) {
    if (seen.has(g.label)) continue;
    seen.add(g.label);
    plan.push(getActionRecommendation(g.label));
  }
  return plan;
}

export interface DiagnosisGroup {
  label: string;
  tone: DiagnosisToneLike;
  entries: { name: string; comment: string }[];
}

/** 同じ診断ラベルの要員をまとめて、コピペ用の要約セクションを作る */
export function groupDiagnoses(
  members: { name: string; diagnosis: Diagnosis }[]
): DiagnosisGroup[] {
  const order: string[] = [];
  const groups = new Map<string, DiagnosisGroup>();

  for (const m of members) {
    const key = m.diagnosis.label;
    if (!groups.has(key)) {
      groups.set(key, { label: key, tone: m.diagnosis.tone, entries: [] });
      order.push(key);
    }
    groups.get(key)!.entries.push({ name: m.name, comment: m.diagnosis.comment });
  }

  return order.map((key) => groups.get(key)!);
}

/**
 * 「全体診断（コピペ用）」セクションの中身を、チーム全体の総括テキストとして組み立てる。
 * 以前は要員別診断カードやコピー用リストで既に見せている「要員ごとのコメント」をそのまま列挙していたため、
 * 個別診断と内容が丸ごと重複していた。ここでは重複を避け、実績サマリー・診断内訳（人数）・
 * 今後の対策の3点に絞った、社外に送っても読みやすい総括文を自動生成する。
 */
export function buildOverallDiagnosisSummary(totals: OverallTotals, groups: DiagnosisGroup[]): string {
  const { totalProposals, totalInterviews, totalOffers } = totals;

  if (totalProposals === 0 || groups.length === 0) {
    return '提案実績がまだありません。要員データを入力すると、実績に応じた総括がここに自動生成されます。';
  }

  const interviewRate = totalInterviews / totalProposals;
  const offerRate = totalInterviews > 0 ? totalOffers / totalInterviews : 0;
  const memberCount = groups.reduce((sum, g) => sum + g.entries.length, 0);

  const overview = `対象要員${memberCount}名。提案${totalProposals}件、面談${totalInterviews}件・オファー${totalOffers}件、面談移行率${pct(interviewRate)}・オファー獲得率${pct(offerRate)}。`;

  const breakdown = groups
    .map((g) => `・${g.label}：${g.entries.length}名（${g.entries.map((e) => e.name).join('、')}）`)
    .join('\n');

  const actionPlan = buildActionPlan(groups);
  const actionText = actionPlan.map((a, i) => `${i + 1}. ${a}`).join('\n');

  return [overview, `【診断内訳】\n${breakdown}`, `【今後の改善策】\n${actionText}`].join('\n\n');
}

/** 「全体の傾向と対策」欄の、傾向1項目分 */
/** ファネル分析の表示（小数1桁）と揃える */
const pct1 = (n: number) => `${(n * 100).toFixed(1)}%`;

export interface OverallTrend {
  tone: DiagnosisToneLike;
  title: string;
  detail: string;
}

/**
 * 「全体の傾向と対策」欄の左側に出す、チーム全体の傾向。
 * 要員ごとの分類（要員別詳細データで見せている）を並べるのではなく、
 * 提案量 → 面談移行 → オファー獲得の順に、チーム全体としてどこが良く、どこで止まっているかを示す。
 * 最後に、同じ課題を抱える要員が多いものを「主な課題」としてまとめる。
 */
export function buildOverallTrends(
  totals: OverallTotals,
  groups: DiagnosisGroup[],
  offerMemberCount: number
): OverallTrend[] {
  const { totalProposals, totalInterviews, totalOffers } = totals;
  const memberCount = groups.reduce((sum, g) => sum + g.entries.length, 0);
  if (memberCount === 0) return [];

  const trends: OverallTrend[] = [];
  const average = totalProposals / memberCount;
  const averageText = Number.isInteger(average) ? `${average}` : average.toFixed(1);

  if (totalProposals === 0) {
    trends.push({
      tone: 'warning',
      title: '提案実績なし',
      detail: `対象要員${memberCount}名とも、今期は提案に至っていません。まずは提案できる案件の確保が課題です。`,
    });
    return trends;
  }

  const fewOpportunity = groups
    .filter((g) => g.label === DIAGNOSIS_LABELS.noOpportunity || g.label === DIAGNOSIS_LABELS.limitedOpportunity)
    .reduce((sum, g) => sum + g.entries.length, 0);
  trends.push({
    tone: fewOpportunity * 2 >= memberCount ? 'warning' : 'neutral',
    title: `提案${totalProposals}件（1名あたり平均${averageText}件）`,
    detail:
      fewOpportunity > 0
        ? `${memberCount}名中${fewOpportunity}名は提案が少なく、条件に合う案件の確保が課題です。`
        : `${memberCount}名とも、評価できる件数の提案ができています。`,
  });

  const interviewRate = totalInterviews / totalProposals;
  trends.push(
    interviewRate >= INTERVIEW_RATE_LOW_THRESHOLD
      ? {
          tone: 'success',
          title: `面談移行率 ${pct1(interviewRate)}`,
          detail: `提案${totalProposals}件のうち${totalInterviews}件が面談に進んでおり、書類段階は順調です。`,
        }
      : {
          tone: 'warning',
          title: `面談移行率 ${pct1(interviewRate)}`,
          detail:
            totalInterviews === 0
              ? `提案${totalProposals}件に対して面談に進めた案件がなく、書類段階で止まっています。`
              : `提案${totalProposals}件のうち面談に進めたのは${totalInterviews}件で、書類段階での見送りが多い状況です。`,
        }
  );

  if (totalInterviews > 0) {
    const offerRate = totalOffers / totalInterviews;
    trends.push(
      totalOffers > 0 && offerRate >= OFFER_RATE_GOOD_THRESHOLD
        ? {
            tone: 'success',
            title: `オファー獲得率 ${pct1(offerRate)}`,
            detail: `面談${totalInterviews}件から${totalOffers}件のオファーを獲得し、${memberCount}名中${offerMemberCount}名がオファーに至りました。`,
          }
        : {
            tone: 'warning',
            title: `オファー獲得率 ${pct1(offerRate)}`,
            detail:
              totalOffers === 0
                ? `面談${totalInterviews}件に進んだものの、オファーには至っていません。面談からの転換が課題です。`
                : `面談${totalInterviews}件に対してオファーは${totalOffers}件（${offerMemberCount}名）にとどまり、面談からの転換が課題です。`,
          }
    );
  }

  // 主な課題：オファー獲得以外で、該当する要員が最も多い分類
  const issues = groups.filter((g) => g.label !== DIAGNOSIS_LABELS.offerWon);
  if (issues.length > 0) {
    const top = [...issues].sort((a, b) => b.entries.length - a.entries.length)[0];
    trends.push({
      tone: 'info',
      title: '最も多い課題',
      detail: `「${top.label}」に該当する要員が${memberCount}名中${top.entries.length}名（${top.entries.map((e) => e.name).join('、')}）います。`,
    });
  }

  return trends;
}
