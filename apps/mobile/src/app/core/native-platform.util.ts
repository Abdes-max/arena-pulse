import { InjectionToken } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { environment } from '../../environments/environment';

/**
 * True only in the actual native iOS build (Capacitor's `ios` platform),
 * never on Android or the plain web build. Used for what stays Apple-specific
 * (App Review guideline 3.1.1): no code of our own unlocking paid features,
 * Apple's offer-code sheet. See docs/architecture/adr/0008-ios-distribution.md.
 */
export function isIosNative(platform = Capacitor.getPlatform()): boolean {
  return platform === 'ios';
}

/** True only in the native Android build. */
export function isAndroidNative(platform = Capacitor.getPlatform()): boolean {
  return platform === 'android';
}

/**
 * Organizer purchases (tournament publication, annual subscription) go
 * through the store's own billing via RevenueCat: App Store on iOS
 * (guideline 3.1.1), Google Play Billing on Android (Google Play's Payments
 * policy) once its RevenueCat key is set -- until then Android keeps Stripe
 * Checkout in the browser, like the web.
 */
export function storeBillingAvailable(platform = Capacitor.getPlatform()): boolean {
  return (
    isIosNative(platform) || (isAndroidNative(platform) && !!environment.revenueCatAndroidApiKey)
  );
}

/** Capacitor's platform ('ios' | 'android' | 'web'), injectable so tests can set it. */
export const NATIVE_PLATFORM = new InjectionToken<() => string>('NATIVE_PLATFORM', {
  providedIn: 'root',
  factory: () => () => Capacitor.getPlatform(),
});
