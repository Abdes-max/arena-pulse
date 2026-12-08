#!/usr/bin/env node
// Creates the launch offer's Apple offer code on annual_subscription:
// a one-year, pay-up-front offer at half the current price in every
// territory where the subscription is sold, plus the custom code
// TOURNARENA2026 (no redemption limit -- Apple refused 50 -- but an expiration date). The
// mobile wizard opens Apple's redemption sheet for it (IapService
// .presentOfferCodeSheet). Idempotent: an existing offer code with the same
// name, or an existing custom code, is reused rather than duplicated.
//
// Env: APP_STORE_CONNECT_API_KEY_BASE64, APP_STORE_CONNECT_KEY_ID,
// APP_STORE_CONNECT_ISSUER_ID, BUNDLE_ID (same as submit-ios-app-store.mjs),
// optional OFFER_CUSTOM_CODE (TOURNARENA2026), OFFER_CODE_LIMIT (50),
// OFFER_DISCOUNT_RATIO (0.5), DRY_RUN=true to only print what it would do.

import { createSign } from 'node:crypto';

const {
  APP_STORE_CONNECT_API_KEY_BASE64,
  APP_STORE_CONNECT_KEY_ID,
  APP_STORE_CONNECT_ISSUER_ID,
  BUNDLE_ID,
  OFFER_CUSTOM_CODE = 'TOURNARENA2026',
  // Empty: no redemption limit (Apple refused 50). OFFER_EXPIRATION_DATE
  // (YYYY-MM-DD, at most 6 months ahead, not editable later) bounds it instead.
  OFFER_CODE_LIMIT = '25000', // API requires a value: Apple's max, i.e. no practical limit
  OFFER_EXPIRATION_DATE = '2027-06-01',
  OFFER_DISCOUNT_RATIO = '0.5',
  DRY_RUN = 'false',
} = process.env;

const PRODUCT_ID = 'annual_subscription';
const OFFER_NAME = `Lancement ${OFFER_CUSTOM_CODE}`;
const REFERENCE_TERRITORY = 'FRA';

function base64url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function buildJwt(privateKeyPem) {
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
  const signature = base64url(signer.sign({ key: privateKeyPem, dsaEncoding: 'ieee-p1363' }));
  return `${header}.${claims}.${signature}`;
}

let jwt;

async function api(method, path, body) {
  const url = path.startsWith('https://')
    ? path
    : `https://api.appstoreconnect.apple.com/v1${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${jwt}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${path} failed: ${res.status} ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

/** Follows links.next; returns every data item and every included item. */
async function getAll(path) {
  const data = [];
  const included = [];
  let next = path;
  while (next) {
    const page = await api('GET', next);
    data.push(...(page.data ?? []));
    included.push(...(page.included ?? []));
    next = page.links?.next ?? null;
  }
  return { data, included };
}

async function main() {
  for (const [name, value] of Object.entries({
    APP_STORE_CONNECT_API_KEY_BASE64,
    APP_STORE_CONNECT_KEY_ID,
    APP_STORE_CONNECT_ISSUER_ID,
    BUNDLE_ID,
  })) {
    if (!value) throw new Error(`Missing env var ${name}`);
  }
  jwt = buildJwt(Buffer.from(APP_STORE_CONNECT_API_KEY_BASE64, 'base64').toString('utf8'));
  const dryRun = DRY_RUN === 'true';

  const apps = await api('GET', `/apps?filter[bundleId]=${encodeURIComponent(BUNDLE_ID)}`);
  const appId = apps.data?.[0]?.id;
  if (!appId) throw new Error(`No app for bundle ID ${BUNDLE_ID}`);

  const groups = await api(
    'GET',
    `/apps/${appId}/subscriptionGroups?include=subscriptions&limit=10`,
  );
  const subscription = (groups.included ?? []).find(
    (item) => item.type === 'subscriptions' && item.attributes.productId === PRODUCT_ID,
  );
  if (!subscription) throw new Error(`Subscription ${PRODUCT_ID} not found`);
  console.log(`Subscription ${PRODUCT_ID}: ${subscription.id}`);

  // Existing offer code with the same name -> reuse it.
  const existing = await getAll(`/subscriptions/${subscription.id}/offerCodes?limit=50`);
  let offerCode = existing.data.find((code) => code.attributes.name === OFFER_NAME);

  if (offerCode) {
    console.log(`Offer code "${OFFER_NAME}" already exists: ${offerCode.id}`);
  } else {
    // Territories where the subscription is sold, with their current price.
    const prices = await getAll(
      `/subscriptions/${subscription.id}/prices?include=subscriptionPricePoint,territory&limit=200`,
    );
    const pointById = new Map(
      prices.included
        .filter((item) => item.type === 'subscriptionPricePoints')
        .map((item) => [item.id, item]),
    );
    const soldIn = new Set();
    let referencePrice = null;
    for (const price of prices.data) {
      const territory = price.relationships?.territory?.data?.id;
      if (!territory) continue;
      soldIn.add(territory);
      if (territory === REFERENCE_TERRITORY) {
        const point = pointById.get(price.relationships.subscriptionPricePoint.data.id);
        referencePrice = Number(point?.attributes.customerPrice);
      }
    }
    if (!referencePrice) throw new Error(`No current ${REFERENCE_TERRITORY} price found`);
    const target = referencePrice * Number(OFFER_DISCOUNT_RATIO);
    console.log(
      `Sold in ${soldIn.size} territories; ${REFERENCE_TERRITORY} price ${referencePrice}, target ${target.toFixed(2)}`,
    );

    // Reference price point: the highest one not above the target.
    const points = await getAll(
      `/subscriptions/${subscription.id}/pricePoints?filter[territory]=${REFERENCE_TERRITORY}&limit=200`,
    );
    const reference = points.data
      .filter((point) => Number(point.attributes.customerPrice) <= target + 0.005)
      .sort((a, b) => Number(b.attributes.customerPrice) - Number(a.attributes.customerPrice))[0];
    if (!reference) throw new Error('No price point under the target');
    console.log(
      `Offer price ${REFERENCE_TERRITORY}: ${reference.attributes.customerPrice} (${reference.id})`,
    );

    // Same tier in every other territory (Apple's equalizations).
    const equalizations = await getAll(
      `/subscriptionPricePoints/${reference.id}/equalizations?include=territory&limit=200`,
    );
    const pointByTerritory = new Map([[REFERENCE_TERRITORY, reference.id]]);
    for (const point of equalizations.data) {
      const territory = point.relationships?.territory?.data?.id;
      if (territory) pointByTerritory.set(territory, point.id);
    }
    const territories = [...soldIn].filter((territory) => pointByTerritory.has(territory));
    const missing = [...soldIn].filter((territory) => !pointByTerritory.has(territory));
    if (missing.length) console.log(`No equalized price for: ${missing.join(', ')}`);
    console.log(`Offer prices for ${territories.length} territories.`);

    if (dryRun) {
      console.log('DRY_RUN: offer code not created.');
      return;
    }

    const included = territories.map((territory) => ({
      type: 'subscriptionOfferCodePrices',
      id: `\${price-${territory}}`,
      relationships: {
        territory: { data: { type: 'territories', id: territory } },
        subscriptionPricePoint: {
          data: { type: 'subscriptionPricePoints', id: pointByTerritory.get(territory) },
        },
      },
    }));
    const created = await api('POST', '/subscriptionOfferCodes', {
      data: {
        type: 'subscriptionOfferCodes',
        attributes: {
          name: OFFER_NAME,
          customerEligibilities: ['NEW', 'EXPIRED'],
          offerEligibility: 'REPLACE_INTRO_OFFERS',
          duration: 'ONE_YEAR',
          offerMode: 'PAY_UP_FRONT',
          numberOfPeriods: 1,
        },
        relationships: {
          subscription: { data: { type: 'subscriptions', id: subscription.id } },
          prices: {
            data: included.map(({ type, id }) => ({ type, id })),
          },
        },
      },
      included,
    });
    offerCode = created.data;
    console.log(`✓ Offer code "${OFFER_NAME}" created: ${offerCode.id}`);
  }

  const customCodes = await getAll(`/subscriptionOfferCodes/${offerCode.id}/customCodes?limit=50`);
  const already = customCodes.data.find((code) => code.attributes.customCode === OFFER_CUSTOM_CODE);
  if (already) {
    console.log(
      `Custom code ${OFFER_CUSTOM_CODE} already exists (${already.attributes.numberOfCodes} uses, active: ${already.attributes.active}).`,
    );
    return;
  }
  if (dryRun) {
    console.log(`DRY_RUN: custom code ${OFFER_CUSTOM_CODE} not created.`);
    return;
  }
  await api('POST', '/subscriptionOfferCodeCustomCodes', {
    data: {
      type: 'subscriptionOfferCodeCustomCodes',
      attributes: {
        customCode: OFFER_CUSTOM_CODE,
        ...(OFFER_CODE_LIMIT ? { numberOfCodes: Number(OFFER_CODE_LIMIT) } : {}),
        ...(OFFER_EXPIRATION_DATE ? { expirationDate: OFFER_EXPIRATION_DATE } : {}),
      },
      relationships: {
        offerCode: { data: { type: 'subscriptionOfferCodes', id: offerCode.id } },
      },
    },
  });
  console.log(
    `✓ Custom code ${OFFER_CUSTOM_CODE} created (limit: ${OFFER_CODE_LIMIT || 'none'}, expires: ${OFFER_EXPIRATION_DATE || 'never'}).`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
