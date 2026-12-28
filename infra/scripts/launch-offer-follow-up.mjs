#!/usr/bin/env node
// Daily store follow-up, launch offer part: while the launch discount is on
// (GET /public/launch-offer, state ACTIVE/OVER/UNKNOWN, the API's
// OrganizationsService.launchSubscriptionDiscount -- valid Stripe coupon,
// places left out of 50 counting the stores too, LAUNCH_PROMO_ENDS_AT not
// passed), or when its state is unknown (Stripe unreachable), nothing to
// do. Once it is OVER, withdraws the stores' own launch
// offers so nobody gets -50 % anymore:
// - App Store: deletes annual_subscription's introductory offers
//   (ios-launch-intro-offer.mjs) and deactivates the TOURNARENA2026 offer
//   code (create-ios-offer-code.mjs, used by older app versions);
// - Google Play: deactivates the `launch-50` offer of annual_subscription.
// Appends a short French section to store-daily-report.md; one store
// failing doesn't stop the other.
//
// Env: LAUNCH_OFFER_URL (https://tournarena.com/api/v1/public/launch-offer),
// the App Store Connect variables + BUNDLE_ID, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON
// + PACKAGE_NAME, DRY_RUN=true to only report what it would do.
import { appendFileSync } from 'node:fs';
import {
  createClient,
  findSubscription,
  listIntroductoryOffers,
} from './lib/app-store-connect.mjs';
import { api as playApi, getAccessToken } from './lib/play-api.mjs';

const {
  LAUNCH_OFFER_URL = 'https://tournarena.com/api/v1/public/launch-offer',
  BUNDLE_ID = 'com.arenapulse.mobile',
  PACKAGE_NAME = 'com.arenapulse.mobile',
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
  OFFER_CUSTOM_CODE = 'TOURNARENA2026',
  DRY_RUN = 'false',
} = process.env;
const PRODUCT_ID = 'annual_subscription';
const PLAY_OFFER_ID = 'launch-50';
const dryRun = DRY_RUN === 'true';
const lines = [];

async function withdrawAppStore() {
  const client = createClient();
  const subscription = await findSubscription(client, BUNDLE_ID, PRODUCT_ID);
  const intro = await listIntroductoryOffers(client, subscription.id);
  const offerCodes = await client.getAll(`/subscriptions/${subscription.id}/offerCodes?limit=50`);
  const customCodes = [];
  for (const offerCode of offerCodes.data) {
    const codes = await client.getAll(
      `/subscriptionOfferCodes/${offerCode.id}/customCodes?limit=50`,
    );
    customCodes.push(
      ...codes.data.filter(
        (code) => code.attributes.customCode === OFFER_CUSTOM_CODE && code.attributes.active,
      ),
    );
  }
  if (!intro.length && !customCodes.length) {
    return 'App Store : rien à retirer';
  }
  if (dryRun) {
    return `App Store : ${intro.length} offre(s) de lancement et ${customCodes.length} code(s) à retirer (essai à blanc)`;
  }
  for (const offer of intro) {
    await client.api('DELETE', `/subscriptionIntroductoryOffers/${offer.id}`);
  }
  for (const code of customCodes) {
    await client.api('PATCH', `/subscriptionOfferCodeCustomCodes/${code.id}`, {
      data: {
        type: 'subscriptionOfferCodeCustomCodes',
        id: code.id,
        attributes: { active: false },
      },
    });
  }
  return `App Store : ${intro.length} offre(s) de lancement retirée(s), code ${OFFER_CUSTOM_CODE} désactivé`;
}

async function withdrawPlay() {
  if (!GOOGLE_PLAY_SERVICE_ACCOUNT_JSON)
    throw new Error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON manquant');
  const token = await getAccessToken(JSON.parse(GOOGLE_PLAY_SERVICE_ACCOUNT_JSON));
  const base = `/applications/${PACKAGE_NAME}/subscriptions/${PRODUCT_ID}`;
  const product = await playApi(token, 'GET', base);
  const active = [];
  for (const basePlan of product.basePlans ?? []) {
    const { subscriptionOffers = [] } = await playApi(
      token,
      'GET',
      `${base}/basePlans/${basePlan.basePlanId}/offers`,
    );
    active.push(
      ...subscriptionOffers.filter(
        (offer) => offer.offerId === PLAY_OFFER_ID && offer.state === 'ACTIVE',
      ),
    );
  }
  if (!active.length) {
    return `Google Play : offre ${PLAY_OFFER_ID} déjà inactive`;
  }
  if (dryRun) {
    return `Google Play : offre ${PLAY_OFFER_ID} à désactiver (essai à blanc)`;
  }
  for (const offer of active) {
    await playApi(
      token,
      'POST',
      `${base}/basePlans/${offer.basePlanId}/offers/${offer.offerId}:deactivate`,
      {},
    );
  }
  return `Google Play : offre ${PLAY_OFFER_ID} désactivée`;
}

async function main() {
  const res = await fetch(LAUNCH_OFFER_URL);
  if (!res.ok) throw new Error(`${LAUNCH_OFFER_URL} : ${res.status}`);
  const offer = await res.json();
  if (offer.state !== 'OVER') {
    if (!offer.available) {
      // Stripe unreachable or the coupon not configured: never withdraw on a doubt.
      lines.push(`- Offre de lancement : état inconnu (${offer.state}), rien de retiré`);
      return;
    }
    lines.push(
      `- Offre de lancement (-${offer.percent} %) active${offer.remaining === null ? '' : `, ${offer.remaining} place(s) restante(s)`}`,
    );
    return;
  }
  lines.push('- Offre de lancement terminée : retrait des offres des stores');
  for (const [store, withdraw] of [
    ['App Store', withdrawAppStore],
    ['Google Play', withdrawPlay],
  ]) {
    try {
      lines.push(`  - ${await withdraw()}`);
    } catch (error) {
      process.exitCode = 1;
      lines.push(`  - ${store} : échec (${error.message}) ⚠️ à retirer à la main`);
    }
  }
}

main()
  .catch((error) => {
    process.exitCode = 1;
    lines.push(`- Offre de lancement : vérification impossible (${error.message})`);
  })
  .finally(() => {
    const section = ['', '**Offre de lancement**', ...lines].join('\n');
    console.log(section);
    appendFileSync('store-daily-report.md', `${section}\n`);
  });
