// App Store Connect API helpers shared by the launch-offer scripts
// (ios-launch-intro-offer.mjs, launch-offer-follow-up.mjs): ES256 JWT, JSON
// calls, pagination, the annual subscription and its launch prices.
// Same mechanics as create-ios-offer-code.mjs, which predates this file.
import { createSign } from 'node:crypto';

function base64url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Env: APP_STORE_CONNECT_API_KEY_BASE64, APP_STORE_CONNECT_KEY_ID, APP_STORE_CONNECT_ISSUER_ID. */
export function createClient(env = process.env) {
  for (const name of [
    'APP_STORE_CONNECT_API_KEY_BASE64',
    'APP_STORE_CONNECT_KEY_ID',
    'APP_STORE_CONNECT_ISSUER_ID',
  ]) {
    if (!env[name]) throw new Error(`Missing env var ${name}`);
  }
  const privateKey = Buffer.from(env.APP_STORE_CONNECT_API_KEY_BASE64, 'base64').toString('utf8');
  let jwt = null;
  let jwtExpiresAt = 0;

  function token() {
    const now = Math.floor(Date.now() / 1000);
    if (jwt && now < jwtExpiresAt - 60) return jwt;
    const header = base64url(
      JSON.stringify({ alg: 'ES256', kid: env.APP_STORE_CONNECT_KEY_ID, typ: 'JWT' }),
    );
    const claims = base64url(
      JSON.stringify({
        iss: env.APP_STORE_CONNECT_ISSUER_ID,
        iat: now,
        exp: now + 1200,
        aud: 'appstoreconnect-v1',
      }),
    );
    const signer = createSign('sha256');
    signer.update(`${header}.${claims}`);
    signer.end();
    const signature = base64url(signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' }));
    jwt = `${header}.${claims}.${signature}`;
    jwtExpiresAt = now + 1200;
    return jwt;
  }

  async function api(method, path, body) {
    const url = path.startsWith('https://')
      ? path
      : `https://api.appstoreconnect.apple.com/v1${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token()}`,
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

  return { api, getAll };
}

/** The app's auto-renewable subscription with this product id. */
export async function findSubscription({ api }, bundleId, productId) {
  const apps = await api('GET', `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}`);
  const appId = apps.data?.[0]?.id;
  if (!appId) throw new Error(`No app for bundle ID ${bundleId}`);
  const groups = await api(
    'GET',
    `/apps/${appId}/subscriptionGroups?include=subscriptions&limit=10`,
  );
  const subscription = (groups.included ?? []).find(
    (item) => item.type === 'subscriptions' && item.attributes.productId === productId,
  );
  if (!subscription) throw new Error(`Subscription ${productId} not found`);
  return subscription;
}

/**
 * Price point per territory for `ratio` of the current price: the
 * reference territory's highest point not above the target, then Apple's
 * equalizations of it everywhere else the subscription is sold.
 */
export async function discountedPricePoints(
  { getAll },
  subscriptionId,
  ratio,
  referenceTerritory = 'FRA',
) {
  const prices = await getAll(
    `/subscriptions/${subscriptionId}/prices?include=subscriptionPricePoint,territory&limit=200`,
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
    if (territory === referenceTerritory) {
      const point = pointById.get(price.relationships.subscriptionPricePoint.data.id);
      referencePrice = Number(point?.attributes.customerPrice);
    }
  }
  if (!referencePrice) throw new Error(`No current ${referenceTerritory} price found`);
  const target = referencePrice * ratio;

  const points = await getAll(
    `/subscriptions/${subscriptionId}/pricePoints?filter[territory]=${referenceTerritory}&limit=200`,
  );
  const reference = points.data
    .filter((point) => Number(point.attributes.customerPrice) <= target + 0.005)
    .sort((a, b) => Number(b.attributes.customerPrice) - Number(a.attributes.customerPrice))[0];
  if (!reference) throw new Error('No price point under the target');

  const equalizations = await getAll(
    `/subscriptionPricePoints/${reference.id}/equalizations?include=territory&limit=200`,
  );
  const pointByTerritory = new Map([[referenceTerritory, reference.id]]);
  for (const point of equalizations.data) {
    const territory = point.relationships?.territory?.data?.id;
    if (territory) pointByTerritory.set(territory, point.id);
  }
  return {
    referencePrice,
    offerPrice: Number(reference.attributes.customerPrice),
    pointByTerritory: new Map(
      [...soldIn].filter((t) => pointByTerritory.has(t)).map((t) => [t, pointByTerritory.get(t)]),
    ),
    missing: [...soldIn].filter((t) => !pointByTerritory.has(t)),
  };
}

/** The subscription's introductory offers, with their territory id. */
export async function listIntroductoryOffers({ getAll }, subscriptionId) {
  const offers = await getAll(
    `/subscriptions/${subscriptionId}/introductoryOffers?include=territory&limit=200`,
  );
  return offers.data.map((offer) => ({
    id: offer.id,
    territory: offer.relationships?.territory?.data?.id ?? null,
    ...offer.attributes,
  }));
}
