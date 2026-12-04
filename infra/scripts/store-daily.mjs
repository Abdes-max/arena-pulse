#!/usr/bin/env node
// Daily store follow-up (store-daily.yml): reads both stores, applies the
// rules of lib/store-plan.mjs through the existing scripts
// (promote-android-release.mjs, submit-ios-app-store.mjs), and writes a
// short French report to store-daily-report.md (posted on the tracking
// issue by the workflow) and to $GITHUB_STEP_SUMMARY.
//
// Env: the secrets of store-status.mjs, plus DRY_RUN=true to only plan.
// Never withdraws an App Store version, never changes Play testers or tracks.
import { spawnSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planStoreActions, trackCode } from './lib/store-plan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dryRun = process.env.DRY_RUN === 'true';
const runUrl = process.env.GITHUB_RUN_ID
  ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
  : null;

function run(script, env = {}) {
  const result = spawnSync('node', [join(here, script)], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  console.log(`--- ${script} ${JSON.stringify(env)}\n${output}`);
  return { ok: result.status === 0, output };
}

function lastLine(output, marker) {
  const lines = output.split('\n').filter((l) => l.includes(marker));
  return lines.at(-1)?.trim() ?? '';
}

function readStatus() {
  const { output } = run('store-status.mjs');
  const line = output.split('\n').find((l) => l.startsWith('STORE_STATUS_JSON '));
  if (!line) throw new Error('store-status.mjs did not print STORE_STATUS_JSON');
  return JSON.parse(line.slice('STORE_STATUS_JSON '.length));
}

function describe(action) {
  return action.kind === 'ios-submit'
    ? `App Store : soumission de ${action.version} (build ${action.build})`
    : `Google Play : ${action.versionCode} vers ${action.track === 'alpha' ? 'le test fermé' : 'la production'}`;
}

function execute(action, failedAlpha) {
  if (action.kind === 'play-promote') {
    if (action.track === 'production' && failedAlpha) {
      return { ok: false, text: 'non tentée (la promotion en test fermé a échoué)' };
    }
    const { ok, output } = run('promote-android-release.mjs', {
      SOURCE_TRACK: action.track === 'alpha' ? 'internal' : 'alpha',
      TARGET_TRACK: action.track,
      VERSION_CODE: String(action.versionCode),
      ROLLOUT_FRACTION: '1.0',
      DRY_RUN: 'false',
    });
    if (ok) return { ok, text: 'faite' };
    if (action.track === 'production' && /precondition/i.test(output)) {
      return {
        ok,
        text:
          'refusée par Google : accès production pas encore accordé ' +
          '(Play Console > Tableau de bord > Demander l’accès à la production)',
        owner: true,
      };
    }
    return { ok, text: `échec : ${lastLine(output, '✗') || 'voir le log'}`, owner: true };
  }
  const { ok, output } = run('submit-ios-app-store.mjs', {
    VERSION_STRING: action.version,
    BUILD_NUMBER: action.build,
    RELEASE_TYPE: 'AFTER_APPROVAL',
    WITHDRAW_PENDING: 'false',
    RELEASE_NOTES: '',
    SCREENSHOTS_DIR: '',
  });
  return ok
    ? { ok, text: 'envoyée à Apple' }
    : { ok, text: `échec : ${lastLine(output, '✗') || 'voir le log'}`, owner: true };
}

function storeLines(status) {
  const lines = [];
  const ios = status.appStore;
  if (ios?.appStoreVersions) {
    const v = ios.appStoreVersions[0];
    const tf = ios.testFlightBuilds?.[0];
    lines.push(
      `- **App Store** : ${v ? `${v.version} — ${v.state} (build ${v.build ?? '—'})` : 'aucune version'}` +
        ` ; TestFlight : ${tf ? `${tf.version} (${tf.build}, ${tf.processingState})` : '—'}`,
    );
  } else {
    lines.push(`- **App Store** : illisible (${ios?.error ?? ios?.skipped})`);
  }
  const play = status.play;
  if (play?.tracks) {
    const code = (name) => trackCode(play.tracks, name) || '—';
    lines.push(
      `- **Google Play** : interne ${code('internal')} / test fermé ${code('alpha')} / production ${code('production')}`,
    );
  } else {
    lines.push(`- **Google Play** : illisible (${play?.error ?? play?.skipped})`);
  }
  return lines;
}

async function main() {
  const before = readStatus();
  const plan = planStoreActions(before);
  const done = [];
  let owner = plan.owner;
  let failedAlpha = false;
  for (const action of plan.actions) {
    if (dryRun) {
      done.push(`- ${describe(action)} — prévue (essai à blanc)`);
      continue;
    }
    const result = execute(action, failedAlpha);
    if (action.kind === 'play-promote' && action.track === 'alpha' && !result.ok) {
      failedAlpha = true;
    }
    owner ||= Boolean(result.owner);
    done.push(`- ${describe(action)} — ${result.text}`);
  }
  const after = plan.actions.length && !dryRun ? readStatus() : before;

  const date = new Date().toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
  const report = [
    `### ${date}${dryRun ? ' (essai à blanc)' : ''}`,
    ...storeLines(after),
    '',
    '**Actions**',
    ...(done.length ? done : ['- Aucune']),
    ...(plan.notes.length ? ['', '**Remarques**', ...plan.notes.map((n) => `- ${n}`)] : []),
    ...(owner ? ['', '⚠️ **Une action du propriétaire est nécessaire** (voir ci-dessus).'] : []),
    ...(runUrl ? ['', `[Log du run](${runUrl})`] : []),
  ].join('\n');

  console.log(`\n${report}`);
  writeFileSync('store-daily-report.md', `${report}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  }
}

main().catch((error) => {
  const report = `### Suivi des stores en échec\n\n${error.message}${runUrl ? `\n\n[Log du run](${runUrl})` : ''}`;
  writeFileSync('store-daily-report.md', `${report}\n`);
  console.error('✗', error.message);
  process.exit(1);
});
