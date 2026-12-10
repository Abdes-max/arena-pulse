import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { environment } from '../../../environments/environment';
import { NATIVE_PLATFORM, storeBillingAvailable } from '../../core/native-platform.util';
import { IapCancelledError, IapService } from './iap.service';

const { purchases } = vi.hoisted(() => ({
  purchases: {
    configure: vi.fn(),
    getProducts: vi.fn(),
    purchaseStoreProduct: vi.fn(),
    purchaseSubscriptionOption: vi.fn(),
  },
}));

// Package imports -- the kind the Angular unit-test runner lets vi.mock
// replace. The platform under test comes through NATIVE_PLATFORM; Capacitor
// is mocked the same way as analytics.service.spec ('ios'), because the
// runner shares module mocks across spec files.
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'ios' } }));
vi.mock('@revenuecat/purchases-capacitor', () => ({
  Purchases: purchases,
  PRODUCT_CATEGORY: { SUBSCRIPTION: 'SUBSCRIPTION', NON_SUBSCRIPTION: 'NON_SUBSCRIPTION' },
  PURCHASES_ERROR_CODE: { PURCHASE_CANCELLED_ERROR: '1' },
}));

describe('IapService on Android (Google Play Billing)', () => {
  const originalKey = environment.revenueCatAndroidApiKey;
  const fullPrice = { id: 'annual:p1y', isBasePlan: true };
  const launchOffer = { id: 'annual:launch-50', isBasePlan: false };
  let service: IapService;
  let platform = 'android';

  beforeEach(() => {
    environment.revenueCatAndroidApiKey = 'goog_test';
    platform = 'android';
    Object.values(purchases).forEach((fn) => fn.mockReset());
    purchases.getProducts.mockResolvedValue({
      products: [
        { identifier: 'annual_subscription', subscriptionOptions: [fullPrice, launchOffer] },
      ],
    });
    TestBed.configureTestingModule({
      providers: [{ provide: NATIVE_PLATFORM, useValue: () => platform }],
    });
    service = TestBed.inject(IapService);
  });

  afterEach(() => {
    environment.revenueCatAndroidApiKey = originalKey;
  });

  it('keeps Stripe on Android while the RevenueCat Android key is unset', () => {
    expect(storeBillingAvailable('android')).toBe(true);
    environment.revenueCatAndroidApiKey = '';
    expect(storeBillingAvailable('android')).toBe(false);
    expect(storeBillingAvailable('ios')).toBe(true);
    expect(storeBillingAvailable('web')).toBe(false);
  });

  it('configures RevenueCat with the Android key and the user id', async () => {
    await service.configureForUser('user-1');
    expect(purchases.configure).toHaveBeenCalledWith({ apiKey: 'goog_test', appUserID: 'user-1' });
  });

  it('lists a one-time product as a non-subscription on Google Play', async () => {
    purchases.getProducts.mockResolvedValue({ products: [{ identifier: 'p' }] });
    await service.purchase('tournament_publication_standard');
    expect(purchases.getProducts).toHaveBeenCalledWith({
      productIdentifiers: ['tournament_publication_standard'],
      type: 'NON_SUBSCRIPTION',
    });
    expect(purchases.purchaseStoreProduct).toHaveBeenCalled();
  });

  it('buys the launch offer only when asked (launch code redeemed)', async () => {
    await service.purchase('annual_subscription', { launchOffer: true });
    expect(purchases.purchaseSubscriptionOption).toHaveBeenCalledWith({
      subscriptionOption: launchOffer,
    });

    await service.purchase('annual_subscription');
    expect(purchases.purchaseStoreProduct).toHaveBeenCalledTimes(1);
    expect(purchases.purchaseSubscriptionOption).toHaveBeenCalledTimes(1);
  });

  it('turns a dismissed purchase sheet into IapCancelledError', async () => {
    purchases.purchaseStoreProduct.mockRejectedValue({ userCancelled: true });
    await expect(service.purchase('annual_subscription')).rejects.toBeInstanceOf(IapCancelledError);
  });
});
