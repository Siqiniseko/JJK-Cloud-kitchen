import {
  GoogleAuthProvider,
  OAuthProvider,
  signInWithPopup,
  onAuthStateChanged,
  signOut,
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, firebaseReady, OperationType, handleFirestoreError } from './firebase.js';

const UID_PATTERN = /^[a-zA-Z0-9_\-]+$/;

function showNotice(message, variant) {
  if (window.JJKAuthUI && typeof window.JJKAuthUI.showNotice === 'function') {
    window.JJKAuthUI.showNotice(message, variant);
    return;
  }
  const notice = document.querySelector('.auth-notice');
  const noticeText = notice && notice.querySelector('.notice-text');
  if (!notice || !noticeText) return;
  const isError = variant === 'error';
  const successIcon = notice.querySelector('.notice-icon-success');
  const errorIcon = notice.querySelector('.notice-icon-error');
  noticeText.textContent = message;
  notice.classList.toggle('is-error', isError);
  if (successIcon) successIcon.hidden = isError;
  if (errorIcon) errorIcon.hidden = !isError;
  notice.hidden = false;
}

function hideNotice() {
  if (window.JJKAuthUI && typeof window.JJKAuthUI.hideNotice === 'function') {
    window.JJKAuthUI.hideNotice();
    return;
  }
  const notice = document.querySelector('.auth-notice');
  if (notice) notice.hidden = true;
}

function resolveProviderId(user, fallbackProviderId) {
  if (fallbackProviderId === 'google.com' || fallbackProviderId === 'apple.com') {
    return fallbackProviderId;
  }
  const match = user.providerData?.find(
    (p) => p.providerId === 'google.com' || p.providerId === 'apple.com'
  );
  return match ? match.providerId : 'google.com';
}

function formatProviderLabel(providerId) {
  if (providerId === 'apple.com') return 'Apple';
  if (providerId === 'google.com') return 'Google';
  return 'Account';
}

function buildSanitizedProfile(user, providerId, partnerDraft) {
  const rawEmail = (user.email || '').trim().slice(0, 254);
  const fallbackName = rawEmail.includes('@') ? rawEmail.split('@')[0] : 'Customer';
  const displayName = ((user.displayName || fallbackName).trim() || 'Customer').slice(0, 120);
  const rawPhoto = typeof user.photoURL === 'string' ? user.photoURL.trim().slice(0, 500) : '';
  const accountType =
    partnerDraft && partnerDraft.accountType === 'kitchen_partner'
      ? 'kitchen_partner'
      : 'customer';
  const kitchenName =
    accountType === 'kitchen_partner' && typeof partnerDraft?.kitchenName === 'string'
      ? partnerDraft.kitchenName.trim().slice(0, 120)
      : '';
  const serviceArea =
    accountType === 'kitchen_partner' && typeof partnerDraft?.serviceArea === 'string'
      ? partnerDraft.serviceArea.trim().slice(0, 120)
      : '';

  const profile = {
    uid: user.uid,
    displayName,
    email: rawEmail,
    provider: resolveProviderId(user, providerId),
    accountType,
  };

  if (accountType === 'kitchen_partner') {
    profile.partnerApplicationStatus = 'APPLIED';
    if (kitchenName.length >= 2) {
      profile.kitchenName = kitchenName;
    }
    if (serviceArea.length >= 2) {
      profile.serviceArea = serviceArea;
    }
  }

  if (rawPhoto && (rawPhoto.startsWith('https://') || rawPhoto.startsWith('http://'))) {
    profile.photoURL = rawPhoto;
  }

  return profile;
}

async function syncUserProfile(user, providerId, partnerDraft) {
  if (!user || !user.uid || !UID_PATTERN.test(user.uid) || user.uid.length > 128) {
    return null;
  }
  if (!user.emailVerified || !user.email || user.email.trim().length < 3) {
    return null;
  }

  const profilePath = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);
  const profile = buildSanitizedProfile(user, providerId, partnerDraft);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, profilePath);
  }

  if (existingSnap && existingSnap.exists()) {
    const existingData = existingSnap.data() || {};
    const updatePayload = {
      displayName: profile.displayName,
      email: profile.email,
      provider: profile.provider,
      updatedAt: serverTimestamp(),
    };
    if (profile.photoURL) {
      updatePayload.photoURL = profile.photoURL;
    }
    if (profile.accountType === 'kitchen_partner' && existingData.accountType !== 'kitchen_partner') {
      updatePayload.accountType = 'kitchen_partner';
      updatePayload.partnerApplicationStatus = 'APPLIED';
    }
    if (profile.kitchenName) {
      updatePayload.kitchenName = profile.kitchenName;
    }
    if (profile.serviceArea) {
      updatePayload.serviceArea = profile.serviceArea;
    }
    try {
      await updateDoc(userRef, updatePayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, profilePath);
    }
    return {
      ...existingData,
      ...updatePayload,
    };
  } else {
    const createPayload = {
      uid: profile.uid,
      displayName: profile.displayName,
      email: profile.email,
      provider: profile.provider,
      accountType: profile.accountType,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (profile.partnerApplicationStatus) {
      createPayload.partnerApplicationStatus = profile.partnerApplicationStatus;
    }
    if (profile.kitchenName) {
      createPayload.kitchenName = profile.kitchenName;
    }
    if (profile.serviceArea) {
      createPayload.serviceArea = profile.serviceArea;
    }
    if (profile.photoURL) {
      createPayload.photoURL = profile.photoURL;
    }
    try {
      await setDoc(userRef, createPayload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, profilePath);
    }
    return createPayload;
  }
}

let isAuthPopupInFlight = false;

function isPopupCancellationError(error) {
  const code = error && typeof error === 'object' ? error.code : '';
  return code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request';
}

function getFriendlyAuthError(error, providerKey) {
  const code = error && typeof error === 'object' ? error.code : '';
  const providerName = providerKey === 'apple' ? 'Apple' : 'Google';

  switch (code) {
    case 'auth/popup-closed-by-user':
      return `${providerName} sign-in popup was closed before finishing. Please try again and keep the sign-in window open (or allow pop-ups in your browser settings).`;
    case 'auth/cancelled-popup-request':
      return `${providerName} sign-in was interrupted by another sign-in request. Please try again.`;
    case 'auth/popup-blocked':
      return `Your browser blocked the ${providerName} sign-in popup. Please allow popups for this site and try again.`;
    case 'auth/operation-not-allowed':
      return providerKey === 'apple'
        ? 'Apple sign-in needs to be enabled in your Firebase Console (Authentication → Sign-in method → Apple) with your Apple Developer Services ID.'
        : 'Google sign-in is not enabled in Firebase Authentication settings.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in method. Try signing in with your original provider.';
    case 'auth/unauthorized-domain': {
      const host = typeof window !== 'undefined' && window.location ? window.location.hostname : 'this domain';
      return `The domain "${host}" is not authorized for sign-in yet. Add it under Firebase Console → Authentication → Settings → Authorized domains.`;
    }
    case 'auth/network-request-failed':
      return 'Network error while connecting. Please check your internet connection and try again.';
    case 'auth/invalid-credential':
      return providerKey === 'apple'
        ? 'Apple sign-in could not be verified. Check your Apple provider configuration in the Firebase Console.'
        : 'Sign-in credentials could not be verified. Please try again.';
    default:
      return `Unable to complete ${providerName} sign-in right now. Please try again.`;
  }
}

async function handleProviderSignIn(providerKey, buttons) {
  if (isAuthPopupInFlight) {
    return;
  }
  isAuthPopupInFlight = true;
  hideNotice();

  const isSignupPage = Boolean(document.querySelector('form[data-form="signup"]'));
  const partnerDraft =
    isSignupPage && window.JJKAuthUI && typeof window.JJKAuthUI.getPartnerDraft === 'function'
      ? window.JJKAuthUI.getPartnerDraft()
      : { accountType: 'customer' };
  const isPartnerApply = partnerDraft.accountType === 'kitchen_partner';

  const provider =
    providerKey === 'apple' ? new OAuthProvider('apple.com') : new GoogleAuthProvider();

  if (providerKey === 'apple') {
    provider.addScope('email');
    provider.addScope('name');
  } else {
    provider.setCustomParameters({ prompt: 'select_account' });
  }

  buttons.forEach((btn) => {
    btn.disabled = true;
  });

  const activeBtn = buttons.find((btn) => btn.getAttribute('data-auth-provider') === providerKey);
  const labelSpan = activeBtn ? activeBtn.querySelector('span') : null;
  const originalLabel = labelSpan ? labelSpan.textContent : '';

  if (labelSpan) {
    labelSpan.textContent =
      providerKey === 'apple' ? 'Connecting to Apple...' : 'Connecting to Google...';
  }

  try {
    const result = await signInWithPopup(auth, provider);
    const providerId = providerKey === 'apple' ? 'apple.com' : 'google.com';

    let syncedProfile = null;
    try {
      syncedProfile = await syncUserProfile(result.user, providerId, partnerDraft);
    } catch (syncError) {
      console.error('Profile sync error:', syncError);
    }

    if (window.JJKAuthUI && typeof window.JJKAuthUI.setOAuthUser === 'function') {
      window.JJKAuthUI.setOAuthUser({
        displayName:
          result.user.displayName || (result.user.email ? result.user.email.split('@')[0] : 'Customer'),
        email: result.user.email || '',
        photoURL: result.user.photoURL || '',
        role: 'CUSTOMER',
        accountType:
          (syncedProfile && syncedProfile.accountType) ||
          (isPartnerApply ? 'kitchen_partner' : 'customer'),
        partnerApplicationStatus:
          (syncedProfile && syncedProfile.partnerApplicationStatus) ||
          (isPartnerApply ? 'APPLIED' : undefined),
        kitchenName: (syncedProfile && syncedProfile.kitchenName) || partnerDraft.kitchenName || '',
        serviceArea: (syncedProfile && syncedProfile.serviceArea) || partnerDraft.serviceArea || '',
        providerLabel: formatProviderLabel(providerId),
      });
    }

    if (isPartnerApply) {
      showNotice(
        `Kitchen partner application submitted via ${formatProviderLabel(providerId)} for ${
          result.user.email || result.user.displayName || 'your account'
        }. Our team will review and approve your application.`,
        'success'
      );
    } else {
      const actionVerb = isSignupPage ? 'signed up' : 'signed in';
      showNotice(
        `Successfully ${actionVerb} with ${formatProviderLabel(providerId)} as ${
          result.user.email || result.user.displayName || 'your account'
        }.`,
        'success'
      );
    }
  } catch (error) {
    if (isPopupCancellationError(error)) {
      if (!auth.currentUser) {
        showNotice(getFriendlyAuthError(error, providerKey), 'error');
      }
    } else {
      console.error(`${providerKey} sign-in error:`, error);
      showNotice(getFriendlyAuthError(error, providerKey), 'error');
    }
  } finally {
    isAuthPopupInFlight = false;
    if (labelSpan && originalLabel) {
      labelSpan.textContent = originalLabel;
    }
    buttons.forEach((btn) => {
      btn.disabled = false;
    });
  }
}

function initAuth() {
  if (!firebaseReady) {
    // Google/Apple sign-in needs the FIREBASE_* settings on the server. Email sign-in still works.
    document.querySelectorAll('[data-auth-provider]').forEach((button) => {
      button.addEventListener('click', () => {
        showNotice('Google and Apple sign-in are not available right now. Please use your email and password.', 'error');
      });
    });
    return;
  }
  if (window.JJKAuthUI && typeof window.JJKAuthUI.registerOAuthSignOut === 'function') {
    window.JJKAuthUI.registerOAuthSignOut(() => signOut(auth));
  }

  const buttons = Array.from(document.querySelectorAll('[data-auth-provider]'));
  buttons.forEach((button) => {
    button.addEventListener('click', () => {
      const providerKey = button.getAttribute('data-auth-provider');
      if (providerKey === 'google' || providerKey === 'apple') {
        handleProviderSignIn(providerKey, buttons);
      }
    });
  });

  onAuthStateChanged(auth, async (user) => {
    if (!window.JJKAuthUI || typeof window.JJKAuthUI.setOAuthUser !== 'function') return;
    if (user) {
      const providerId = resolveProviderId(user);
      let storedProfile = null;
      if (UID_PATTERN.test(user.uid) && user.uid.length <= 128) {
        try {
          const snap = await getDoc(doc(db, 'users', user.uid));
          if (snap.exists()) {
            storedProfile = snap.data();
          }
        } catch {
          // Profile may not exist yet during initial sign-up
        }
      }
      window.JJKAuthUI.setOAuthUser({
        displayName: user.displayName || (user.email ? user.email.split('@')[0] : 'Customer'),
        email: user.email || '',
        photoURL: user.photoURL || '',
        role: 'CUSTOMER',
        accountType: (storedProfile && storedProfile.accountType) || 'customer',
        partnerApplicationStatus: storedProfile && storedProfile.partnerApplicationStatus,
        kitchenName: (storedProfile && storedProfile.kitchenName) || '',
        serviceArea: (storedProfile && storedProfile.serviceArea) || '',
        providerLabel: formatProviderLabel(providerId),
      });
    } else {
      window.JJKAuthUI.setOAuthUser(null);
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuth);
} else {
  initAuth();
}
