
import type {Edition} from './edition.js';
import type {IdentityResolver, PairGrounding} from './identity.js';
import {IdentityResolver as Resolver} from './identity.js';
import type {Journal, ReviewEvent} from './journal.js';
import {head} from './journal.js';
import {type Language} from '../contract/model.js';
import type {Issue} from './issues.js';

export type MigrationKind = 'migrated' | 'reopened' | 'no-counterpart';

export interface FactMapping {
  oldFact: string;
  newFact: string | null;
  work: string;
  oldTarget: string;
  newTarget: string | null;
  quotation: string;
  kind: MigrationKind;
  reason: string;
}

export interface DecisionMigration {
  issue: string;
  kind: Issue['issue'];
  section: string;
  eventSequence: number;
  reviewer: string;
  oldAction: ReviewEvent['action'];
  outcome: MigrationKind;
  newIssue: string | null;
  reason: string;
  /** 可直接用于新版 decide 的动作；无对应项时为 null。 */
  readyAction: ReviewEvent['action'] | null;
}

export interface GapItem {
  section: string;
  language: Language | null;
  passage: string | null;
  work: string | null;
  detail: string;
}

export interface MigrationReport {
  book: string;
  oldRevision: number;
  newRevision: number;
  journalHead: string | null;
  factMappings: FactMapping[];
  decisions: DecisionMigration[];
  pairGrounding: PairGrounding[];
  gaps: GapItem[];
  counts: {
    reviewedEvents: number;
    migratedDecisions: number;
    reopenedDecisions: number;
    counterpartLess: number;
    publishedSections: string[];
    affectedReviewedPassages: number;
    affectedPublishedPassages: number;
    gaps: number;
  };
}

/** 以作品+属性+引文指纹逐处对应旧事实与新事实。 */
function mapFacts(oldEdition: Edition, newEdition: Edition, resolver: IdentityResolver): FactMapping[] {
  const newFacts = newEdition.catalogue.facts;
  return oldEdition.catalogue.facts
    .filter(fact => fact.predicate === 'author')
    .map(oldFact => {
      const base: Omit<FactMapping, 'newFact' | 'newTarget' | 'kind' | 'reason'> = {
        oldFact: oldFact.id,
        work: oldFact.work,
        oldTarget: oldFact.target,
        quotation: oldFact.quotation,
      };
      const isLegacy = resolver.isLegacy(oldFact.target);
      if (!isLegacy) {
        const same = newFacts.find(f =>
          f.work === oldFact.work && f.predicate === oldFact.predicate &&
          f.target === oldFact.target && f.quotation === oldFact.quotation);
        return {
          ...base,
          newFact: same?.id ?? null,
          newTarget: same?.target ?? null,
          kind: same ? 'migrated' : 'reopened',
          reason: same ? '身份未涉及拆分，按同一作品与引文逐处对应。' : '新版缺少同一作品与引文的事实，需重新核对。',
        } as FactMapping;
      }
      const target = resolver.mapAuthorTarget(oldFact.target, oldFact.work);
      if (target === null) {
        return {
          ...base,
          newFact: null,
          newTarget: null,
          kind: 'reopened',
          reason: '旧合并人名无法按作品/年代唯一定位，作者结论保留歧义。',
        };
      }
      const counterpart = newFacts.find(f =>
        f.work === oldFact.work && f.predicate === 'author' && f.target === target &&
        f.polarity === oldFact.polarity);
      return {
        ...base,
        newFact: counterpart?.id ?? null,
        newTarget: target,
        kind: counterpart ? 'migrated' : 'reopened',
        reason: counterpart
          ? '本人留名手写卡按作品唯一指认，且新版存在同极性事实，决定可迁移。'
          : '身份可定位，但新版缺少同极性引文事实，结论不可自动继承。',
      };
    });
}

interface IssueKey {
  issue: Issue['issue'];
  section: string;
  pair: string;
  subject: string;
}

function issueKey(issue: Issue): IssueKey {
  return {issue: issue.issue, section: issue.section, pair: issue.pair, subject: issue.subject};
}

function sameKey(a: IssueKey, b: IssueKey): boolean {
  return a.issue === b.issue && a.section === b.section && a.pair === b.pair && a.subject === b.subject;
}

/**
 * 逐处核对一条旧问题引用的事实在新版是否仍有对应证据。
 * 非作者事实按作品/属性/极性/引文比对；作者事实还要满足旧合并人名已能唯一拆分，
 * 且新版存在指向同一作者的同极性引文事实。
 */
function evidenceCorresponds(
  oldEdition: Edition,
  newEdition: Edition,
  resolver: Resolver,
  evidenceKeys: string[],
): boolean {
  if (evidenceKeys.length === 0) return true;
  const oldFacts = oldEdition.catalogue.facts.filter(f => evidenceKeys.includes(f.id));
  if (oldFacts.length !== evidenceKeys.length) return false;
  return oldFacts.every(oldFact => {
    if (oldFact.predicate === 'author' && resolver.isLegacy(oldFact.target)) {
      const target = resolver.mapAuthorTarget(oldFact.target, oldFact.work);
      if (target === null) return false;
      return newEdition.catalogue.facts.some(f =>
        f.work === oldFact.work && f.predicate === 'author' && f.target === target &&
        f.polarity === oldFact.polarity && f.quotation === oldFact.quotation);
    }
    return newEdition.catalogue.facts.some(f =>
      f.work === oldFact.work && f.predicate === oldFact.predicate &&
      f.target === oldFact.target && f.polarity === oldFact.polarity &&
      f.quotation === oldFact.quotation);
  });
}

/**
 * 把旧版已审决定迁移到新版。只有新旧身份与引文证据能逐处对应时才迁移；
 * 证据指纹变化、说法被身份拆分保留歧义、或新版无对应问题的，都重开为具体缺口。
 */
export function migrate(
  oldEdition: Edition,
  newEdition: Edition,
  journal: Journal,
  publishedSections: readonly string[],
): MigrationReport {
  const resolver = new Resolver(newEdition.catalogue);
  const factMappings = mapFacts(oldEdition, newEdition, resolver);
  const pairGrounding = resolver.grounding(newEdition.pairs, newEdition.readings);
  const oldIssues = new Map(oldEdition.issues.map(i => [i.id, i]));
  const newIssues = newEdition.issues;
  const latest = new Map<string, ReviewEvent>();
  for (const event of journal.events) latest.set(event.issue, event);

  const decisions: DecisionMigration[] = [];
  const gaps: GapItem[] = [];
  const reviewedPassages = new Set<string>();
  const affectedPublishedPassages = new Set<string>();
  const published = new Set(publishedSections);

  const passageKey = (language: Language, passage: string) => language + ':' + passage;

  for (const [issueId, event] of [...latest.entries()].sort((a, b) => a[1].sequence - b[1].sequence)) {
    const oldIssue = oldIssues.get(issueId);
    if (!oldIssue) continue;
    for (const ref of oldIssue.refs) reviewedPassages.add(passageKey(ref.language, ref.passage));
    const key = issueKey(oldIssue);
    const counterpart = newIssues.find(candidate => sameKey(issueKey(candidate), key)) ?? null;

    let outcome: MigrationKind;
    let newIssue: string | null = null;
    let reason: string;
    let readyAction: ReviewEvent['action'] | null = null;

    const touchesLegacyAuthor = oldIssue.evidenceKeys.length === 0 ? false :
      oldEdition.catalogue.facts.some(f => oldIssue.evidenceKeys.includes(f.id) &&
        f.predicate === 'author' && resolver.isLegacy(f.target));
    const evidenceMatches = evidenceCorresponds(
      oldEdition, newEdition, resolver, oldIssue.evidenceKeys);

    const reopen = (detail: string) => {
      gaps.push({
        section: oldIssue.section,
        language: oldIssue.refs[0]?.language ?? null,
        passage: oldIssue.refs[0]?.passage ?? null,
        work: null,
        detail,
      });
    };

    if (counterpart && evidenceMatches) {
      outcome = 'migrated';
      newIssue = counterpart.id;
      readyAction = event.action;
      reason = touchesLegacyAuthor
        ? '旧人名已按作品与直接证据唯一拆给一位作者，引文证据逐处对应，决定迁移。'
        : '新旧问题的身份与引文证据逐处对应，决定按原动作迁移。';
    } else if (counterpart && touchesLegacyAuthor) {
      outcome = 'reopened';
      newIssue = counterpart.id;
      reason = '该说法牵涉同姓名作者拆分且未能唯一定位，旧决定不自动继承，留作具体核对缺口。';
      reopen(reason);
    } else if (counterpart) {
      outcome = 'reopened';
      newIssue = counterpart.id;
      reason = '新版引文证据已变化或无法逐处对应，旧决定失效，需要按新材料复核。';
      reopen(reason);
    } else {
      outcome = 'no-counterpart';
      reason = '新版没有可逐处对应的问题；若说法仍存疑，须在新版按新身份重新登记。';
      reopen(reason);
    }

    decisions.push({
      issue: issueId,
      kind: oldIssue.issue,
      section: oldIssue.section,
      eventSequence: event.sequence,
      reviewer: event.reviewer,
      oldAction: event.action,
      outcome,
      newIssue,
      reason,
      readyAction,
    });

    if (outcome !== 'migrated' && published.has(oldIssue.section)) {
      for (const ref of oldIssue.refs) affectedPublishedPassages.add(passageKey(ref.language, ref.passage));
    }
  }

  // 身份审计中保留歧义的作者说法，单独列为策展者可具体核对的缺口。
  const audit = resolver.audit(newEdition.readings);
  for (const entry of audit) {
    if (entry.verdict !== 'ambiguous') continue;
    gaps.push({
      section: newEdition.catalogue.passages[entry.language]
        .find(p => p.id === entry.passage)?.section ?? '',
      language: entry.language,
      passage: entry.passage,
      work: entry.work,
      detail: '旧人名“' + entry.from + '”在该作品下保留歧义：' + entry.reason,
    });
  }

  const uniqueGaps = new Map<string, GapItem>();
  for (const gap of gaps) uniqueGaps.set(JSON.stringify(gap), gap);
  const gapList = [...uniqueGaps.values()];

  return {
    book: oldEdition.catalogue.book,
    oldRevision: oldEdition.catalogue.revision,
    newRevision: newEdition.catalogue.revision,
    journalHead: head(journal),
    factMappings,
    decisions,
    pairGrounding,
    gaps: gapList,
    counts: {
      reviewedEvents: latest.size,
      migratedDecisions: decisions.filter(d => d.outcome === 'migrated').length,
      reopenedDecisions: decisions.filter(d => d.outcome === 'reopened').length,
      counterpartLess: decisions.filter(d => d.outcome === 'no-counterpart').length,
      publishedSections: [...published],
      affectedReviewedPassages: reviewedPassages.size,
      affectedPublishedPassages: affectedPublishedPassages.size,
      gaps: gapList.length,
    },
  };
}
