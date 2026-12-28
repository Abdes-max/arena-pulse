import { Injectable, InjectionToken, inject } from '@angular/core';
import {
  PRODUCT_CATEGORY,
  PURCHASES_ERROR_CODE,
  Purchases,
  PurchasesStoreProduct,
} from '@revenuecat/purchases-capacitor';
import { environment } from '../../../environments/environment';
import {
  NATIVE_PLATFORM,
  isAndroidNative,
  isIosNative,
  storeBillingAvailable,
} from '../../core/native-platform.util';
import { IapProductId } from './models';

/**
 * The RevenueCat SDK, injected so unit tests can swap it for a fake: the
 * Angular test runner shares module mocks across spec files, which made a
 * vi.mock of the package unreliable (the real web plugin sometimes loaded).
 */
export const PURCHASES = new InjectionToken<typeof Purchases>('PURCHASES', {
  providedIn: 'root',
  factory: () => Purchases,
});

/** Thrown by purchase() when the organizer dismissed the store's native purchase sheet themselves -- a normal, silent outcome (never a bug, never shown as an error), distinct from every other rejection. */
export class IapCancelledError extends Error {
  constructor() {
    super('Purchase cancelled by the user');
    this.name = 'IapCancelledError';
  }
}

/**
 * Thin wrapper around RevenueCat's Capacitor SDK -- the store purchase path
 * this app uses instead of opening Stripe Checkout: App Store on iOS (App
 * Review guideline 3.1.1, see docs/architecture/adr/0008-ios-distribution.md)
 * and Google Play Billing on Android (Google Play's Payments policy, see
 * docs/architecture/adr/0009-android-distribution.md). Same product ids on
 * both stores; apps/api/src/payments/revenuecat.service.ts's module comment
 * explains why RevenueCat rather than a from-scratch integration. No-op on
 * the web, and on Android while its RevenueCat key is unset
 * (storeBillingAvailable()) -- those keep Stripe Checkout via window.open().
 */
@Injectable({ providedIn: 'root' })
export class IapService {
  /**
   * Apple offer code of the launch offer (-50% on the first year of
   * annual_subscription, limited to 50 redemptions) -- created in App Store
   * Connect, which enforces the cap itself. Same code as the web/Android
   * launch promo so organizers only have one code to remember.
   */
  static readonly LAUNCH_OFFER_CODE = 'TOURNARENA2026';

  /**
   * Google Play counterpart of the launch offer: an offer (-50% on the first
   * year) on annual_subscription's base plan, eligibility "developer
   * determined" and tagged `rc-ignore-offer` so RevenueCat never applies it
   * by default. The app picks it only for an organization that redeemed the
   * launch code (TOURNARENA2026, checked server-side) -- Play has no
   * in-app code sheet like Apple's.
   */
  static readonly ANDROID_LAUNCH_OFFER_ID = 'launch-50';

  private readonly platform = inject(NATIVE_PLATFORM);
  private readonly purchases = inject(PURCHASES);
  private configuredForUserId: string | null = null;

  /**
   * Configures the Purchases SDK with this organizer's own User.id as
   * RevenueCat's app_user_id -- must match exactly what the backend passes
   * to RevenueCatService.fetchSubscriber(userId) when independently
   * verifying a purchase, or a genuine purchase would look like it belongs
   * to nobody. Called from OrganizerAuthService right after the user's
   * identity is known (login/silentRefresh's loadProfile()), best-effort:
   * a configure failure here shouldn't block the rest of the app from
   * working, it just means a purchase attempt later will fail loudly with
   * its own clear error instead.
   */
  async configureForUser(userId: string): Promise<void> {
    if (!storeBillingAvailable(this.platform()) || this.configuredForUserId === userId) {
      return;
    }
    const apiKey = isAndroidNative(this.platform())
      ? environment.revenueCatAndroidApiKey
      : environment.revenueCatApiKey;
    try {
      await this.purchases.configure({ apiKey, appUserID: userId });
      this.configuredForUserId = userId;
    } catch (error) {
      console.warn('RevenueCat configure failed', error);
    }
  }

  /**
   * Buys the given product via the store (StoreKit / Google Play Billing),
   * resolving once RevenueCat confirms the purchase itself went through --
   * this does NOT unlock anything server-side by itself; the caller still
   * has to call the matching confirm...ViaIap endpoint right after, same as
   * this app never trusted a Stripe redirect's mere existence either.
   * `launchOffer` (Android, annual subscription only): buy through the
   * launch offer (ANDROID_LAUNCH_OFFER_ID) instead of the full price. Throws
   * IapCancelledError when the organizer backed out of the native sheet
   * themselves, the raw error otherwise (network failure, product
   * misconfigured in the store console, etc.).
   */
  async purchase(productId: IapProductId, options: { launchOffer?: boolean } = {}): Promise<void> {
    const product = await this.storeProduct(productId);
    if (!product) {
      throw new Error(`IAP product not found in the store: ${productId}`);
    }
    try {
      const offer = options.launchOffer ? this.androidLaunchOffer(product) : null;
      if (offer) {
        await this.purchases.purchaseSubscriptionOption({ subscriptionOption: offer });
      } else {
        await this.purchases.purchaseStoreProduct({ product });
      }
    } catch (error) {
      // Capacitor plugin rejections aren't typed as PurchasesError at the
      // language level (a plain rejected value crossing the native
      // bridge), so this reads the two fields duck-typed rather than
      // assuming a specific class/instance.
      const purchasesError = error as { code?: string; userCancelled?: boolean };
      if (
        purchasesError.userCancelled === true ||
        purchasesError.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR
      ) {
        throw new IapCancelledError();
      }
      throw error;
    }
  }

  /**
   * The launch offer's prices as the store formats them -- first year, then
   * the regular price ("79,99 €" / "159,99 €"): iOS, Apple's introductory
   * offer, applied by Apple itself to an eligible new subscriber (see
   * infra/scripts/ios-launch-intro-offer.mjs); Android, Google Play's
   * `launch-50` offer (ANDROID_LAUNCH_OFFER_ID). Null when the store has no
   * such offer, or off the stores.
   */
  async launchOfferPrices(
    productId: IapProductId,
  ): Promise<{ discounted: string; full: string } | null> {
    try {
      const product = await this.storeProduct(productId);
      if (!product) {
        return null;
      }
      if (isIosNative(this.platform())) {
        return product.introPrice
          ? { discounted: product.introPrice.priceString, full: product.priceString }
          : null;
      }
      const offer = this.androidLaunchOffer(product);
      const discounted = offer?.introPhase?.price.formatted;
      const full = offer?.fullPricePhase?.price.formatted ?? product.priceString;
      return discounted ? { discounted, full } : null;
    } catch {
      return null;
    }
  }

  /**
   * The product's price as the store will charge it, formatted by the store
   * ("18,99 €"): the store's price points differ slightly from the web
   * prices (Stripe), and the price shown before the native sheet must be
   * the one charged. Null when the store can't tell (not configured, offline).
   */
  async storePrice(productId: IapProductId): Promise<string | null> {
    try {
      return (await this.storeProduct(productId))?.priceString ?? null;
    } catch {
      return null;
    }
  }

  private async storeProduct(productId: IapProductId): Promise<PurchasesStoreProduct | null> {
    const { products } = await this.purchases.getProducts({
      productIdentifiers: [productId],
      // Ignored on iOS; Google Play lists one-time products apart.
      type:
        productId === 'annual_subscription'
          ? PRODUCT_CATEGORY.SUBSCRIPTION
          : PRODUCT_CATEGORY.NON_SUBSCRIPTION,
    });
    return products[0] ?? null;
  }

  /** The launch offer among a Google Play subscription's options ("<basePlanId>:<offerId>"), if any. */
  private androidLaunchOffer(product: PurchasesStoreProduct) {
    if (!isAndroidNative(this.platform())) {
      return null;
    }
    return (
      product.subscriptionOptions?.find((option) =>
        option.id.endsWith(`:${IapService.ANDROID_LAUNCH_OFFER_ID}`),
      ) ?? null
    );
  }

  /**
   * Opens Apple's own offer-code redemption sheet (no way to pre-fill the
   * code there). Resolves as soon as the sheet is shown, not when a code is
   * redeemed: the resulting transaction reaches RevenueCat through the
   * SDK's transaction observer, then the backend through the RevenueCat
   * webhook (INITIAL_PURCHASE) or confirmSubscriptionPaymentViaIap.
   */
  async presentOfferCodeSheet(): Promise<void> {
    if (!isIosNative(this.platform())) {
      return;
    }
    await this.purchases.presentCodeRedemptionSheet();
  }
}
