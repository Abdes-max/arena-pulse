#!/usr/bin/env node
// Launch offer on iOS with no code: an introductory offer on
// annual_subscription (-50 % on the first year, paid up front) in every
// territory where it is sold. Apple applies it by itself to an eligible new
// subscriber -- the counterpart of the Stripe coupon applied automatically
// on the web and of Google Play's `launch-50` offer (see the API's
// OrganizationsService.launchSubscriptionDiscount). Withdrawn by
// launch-offer-follow-up.mjs (daily store follow-up) once the launch
// discount is over. Idempotent: territories that already have an
// introductory offer are left as they are.
//
// Env: APP_STORE_CONNECT_API_KEY_BASE64, APP_STORE_CONNECT_KEY_ID,
// APP_STORE_CONNECT_ISSUER_ID, BUNDLE_ID, optional OFFER_DISCOUNT_RATIO
// (0.5), DRY_RUN=true to only print what it would do.
import {
  createClient,
  discountedPricePoints,
  findSubscription,
  listIntroductoryOffers,
} from './lib/app-store-connect.mjs';

const { BUNDLE_ID, OFFER_DISCOUNT_RATIO = '0.5', DRY_RUN = 'false' } = process.env;
const PRODUCT_ID = 'annual_subscription';

async function main() {
  if (!BUNDLE_ID) throw new Error('Missing env var BUNDLE_ID');
  const dryRun = DRY_RUN === 'true';
  const client = createClient();
  const subscription = await findSubscription(client, BUNDLE_ID, PRODUCT_ID);
  console.log(`Subscription ${PRODUCT_ID}: ${subscription.id}`);

  const existing = await listIntroductoryOffers(client, subscription.id);
  const covered = new Set(existing.map((offer) => offer.territory));
  console.log(`Existing introductory offers: ${existing.length}`);

  const prices = await discountedPricePoints(client, subscription.id, Number(OFFER_DISCOUNT_RATIO));
  console.log(
    `FRA price ${prices.referencePrice}, launch price ${prices.offerPrice} (first year, paid up front)`,
  );
  if (prices.missing.length) console.log(`No equalized price for: ${prices.missing.join(', ')}`);
  const todo = [...prices.pointByTerritory].filter(([territory]) => !covered.has(territory));
  console.log(`Territories to add: ${todo.length} of ${prices.pointByTerritory.size}`);

  if (dryRun) {
    console.log('DRY_RUN: no introductory offer created.');
    return;
  }
  let created = 0;
  for (const [territory, pricePointId] of todo) {
    await client.api('POST', '/subscriptionIntroductoryOffers', {
      data: {
        type: 'subscriptionIntroductoryOffers',
        attributes: { duration: 'ONE_YEAR', offerMode: 'PAY_UP_FRONT', numberOfPeriods: 1 },
        relationships: {
          subscription: { data: { type: 'subscriptions', id: subscription.id } },
          territory: { data: { type: 'territories', id: territory } },
          subscriptionPricePoint: {
            data: { type: 'subscriptionPricePoints', id: pricePointId },
          },
        },
      },
    });
    created++;
  }
  console.log(`✓ Introductory offers created: ${created}`);
}

main().catch((error) => {
  console.error('✗', error.message);
  process.exit(1);
});
