// node --test infra/scripts/lib/*.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, planStoreActions } from './store-plan.mjs';

const tracks = (internal, alpha, production) => ({
  tracks: [
    { track: 'production', releases: production ? [{ versionCodes: [String(production)] }] : [] },
    { track: 'alpha', releases: alpha ? [{ versionCodes: [String(alpha)] }] : [] },
    {
      track: 'internal',
      releases: [{ versionCodes: [String(internal)] }, { versionCodes: ['25'] }],
    },
  ],
});
const appStore = (versions, builds) => ({
  appStoreVersions: versions.map(([version, state, build]) => ({ version, state, build })),
  testFlightBuilds: builds.map(([version, build, processingState = 'VALID']) => ({
    version,
    build,
    processingState,
  })),
});
const live = appStore([['1.10', 'READY_FOR_SALE', '233']], [['1.10', '233']]);

test('versions compare numerically', () => {
  assert.ok(compareVersions('1.10', '1.9') > 0);
  assert.equal(compareVersions('1.0', '1'), 0);
});

test('internal ahead of closed testing: promoted, then production attempted', () => {
  const plan = planStoreActions({ play: tracks(204, 183, 0), appStore: live });
  assert.deepEqual(plan.actions, [
    { kind: 'play-promote', track: 'alpha', versionCode: 204 },
    { kind: 'play-promote', track: 'production', versionCode: 204 },
  ]);
});

test('everything in step: nothing to do', () => {
  const plan = planStoreActions({ play: tracks(204, 204, 204), appStore: live });
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.owner, false);
});

test('new TestFlight version with no App Store version: submitted', () => {
  const ios = appStore(
    [['1.9', 'READY_FOR_SALE', '211']],
    [
      ['1.10', '233'],
      ['1.10', '232'],
    ],
  );
  const plan = planStoreActions({ play: tracks(204, 204, 204), appStore: ios });
  assert.deepEqual(plan.actions, [{ kind: 'ios-submit', version: '1.10', build: '233' }]);
});

test('a version with Apple is never touched', () => {
  const ios = appStore([['1.10', 'WAITING_FOR_REVIEW', '233']], [['1.10', '240']]);
  const plan = planStoreActions({ play: tracks(204, 204, 204), appStore: ios });
  assert.deepEqual(plan.actions, []);
  assert.match(plan.notes[0], /chez Apple/);
});

test('rejected: resubmitted only with a newer build', () => {
  const same = appStore([['1.10', 'REJECTED', '233']], [['1.10', '233']]);
  const samePlan = planStoreActions({ play: tracks(204, 204, 204), appStore: same });
  assert.deepEqual(samePlan.actions, []);
  assert.equal(samePlan.owner, true);

  const newer = appStore([['1.10', 'REJECTED', '233']], [['1.10', '235']]);
  assert.deepEqual(planStoreActions({ play: tracks(204, 204, 204), appStore: newer }).actions, [
    { kind: 'ios-submit', version: '1.10', build: '235' },
  ]);
});

test('newer build of a version already live: owner must bump the version', () => {
  const ios = appStore([['1.10', 'READY_FOR_SALE', '233']], [['1.10', '240']]);
  const plan = planStoreActions({ play: tracks(204, 204, 204), appStore: ios });
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.owner, true);
  assert.match(plan.notes[0], /MARKETING_VERSION/);
});

test('builds still processing are ignored', () => {
  const ios = appStore([['1.10', 'READY_FOR_SALE', '233']], [['1.11', '250', 'PROCESSING']]);
  assert.deepEqual(planStoreActions({ play: tracks(204, 204, 204), appStore: ios }).actions, []);
});

test('an unreadable store only adds a note', () => {
  const plan = planStoreActions({ play: { error: 'boom' }, appStore: { skipped: 'no secrets' } });
  assert.deepEqual(plan.actions, []);
  assert.equal(plan.notes.length, 2);
});
