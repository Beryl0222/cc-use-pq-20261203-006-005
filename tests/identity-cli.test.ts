
import {strict as a} from 'node:assert';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {MigrationReport} from '../src/review/migration.js';

const executable = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fixtures = fileURLToPath(new URL('../../examples/identity/', import.meta.url));

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [executable, ...args], {encoding: 'utf8', timeout: 10000});
  a.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test('CLI 迁移：同名作者一边确定一边保留歧义，旧决定按证据对应分流', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'identity-migrate-'));
  try {
    const path = (name: string) => join(directory, name + '.json');
    const oldBook = path('old');
    const newBook = path('new');
    const journal = path('journal');
    const report = path('report');
    const actions = path('actions');
    const request = path('request');
    const release = path('release');
    const migration = path('migration');
    await writeFile(oldBook, await readFile(join(fixtures, 'old-catalogue.json')));
    await writeFile(newBook, await readFile(join(fixtures, 'new-catalogue.json')));

    run('inspect', oldBook, report, journal);
    const inspected = JSON.parse(await readFile(report, 'utf8'));
    await writeFile(actions, JSON.stringify({
      expectedHead: null,
      actions: inspected.review.states.map((s: {id: string; issue: {evidence: string}}) => ({
        issue: s.id, evidence: s.issue.evidence, action: 'accept', reviewer: 'editor-zhou', reason: '旧刊已审',
      })),
    }));
    run('decide', oldBook, journal, actions);
    await writeFile(request, JSON.stringify({mode: 'selected-ready', sections: []}));
    run('release', oldBook, journal, request, release);

    const summary = run('migrate', oldBook, newBook, journal, migration);
    a.deepEqual(summary, {
      migrated: 1, reopened: 2, counterpartLess: 2, gaps: 6, affectedPublishedPassages: 4,
    });
    const result = JSON.parse(await readFile(migration, 'utf8')) as MigrationReport;
    const pine = result.factMappings.find(f => f.oldFact === 'pine-author-old')!;
    const crane = result.factMappings.find(f => f.oldFact === 'crane-author-old')!;
    const stelae = result.factMappings.find(f => f.oldFact === 'stelae-author-old')!;
    // 验收例一：同名作者变成确定。
    a.equal(pine.kind, 'migrated');
    a.equal(pine.newTarget, 'he-zhou-elder');
    // 验收例二：两侧各落实给不同人。
    a.equal(crane.newTarget, 'he-zhou-younger');
    a.notEqual(pine.newTarget, crane.newTarget);
    // 保留歧义的作品不自动继承，并给出可核对缺口。
    a.equal(stelae.kind, 'reopened');
    a.equal(stelae.newTarget, null);
    a.ok(result.gaps.some(g => g.work === 'work-stelae'));
    // 配对另有独立信号，全部保留。
    a.ok(result.pairGrounding.every(g => g.retained));
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});
