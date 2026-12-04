// What the daily store run should do, from a store-status.mjs snapshot.
// Pure (no I/O) so the rules can be tested on their own.
//
// Google Play:
//   - internal ahead of closed testing ("alpha") -> promote it to alpha
//     (same track, same testers: the 14-day test keeps running);
//   - alpha ahead of production -> one production attempt a day. Google
//     refuses it ("Precondition check failed") until production access is
//     granted in the Play Console -- reported, never worked around.
// App Store (latest VALID TestFlight build, version V build B):
//   - a version already with Apple (waiting, in review, pending release...)
//     -> nothing, it is never withdrawn (that sends it to the back of the queue);
//   - V has no App Store version yet, or one still being prepared -> submit;
//   - V was rejected -> resubmit only with a newer build than the rejected
//     one (the same binary would be rejected again);
//   - V already live with an older build -> a new marketing version is
//     needed (bump MARKETING_VERSION in deploy-ios.yml): reported.

/** States in which a version is with Apple: never touched. */
export const IN_FLIGHT_STATES = new Set([
  'WAITING_FOR_REVIEW',
  'IN_REVIEW',
  'PENDING_APPLE_RELEASE',
  'PENDING_DEVELOPER_RELEASE',
  'PROCESSING_FOR_DISTRIBUTION',
  'READY_FOR_REVIEW',
  'WAITING_FOR_EXPORT_COMPLIANCE',
  'ACCEPTED',
]);
const REJECTED_STATES = new Set(['REJECTED', 'METADATA_REJECTED', 'DEVELOPER_REJECTED']);
const LIVE_STATES = new Set(['READY_FOR_SALE', 'READY_FOR_DISTRIBUTION']);

/** Highest versionCode of a Play track (0 when it has none). */
export function trackCode(tracks, name) {
  const track = tracks.find((t) => t.track === name);
  const codes = (track?.releases ?? []).flatMap((r) => r.versionCodes.map(Number));
  return codes.length ? Math.max(...codes) : 0;
}

/** "1.10" > "1.9": numeric, part by part. */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function planPlay(play) {
  if (!play || play.error || play.skipped) {
    return { actions: [], notes: [`Google Play illisible : ${play?.error ?? play?.skipped}`] };
  }
  const internal = trackCode(play.tracks, 'internal');
  const alpha = trackCode(play.tracks, 'alpha');
  const production = trackCode(play.tracks, 'production');
  const actions = [];
  if (internal > alpha) {
    actions.push({ kind: 'play-promote', track: 'alpha', versionCode: internal });
  }
  // Production gets what closed testing has after today's promotion.
  const closed = Math.max(alpha, internal > alpha ? internal : 0);
  if (closed > production) {
    actions.push({ kind: 'play-promote', track: 'production', versionCode: closed });
  }
  return { actions, notes: [], codes: { internal, alpha, production } };
}

function planAppStore(appStore) {
  if (!appStore || appStore.error || appStore.skipped) {
    return {
      actions: [],
      notes: [`App Store illisible : ${appStore?.error ?? appStore?.skipped}`],
    };
  }
  const versions = appStore.appStoreVersions ?? [];
  const latest = (appStore.testFlightBuilds ?? [])
    .filter((b) => b.processingState === 'VALID' && b.version)
    .sort((a, b) => compareVersions(b.version, a.version) || Number(b.build) - Number(a.build))[0];
  if (!latest) {
    return { actions: [], notes: ['Aucun build TestFlight prêt (VALID).'] };
  }
  const inFlight = versions.find((v) => IN_FLIGHT_STATES.has(v.state));
  if (inFlight) {
    return {
      actions: [],
      notes: [`Version ${inFlight.version} chez Apple (${inFlight.state}) : on attend.`],
    };
  }
  const current = versions.find((v) => v.version === latest.version);
  const submit = {
    kind: 'ios-submit',
    version: latest.version,
    build: latest.build,
  };
  if (!current || current.state === 'PREPARE_FOR_SUBMISSION') {
    return { actions: [submit], notes: [] };
  }
  if (REJECTED_STATES.has(current.state)) {
    if (current.build && Number(latest.build) <= Number(current.build)) {
      return {
        actions: [],
        notes: [
          `Version ${current.version} refusée par Apple (${current.state}, build ${current.build}) : ` +
            'motif à lire dans le Resolution Center d’App Store Connect, puis corriger et livrer un nouveau build.',
        ],
        owner: true,
      };
    }
    return { actions: [submit], notes: [] };
  }
  if (LIVE_STATES.has(current.state)) {
    if (current.build && Number(latest.build) > Number(current.build)) {
      return {
        actions: [],
        notes: [
          `Version ${current.version} déjà en vente (build ${current.build}) ; le build ${latest.build} ` +
            'demande une nouvelle version : incrémenter MARKETING_VERSION dans deploy-ios.yml.',
        ],
        owner: true,
      };
    }
    return { actions: [], notes: [] };
  }
  return {
    actions: [],
    notes: [`Version ${current.version} dans un état inattendu (${current.state}) : rien fait.`],
    owner: true,
  };
}

/** { actions, notes, owner } for a STORE_STATUS_JSON snapshot. */
export function planStoreActions(status) {
  const play = planPlay(status.play);
  const ios = planAppStore(status.appStore);
  return {
    actions: [...play.actions, ...ios.actions],
    notes: [...play.notes, ...ios.notes],
    owner: Boolean(ios.owner),
    playCodes: play.codes ?? null,
  };
}
