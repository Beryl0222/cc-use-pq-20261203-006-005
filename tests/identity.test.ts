
import {strict as a} from 'node:assert';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {readCatalogue, readRules} from '../src/contract/read.js';
import {edition} from '../src/review/edition.js';
import {IdentityResolver} from '../src/review/identity.js';
import {migrate} from '../src/review/migration.js';
import {emptyJournal, record} from '../src/review/journal.js';

const root = new URL('../../examples/identity/', import.meta.url);
const load = (name: string) =>
  edition(readCatalogue(JSON.parse(readFileSync(new URL(name, root), 'utf8'))), readRules({}));

test('同名作者按作品与手写卡确定到不同个人，译稿称谓无互证资格', () => {
  const newEdition = load('new-catalogue.json');
  const resolver = new IdentityResolver(newEdition.catalogue);
  a.equal(resolver.mapAuthorTarget('shared-person', 'work-pine'), 'he-zhou-elder');
  a.equal(resolver.mapAuthorTarget('shared-person', 'work-crane'), 'he-zhou-younger');
  const audit = resolver.audit(newEdition.readings);
  const pine = audit.find(x => x.passage === 'za1' && x.kind === 'claim')!;
  a.equal(pine.verdict, 'resolved');
  a.equal(pine.target, 'he-zhou-elder');
  a.deepEqual(pine.qualifiedEvidence.map(e => e.id), ['ev-pine-autograph', 'ev-pine-roster']);
  const draft = pine.rejectedEvidence.find(e => e.id === 'ev-pine-draft')!;
  a.equal(draft.qualified, false);
  a.equal(draft.disqualification, '译稿称谓只保存旧刊写法，不能让两条材料互相确证。');
  const crane = audit.find(x => x.passage === 'zb1' && x.kind === 'claim')!;
  a.equal(crane.target, 'he-zhou-younger');
  // 两侧各落实给不同人。
  a.notEqual(pine.target, crane.target);
});

test('只有后录名单、没有手写卡的作品保留歧义并给出可核对缺口', () => {
  const newEdition = load('new-catalogue.json');
  const resolver = new IdentityResolver(newEdition.catalogue);
  a.equal(resolver.mapAuthorTarget('shared-person', 'work-stelae'), null);
  const stelae = resolver.audit(newEdition.readings)
    .filter(x => x.passage === 'zc1' && x.kind === 'claim');
  a.equal(stelae.length, 1);
  a.equal(stelae[0].verdict, 'ambiguous');
  a.equal(stelae[0].target, null);
  // 后录名单在列但不能独立定位；译稿被剔除。
  a.deepEqual(stelae[0].qualifiedEvidence.map(e => e.id), ['ev-stelae-roster']);
  a.deepEqual(stelae[0].rejectedEvidence.map(e => e.id), ['ev-stelae-draft']);
  a.match(stelae[0].reason, /唯一定位/);
});

test('配对在人名分裂后靠作品等独立信号保留，纯人名配对不得自动继承', () => {
  const newEdition = load('new-catalogue.json');
  const resolver = new IdentityResolver(newEdition.catalogue);
  const grounding = resolver.grounding(newEdition.pairs, newEdition.readings);
  for (const g of grounding) {
    a.equal(g.retained, true);
    a.ok(g.independentGrounds.length > 0);
    a.equal(g.authorOnly, false);
  }
  // 构造一对只提旧人名、没有任何其他共同实体的配对。
  const catalogue = readCatalogue(JSON.parse(readFileSync(new URL('new-catalogue.json', root), 'utf8')));
  catalogue.passages.zh.push({
    id: 'z-only', section: 'room-a', text: '何舟。', required: false, voice: 'catalogue',
  });
  catalogue.passages.fr.push({
    id: 'f-only', section: 'room-a', text: 'He Zhou.', required: false, voice: 'catalogue',
  });
  const isolated = edition(catalogue, readRules({pins: [{zh: ['z-only'], fr: ['f-only']}]}));
  const only = new IdentityResolver(catalogue).grounding(isolated.pairs, isolated.readings)
    .find(g => g.id.includes('z-only'))!;
  a.equal(only.authorOnly, true);
  a.equal(only.retained, false);
  a.deepEqual(only.independentGrounds, []);
  a.match(only.reason, /不得自动继承/);
});

test('已审决定只在身份与引文证据逐处对应时迁移，歧义与无对应分别重开', () => {
  const oldEdition = load('old-catalogue.json');
  const newEdition = load('new-catalogue.json');
  let journal = emptyJournal(oldEdition.catalogue.book);
  const actions = oldEdition.issues.map(issue => ({
    issue: issue.id,
    evidence: issue.evidence,
    action: 'accept' as const,
    reviewer: 'editor-zhou',
    reason: '旧刊已审',
  }));
  journal = record(oldEdition, journal, actions, null);
  const report = migrate(oldEdition, newEdition, journal, ['room-a', 'room-b', 'room-c']);

  const byKind = (outcome: string) => report.decisions.filter(d => d.outcome === outcome);
  a.equal(byKind('migrated').length, 1);
  a.equal(byKind('reopened').length, 2);
  a.equal(byKind('no-counterpart').length, 2);
  a.equal(report.counts.reviewedEvents, 5);
  // 重开项都落在保留歧义的残碣室，且带着新版问题编号与具体缺口。
  a.ok(byKind('reopened').every(d => d.section === 'room-c' && d.newIssue !== null));
  a.ok(report.gaps.some(g => g.work === 'work-stelae'));
  // 受影响计数只统计真正牵涉的已核段和已出刊段，而不是全部段落。
  a.equal(report.counts.affectedReviewedPassages, 6);
  a.equal(report.counts.affectedPublishedPassages, 4);

  // 旧作者事实逐条去向：两件确定作品迁移，残碣重开。
  const pine = report.factMappings.find(f => f.oldFact === 'pine-author-old')!;
  const crane = report.factMappings.find(f => f.oldFact === 'crane-author-old')!;
  const stelae = report.factMappings.find(f => f.oldFact === 'stelae-author-old')!;
  a.equal(pine.newTarget, 'he-zhou-elder');
  a.equal(crane.newTarget, 'he-zhou-younger');
  a.equal(pine.kind, 'migrated');
  a.equal(crane.kind, 'migrated');
  a.equal(stelae.kind, 'reopened');
  a.equal(stelae.newTarget, null);
});

test('身份册校验拒绝无资格材料被当成直接证据和悬空引用', () => {
  const raw = JSON.parse(readFileSync(new URL('new-catalogue.json', root), 'utf8'));
  raw.identities.evidence[0].kind = 'translated-draft';
  a.throws(() => readCatalogue(raw), /无互证资格|身份/);
  const broken = JSON.parse(readFileSync(new URL('new-catalogue.json', root), 'utf8'));
  broken.identities.splits[0].evidence.push('missing-evidence');
  a.throws(() => readCatalogue(broken), /引用了未登记证据/);
  const badLegacy = JSON.parse(readFileSync(new URL('new-catalogue.json', root), 'utf8'));
  badLegacy.identities.splits[0].from = 'he-zhou-elder';
  a.throws(() => readCatalogue(badLegacy), /旧合并记录/);
});

test('身份合并记录可读取，悬空或自合并被拒绝', () => {
  const raw = JSON.parse(readFileSync(new URL('new-catalogue.json', root), 'utf8'));
  raw.identities.merges = [{
    id: 'merge-duplicate',
    from: ['he-zhou-elder', 'he-zhou-younger'],
    into: 'shared-person',
    basis: '后考证实为同一人的不同落款',
    evidence: ['ev-pine-autograph'],
  }];
  const parsed = readCatalogue(raw);
  a.equal(parsed.identities!.merges[0].into, 'shared-person');

  const dangling = structuredClone(raw);
  dangling.identities.merges[0].into = 'unknown-person';
  a.throws(() => readCatalogue(dangling), /合并目标无效/);

  const selfMerge = structuredClone(raw);
  selfMerge.identities.merges[0].from = ['shared-person', 'he-zhou-elder'];
  a.throws(() => readCatalogue(selfMerge), /合并目标无效/);
});
