
export type Language = 'zh' | 'fr';
export type EntityKind = 'work' | 'person' | 'material' | 'form';
export type Predicate = 'author' | 'material' | 'form';
export type Voice = 'catalogue' | 'quotation';
export type Polarity = 'asserted' | 'denied' | 'uncertain';

export const languages: readonly Language[] = ['zh', 'fr'];
export const entityKinds: readonly EntityKind[] = ['work', 'person', 'material', 'form'];
export const predicates: readonly Predicate[] = ['author', 'material', 'form'];

export const targets: Readonly<Record<Predicate, EntityKind>> = {
  author: 'person',
  material: 'material',
  form: 'form',
};

export interface Source {
  id: string;
  title: string;
  edition: number;
}

export interface Entity {
  id: string;
  kind: EntityKind;
  names: Record<Language, string[]>;
  sections: string[];
}

export interface Fact {
  id: string;
  work: string;
  predicate: Predicate;
  target: string;
  polarity: 'asserted' | 'denied';
  source: string;
  quotation: string;
}

export interface Section {
  id: string;
  label: string;
}

export interface Passage {
  id: string;
  section: string;
  text: string;
  voice: Voice;
  required: boolean;
}

export interface Catalogue {
  book: string;
  revision: number;
  sources: Source[];
  entities: Entity[];
  facts: Fact[];
  sections: Section[];
  passages: Record<Language, Passage[]>;
  identities?: IdentityBook;
}

/**
 * 证据材料的证明能力。
 * - direct：本人留名的手写卡，可独立把提及定位到具体作者。
 * - derivative：后录作者名单，转引旧登记，单独不足以定位，须与直接证据或作品/年代区分配合。
 * - inadmissible：译稿里的称谓，只保存旧刊采用的写法，没有资格让两条材料互相确证。
 */
export type EvidenceWeight = 'direct' | 'derivative' | 'inadmissible';
export type EvidenceKind = 'autograph-card' | 'later-roster' | 'translated-draft';

export const evidenceKinds: readonly EvidenceKind[] = ['autograph-card', 'later-roster', 'translated-draft'];
export const evidenceWeights: readonly EvidenceWeight[] = ['direct', 'derivative', 'inadmissible'];

/** 材料种类与证明能力的固定对应：译稿称谓永远不能用于互证。 */
export const evidenceWeightByKind: Readonly<Record<EvidenceKind, EvidenceWeight>> = {
  'autograph-card': 'direct',
  'later-roster': 'derivative',
  'translated-draft': 'inadmissible',
};

export interface IdentityEvidence {
  id: string;
  kind: EvidenceKind;
  /** 该材料指向拆分后的哪位作者；null 表示材料无法指认具体个人。 */
  supports: string | null;
  /** 材料围绕哪件作品取得，用于按作品与年代区分。 */
  work: string | null;
  source: string;
  quotation: string;
  note: string;
}

export interface IdentityRecord {
  id: string;
  kind: EntityKind;
  names: Record<Language, string[]>;
  /** 旧借展卡合并登记的人名，不再用于新版的肯定说法。 */
  legacy: boolean;
}

export type SplitStatus = 'confirmed' | 'ambiguous';

export interface IdentitySplit {
  id: string;
  /** 旧合并记录编号。 */
  from: string;
  /** 拆分后各自独立的名录作者编号。 */
  into: string[];
  status: SplitStatus;
  /** 可据以区分的作品或年代说明。 */
  basis: string;
  evidence: string[];
}

export interface IdentityMerge {
  id: string;
  from: string[];
  into: string;
  basis: string;
  evidence: string[];
}

export interface IdentityBook {
  records: IdentityRecord[];
  evidence: IdentityEvidence[];
  splits: IdentitySplit[];
  merges: IdentityMerge[];
}

export interface Pairing {
  zh: string[];
  fr: string[];
}

export interface AlignmentRules {
  gapCost: number;
  mergeCost: number;
  ambiguity: number;
  maximumCells: number;
  pins: Pairing[];
}

export const defaultRules: Readonly<AlignmentRules> = {
  gapCost: 2.2,
  mergeCost: 1.5,
  ambiguity: 0.65,
  maximumCells: 40_000,
  pins: [],
};

export interface Span {
  start: number;
  end: number;
  quote: string;
}

export function locate(text: string, start: number, end: number): Span {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
      end > text.length || start >= end) {
    throw new RangeError('无效原文区间');
  }
  return {start, end, quote: text.slice(start, end)};
}

export function usableSpan(text: string, span: Span): boolean {
  const {start, end, quote} = span;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    start >= 0 && end > start && end <= text.length && text.slice(start, end) === quote;
}
