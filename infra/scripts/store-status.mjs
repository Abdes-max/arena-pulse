#!/usr/bin/env node
// Read-only snapshot of where the app stands in both stores -- changes
// nothing. Used by the daily store routine (and by hand) to decide what to
// do next: is a newer build waiting to be submitted or promoted, is a
// version in review, rejected, live?
//
// App Store: the latest App Store versions (state, attached build), the
// latest processed TestFlight builds and the in-app purchases' review state
// (a product StoreKit can't sell is usually one that isn't approved yet).
// Google Play: every track's releases.
//
// Prints a readable report, then one machine-readable line:
//   STORE_STATUS_JSON {...}
// and writes the report to $GITHUB_STEP_SUMMARY when set.
//
// Env: APP_STORE_CONNECT_API_KEY_BASE64, APP_STORE_CONNECT_KEY_ID,
// APP_STORE_CONNECT_ISSUER_ID, BUNDLE_ID, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
// PACKAGE_NAME. A store whose secrets are missing is reported as skipped.
import { createSign } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { api as playApi, getAccessToken } from './lib/play-api.mjs';

const {
  APP_STORE_CONNECT_API_KEY_BASE64,
  APP_STORE_CONNECT_KEY_ID,
  APP_STORE_CONNECT_ISSUER_ID,
  BUNDLE_ID,
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
  PACKAGE_NAME,
  GITHUB_STEP_SUMMARY,
} = process.env;

function base64url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Same ES256 token as submit-ios-app-store.mjs. */
function appStoreJwt() {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(
    JSON.stringify({ alg: 'ES256', kid: APP_STORE_CONNECT_KEY_ID, typ: 'JWT' }),
  );
  const claims = base64url(
    JSON.stringify({
      iss: APP_STORE_CONNECT_ISSUER_ID,
      iat: now,
      exp: now + 1200,
      aud: 'appstoreconnect-v1',
    }),
  );
  const signer = createSign('sha256');
  signer.update(`${header}.${claims}`);
  signer.end();
  const key = Buffer.from(APP_STORE_CONNECT_API_KEY_BASE64, 'base64').toString('utf8');
  return `${header}.${claims}.${base64url(signer.sign({ key, dsaEncoding: 'ieee-p1363' }))}`;
}

async function asc(jwt, path) {
  const res = await fetch(`https://api.appstoreconnect.apple.com/v1${path}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GET ${path} failed: ${res.status} ${text}`);
  }
  return JSON.parse(text);
}

async function appStoreStatus() {
  if (
    !APP_STORE_CONNECT_API_KEY_BASE64 ||
    !APP_STORE_CONNECT_KEY_ID ||
    !APP_STORE_CONNECT_ISSUER_ID
  ) {
    return { skipped: 'App Store Connect secrets missing' };
  }
  const jwt = appStoreJwt();
  const apps = await asc(jwt, `/apps?filter[bundleId]=${encodeURIComponent(BUNDLE_ID)}`);
  const app = apps.data?.[0];
  if (!app) {
    return { skipped: `No app for bundle ID ${BUNDLE_ID}` };
  }

  const versions = await asc(
    jwt,
    `/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=3&include=build`,
  );
  const buildsById = new Map(
    (versions.included ?? [])
      .filter((item) => item.type === 'builds')
      .map((build) => [build.id, build.attributes.version]),
  );
  const appStoreVersions = (versions.data ?? []).map((version) => ({
    version: version.attributes.versionString,
    state: version.attributes.appStoreState,
    releaseType: version.attributes.releaseType,
    build: buildsById.get(version.relationships?.build?.data?.id) ?? null,
    createdDate: version.attributes.createdDate,
  }));

  const builds = await asc(
    jwt,
    `/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=5&include=preReleaseVersion`,
  );
  const marketingById = new Map(
    (builds.included ?? [])
      .filter((item) => item.type === 'preReleaseVersions')
      .map((pre) => [pre.id, pre.attributes.version]),
  );
  const testFlightBuilds = (builds.data ?? []).map((build) => ({
    build: build.attributes.version,
    version: marketingById.get(build.relationships?.preReleaseVersion?.data?.id) ?? null,
    processingState: build.attributes.processingState,
    uploadedDate: build.attributes.uploadedDate,
  }));

  const inAppPurchases = await inAppPurchaseStates(jwt, app.id).catch((error) => [
    { productId: '?', state: `lecture impossible : ${error.message}` },
  ]);

  return { appStoreVersions, testFlightBuilds, inAppPurchases };
}

/** One-time products and auto-renewable subscriptions, with their review state. */
async function inAppPurchaseStates(jwt, appId) {
  const [oneTime, groups] = await Promise.all([
    asc(jwt, `/apps/${appId}/inAppPurchasesV2?limit=50`),
    asc(jwt, `/apps/${appId}/subscriptionGroups?include=subscriptions&limit=10`),
  ]);
  return [
    ...(oneTime.data ?? []),
    ...(groups.included ?? []).filter((item) => item.type === 'subscriptions'),
  ].map((item) => ({
    productId: item.attributes.productId,
    type: item.type === 'subscriptions' ? 'SUBSCRIPTION' : item.attributes.inAppPurchaseType,
    state: item.attributes.state,
  }));
}

async function playStatus() {
  if (!GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) {
    return { skipped: 'Google Play service account missing' };
  }
  const token = await getAccessToken(JSON.parse(GOOGLE_PLAY_SERVICE_ACCOUNT_JSON));
  const base = `/applications/${PACKAGE_NAME}`;
  const edit = await playApi(token, 'POST', `${base}/edits`);
  try {
    const { tracks = [] } = await playApi(token, 'GET', `${base}/edits/${edit.id}/tracks`);
    return {
      tracks: tracks.map((track) => ({
        track: track.track,
        releases: (track.releases ?? []).map((release) => ({
          name: release.name ?? null,
          status: release.status,
          versionCodes: release.versionCodes ?? [],
          userFraction: release.userFraction ?? null,
        })),
      })),
    };
  } finally {
    await playApi(token, 'DELETE', `${base}/edits/${edit.id}`).catch(() => undefined);
  }
}

function report(status) {
  const lines = ['## État des stores', ''];
  lines.push('### App Store');
  if (status.appStore.error || status.appStore.skipped) {
    lines.push(`- ${status.appStore.error ?? status.appStore.skipped}`);
  } else {
    for (const v of status.appStore.appStoreVersions) {
      lines.push(`- Version ${v.version} : ${v.state} (build ${v.build ?? '—'})`);
    }
    for (const b of status.appStore.testFlightBuilds) {
      lines.push(`- TestFlight ${b.version ?? '?'} (${b.build}) : ${b.processingState}`);
    }
    for (const iap of status.appStore.inAppPurchases) {
      lines.push(`- Achat intégré ${iap.productId} (${iap.type ?? '?'}) : ${iap.state}`);
    }
  }
  lines.push('', '### Google Play');
  if (status.play.error || status.play.skipped) {
    lines.push(`- ${status.play.error ?? status.play.skipped}`);
  } else {
    for (const t of status.play.tracks) {
      const releases = t.releases.length
        ? t.releases.map((r) => `${r.versionCodes.join(',') || '—'} (${r.status})`).join(' ; ')
        : 'aucune version';
      lines.push(`- ${t.track} : ${releases}`);
    }
  }
  return lines.join('\n');
}

async function main() {
  const [appStore, play] = await Promise.all([
    appStoreStatus().catch((error) => ({ error: error.message })),
    playStatus().catch((error) => ({ error: error.message })),
  ]);
  const status = { checkedAt: new Date().toISOString(), appStore, play };
  const text = report(status);
  console.log(text);
  console.log(`STORE_STATUS_JSON ${JSON.stringify(status)}`);
  if (GITHUB_STEP_SUMMARY) {
    appendFileSync(GITHUB_STEP_SUMMARY, `${text}\n`);
  }
  if (appStore.error && play.error) {
    process.exit(1);
  }
}

main();
