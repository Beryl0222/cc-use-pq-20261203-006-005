
import {
  evidenceWeightByKind, languages,
  type Catalogue, type Entity, type IdentityBook, type IdentityEvidence,
  type IdentitySplit, type Language,
} from '../contract/model.js';
import type {ReadBook, Reading} from '../linguistics/analyse.js';
import type {Mention} from '../linguistics/link.js';
import type {SegmentPair} from '../matching/align.js';

/** 单条提及/说法在身份拆分后的去向。 */
export type ResolutionVerdict = 'resolved' | 'ambiguous' | 'unaffected';

export interface ReasonedEvidence {
  id: string;
  kind: IdentityEvidence['kind'];
  weight: ReturnType<typeof weightOf>;
  supports: string | null;
  work: string | null;
  quotation: string;
  qualified: boolean;
  /** 该条证据为何没有资格参与互证。 */
  disqualification: string | null;
}

function weightOf(kind: IdentityEvidence['kind']) {
  return evidenceWeightByKind[kind];
}

export interface IdentityAuditEntry {
  language: Language;
  passage: string;
  kind: 'mention' | 'claim';
  span: {start: number; end: number; quote: string};
  work: string | null;
  from: string;
  verdict: ResolutionVerdict;
  target: string | null;
  split: string | null;
  qualifiedEvidence: ReasonedEvidence[];
  rejectedEvidence: ReasonedEvidence[];
  reason: string;
}

export interface PairGrounding {
  id: string;
  section: string;
  zh: string[];
  fr: string[];
  /** 不依赖共用人名、仍可支持配对的共同实体（作品/材质/形制）。 */
  independentGrounds: string[];
  /** 旧配对仅靠共用人名成立，因此不能自动继承作者结论。 */
  authorOnly: boolean;
  retained: boolean;
  reason: string;
}

interface SplitResolution {
  split: IdentitySplit;
  direct: IdentityEvidence[];
  usable: IdentityEvidence[];
  rejected: IdentityEvidence[];
}

/**
 * 围绕身份册解析旧合并人名。证明能力分级：
 * direct（本人留名手写卡）可独立定位；derivative（后录名单）只能在已有直接证据或
 * 作品/年代区分时配合使用；inadmissible（译稿称谓）永远不具备互证资格。
 */
export class IdentityResolver {
  private readonly records = new Map<string, IdentityBook['records'][number]>();
  private readonly evidence = new Map<string, IdentityEvidence>();
  private readonly splitsByFrom = new Map<string, IdentitySplit[]>();
  private readonly entityById = new Map<string, Entity>();
  readonly book: IdentityBook | undefined;

  constructor(private readonly catalogue: Catalogue) {
    this.catalogue.entities.forEach(e => this.entityById.set(e.id, e));
    const book = catalogue.identities;
    if (!book) return;
    this.book = book;
    book.records.forEach(r => this.records.set(r.id, r));
    book.evidence.forEach(e => this.evidence.set(e.id, e));
    for (const split of book.splits) {
      const list = this.splitsByFrom.get(split.from) ?? [];
      list.push(split);
      this.splitsByFrom.set(split.from, list);
    }
  }

  get hasBook(): boolean {
    return this.book !== undefined;
  }

  isLegacy(id: string): boolean {
    return this.records.get(id)?.legacy ?? false;
  }

  private describe(evidence: IdentityEvidence): ReasonedEvidence {
    const weight = weightOf(evidence.kind);
    let disqualification: string | null = null;
    if (weight === 'inadmissible') {
      disqualification = '译稿称谓只保存旧刊写法，不能让两条材料互相确证。';
    } else if (weight === 'derivative') {
      disqualification = '后录名单转引旧登记，单独不足以定位作者。';
    }
    return {
      id: evidence.id,
      kind: evidence.kind,
      weight,
      supports: evidence.supports,
      work: evidence.work,
      quotation: evidence.quotation,
      qualified: disqualification === null,
      disqualification,
    };
  }

  /**
   * 解析一条旧合并人名（在指定作品的作者说法中）。
   * 只有直接证据，或直接证据配合作品/年代区分指向唯一作者时才 resolved；
   * 仅有后录名单或材料互相指认时保留 ambiguous。
   */
  private resolveSplit(from: string, work: string | null): SplitResolution | null {
    const candidates = this.splitsByFrom.get(from);
    if (!candidates?.length) return null;
    const split = candidates[0];
    const cited = split.evidence.map(id => this.evidence.get(id)!);
    const about = (e: IdentityEvidence) => e.work === null || work === null || e.work === work;
    const scoped = cited.filter(about);
    const direct = scoped.filter(e => weightOf(e.kind) === 'direct' && e.supports !== null);
    const derivative = scoped.filter(e => weightOf(e.kind) === 'derivative');
    const rejected = scoped.filter(e => weightOf(e.kind) === 'inadmissible');
    const usable = [...direct, ...derivative];
    return {split, direct, usable, rejected};
  }

  /**
   * 判定作品 work 下旧人名 from 的作者归属。
   * 返回目标作者；无法唯一定位时返回 null（保留歧义）。
   */
  resolveAuthor(from: string, work: string | null): {
    target: string | null; verdict: Exclude<ResolutionVerdict, 'unaffected'>;
    split: IdentitySplit | null; direct: IdentityEvidence[]; usable: IdentityEvidence[];
    rejected: IdentityEvidence[]; reason: string;
  } {
    const result = this.resolveSplit(from, work);
    if (!result) {
      return {
        target: null, verdict: 'ambiguous', split: null, direct: [], usable: [], rejected: [],
        reason: '旧合并记录没有可对应的拆分，保留歧义待人工核对。',
      };
    }
    const {split, direct, usable, rejected} = result;
    const directTargets = new Set(direct.map(e => e.supports!));
    if (directTargets.size === 1) {
      const target = [...directTargets][0];
      return {
        target, verdict: 'resolved', split, direct, usable, rejected,
        reason: '本人留名手写卡结合作品/年代区分，唯一指向该作者。',
      };
    }
    const derivativeTargets = new Set(
      usable.filter(e => weightOf(e.kind) === 'derivative' && e.supports !== null).map(e => e.supports!),
    );
    if (split.status === 'confirmed' && derivativeTargets.size === 1 && direct.length === 0) {
      // 后录名单本身不能定位；即使拆分整体已确证，也必须存在直接证据才可自动迁移。
      return {
        target: null, verdict: 'ambiguous', split, direct, usable, rejected,
        reason: '只有后录名单指认，缺少本人留名手写卡，不能自动定位作者。',
      };
    }
    return {
      target: null, verdict: 'ambiguous', split, direct, usable, rejected,
      reason: '现有材料无法在两位同姓名作者间唯一定位，保留歧义。',
    };
  }

  private personTargets(mention: Mention): string[] {
    return mention.candidates.filter(id => this.entityById.get(id)?.kind === 'person');
  }

  /** 对整册做身份审计，列出每个旧合并人名提及和每条作者说法的去向与证据链。 */
  audit(readings: ReadBook): IdentityAuditEntry[] {
    const entries: IdentityAuditEntry[] = [];
    if (!this.book) return entries;
    const push = (
      reading: Reading, kind: IdentityAuditEntry['kind'], quote: IdentityAuditEntry['span'],
      work: string | null, from: string,
    ) => {
      const outcome = this.resolveAuthor(from, work);
      const verdict: ResolutionVerdict = outcome.verdict;
      entries.push({
        language: reading.language,
        passage: reading.passage.id,
        kind,
        span: quote,
        work,
        from,
        verdict,
        target: outcome.target,
        split: outcome.split?.id ?? null,
        qualifiedEvidence: outcome.usable.map(e => this.describe(e)),
        rejectedEvidence: outcome.rejected.map(e => this.describe(e)),
        reason: outcome.reason,
      });
    };
    for (const language of languages) {
      for (const reading of readings[language]) {
        // 旧人名的原始提及（保留可检索，同时标注拆分后的解释）。
        for (const mention of reading.mentions) {
          const legacy = this.personTargets(mention).find(id => this.isLegacy(id));
          if (!legacy) continue;
          const workClaim = reading.claims.find(c => c.predicate === 'author' && c.work);
          push(reading, 'mention', {
            start: mention.span.start, end: mention.span.end, quote: mention.span.quote,
          }, workClaim?.work ?? null, legacy);
        }
        // 作者说法：其目标若是旧合并人名，按作品解析。
        for (const claim of reading.claims) {
          if (claim.predicate !== 'author' || !claim.target || !this.isLegacy(claim.target)) continue;
          push(reading, 'claim', {
            start: claim.signal.start, end: claim.signal.end, quote: claim.signal.quote,
          }, claim.work, claim.target);
        }
      }
    }
    return entries;
  }

  /**
   * 检验旧双语配对在人名分裂后是否仍有独立保留依据。
   * 作者人名信号一律排除：不能再借旧对照自动继承作者结论。
   */
  grounding(pairs: readonly SegmentPair[], readings: ReadBook): PairGrounding[] {
    const index = new Map<string, Reading>();
    for (const language of languages) {
      for (const reading of readings[language]) index.set(language + ':' + reading.passage.id, reading);
    }
    const nonPerson = (ids: ReadonlySet<string>): string[] =>
      [...ids].filter(id => this.entityById.get(id)?.kind !== 'person').sort();
    const result: PairGrounding[] = [];
    for (const pair of pairs) {
      if (!pair.zh.length || !pair.fr.length) continue;
      const zhReadings = pair.zh.map(id => index.get('zh:' + id)!);
      const frReadings = pair.fr.map(id => index.get('fr:' + id)!);
      const zhSignals = new Set<string>();
      const frSignals = new Set<string>();
      for (const r of zhReadings) r.signal.ids.forEach(id => zhSignals.add(id));
      for (const r of frReadings) r.signal.ids.forEach(id => frSignals.add(id));
      const zh = new Set(nonPerson(zhSignals));
      const fr = new Set(nonPerson(frSignals));
      const independentGrounds = [...zh].filter(id => fr.has(id)).sort();
      const authorOnly = independentGrounds.length === 0;
      result.push({
        id: pair.id,
        section: pair.section,
        zh: pair.zh,
        fr: pair.fr,
        independentGrounds,
        authorOnly,
        retained: !authorOnly,
        reason: authorOnly
          ? '配对仅依赖共用人名；身份分裂后不得自动继承，须人工重新核对。'
          : '配对另有作品/材质/形制等独立共同信号，可保留并继续核对。',
      });
    }
    return result;
  }

  /** 供迁移使用：把旧作者事实按作品映射到拆分后的作者，无法定位返回 null。 */
  mapAuthorTarget(from: string, work: string | null): string | null {
    return this.resolveAuthor(from, work).target;
  }
}
