// JJKhozatech Cloud Kitchen — auth UI, validation, password recovery, policy modal, and Fetch API integration.
(function () {
  var notice = document.querySelector('.auth-notice');
  var noticeText = notice && notice.querySelector('.notice-text');
  var noticeSuccessIcon = notice && notice.querySelector('.notice-icon-success');
  var noticeErrorIcon = notice && notice.querySelector('.notice-icon-error');

  function showNotice(message, variant) {
    if (!notice || !noticeText) return;
    var isError = variant === 'error';
    noticeText.textContent = message;
    notice.classList.toggle('is-error', isError);
    if (noticeSuccessIcon) noticeSuccessIcon.hidden = isError;
    if (noticeErrorIcon) noticeErrorIcon.hidden = !isError;
    notice.hidden = false;
  }

  function hideNotice() {
    if (!notice) return;
    notice.hidden = true;
    notice.classList.remove('is-error');
    if (noticeSuccessIcon) noticeSuccessIcon.hidden = false;
    if (noticeErrorIcon) noticeErrorIcon.hidden = true;
  }

  if (notice) {
    var dismissBtn = notice.querySelector('button');
    if (dismissBtn) dismissBtn.addEventListener('click', hideNotice);
  }

  document.querySelectorAll('[data-notice]').forEach(function (el) {
    el.addEventListener('click', function (event) {
      event.preventDefault();
      showNotice(el.getAttribute('data-notice'), 'success');
    });
  });

  document.querySelectorAll('[data-toggle-password]').forEach(function (button) {
    var input = document.getElementById(button.getAttribute('data-toggle-password'));
    if (!input) return;
    button.addEventListener('click', function () {
      var visible = input.type === 'password';
      input.type = visible ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(visible));
      button.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
      button.querySelector('.icon-show').hidden = visible;
      button.querySelector('.icon-hide').hidden = !visible;
    });
  });

  // Terms of Service & Privacy Notice modal (signup.html)
  var policyModal = document.querySelector('[data-policy-modal]');
  if (policyModal) {
    var policyTitle = policyModal.querySelector('[data-policy-title]');
    var policyBody = policyModal.querySelector('[data-policy-body]');
    var policyCopy = {
      terms: {
        title: 'Terms of Service',
        paragraphs: [
          'JJKhozatech Cloud Kitchen connects customers with approved local partner kitchens through one ordering platform.',
          'Customer accounts are intended for personal ordering. Kitchen partner applications are reviewed and approved by our team before a kitchen goes live.',
          'You are responsible for keeping your password private and ensuring your account details stay accurate.',
        ],
      },
      privacy: {
        title: 'Privacy Notice',
        paragraphs: [
          'We collect only the details needed to manage your customer account and deliver your orders: your name, email address, and order history.',
          'Your password is encrypted on the server using BCrypt and is never stored in plain text or shared with partner kitchens.',
          'You may sign out at any time, and your personal information is never sold to third parties.',
        ],
      },
    };

    function openPolicy(kind) {
      var content = policyCopy[kind] || policyCopy.terms;
      policyTitle.textContent = content.title;
      policyBody.replaceChildren();
      content.paragraphs.forEach(function (text) {
        var p = document.createElement('p');
        p.textContent = text;
        policyBody.appendChild(p);
      });
      policyModal.hidden = false;
    }

    function closePolicy() {
      policyModal.hidden = true;
    }

    document.querySelectorAll('[data-open-policy]').forEach(function (link) {
      link.addEventListener('click', function (event) {
        event.preventDefault();
        openPolicy(link.getAttribute('data-open-policy'));
      });
    });

    policyModal.querySelectorAll('[data-close-policy]').forEach(function (el) {
      el.addEventListener('click', closePolicy);
    });

    var acceptBtn = policyModal.querySelector('[data-accept-policy]');
    if (acceptBtn) {
      acceptBtn.addEventListener('click', function () {
        var termsBox = document.getElementById('terms');
        if (termsBox) {
          termsBox.checked = true;
          termsBox.dispatchEvent(new Event('change'));
        }
        closePolicy();
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !policyModal.hidden) {
        closePolicy();
      }
    });
  }

  // Password strength meter (signup.html)
  var strengthWrap = document.querySelector('[data-password-strength]');
  var signupPasswordInput = document.querySelector('form[data-form="signup"] #password');
  var signupConfirmInput = document.querySelector('form[data-form="signup"] #confirmPassword');

  function evaluatePasswordStrength(value) {
    if (!value) return { level: 0, label: '' };
    var score = 0;
    if (value.length >= 8) score += 1;
    if (value.length >= 12) score += 1;
    if (/[A-Z]/.test(value) && /[a-z]/.test(value)) score += 1;
    if (/\d/.test(value) || /[^A-Za-z0-9]/.test(value)) score += 1;
    var level = Math.max(1, Math.min(4, score));
    var labels = ['', 'Weak', 'Fair', 'Good', 'Strong'];
    return { level: level, label: labels[level] };
  }

  if (strengthWrap && signupPasswordInput) {
    var strengthLabel = strengthWrap.querySelector('.strength-label');
    signupPasswordInput.addEventListener('input', function () {
      var res = evaluatePasswordStrength(signupPasswordInput.value);
      if (res.level === 0) {
        strengthWrap.hidden = true;
        strengthWrap.removeAttribute('data-level');
      } else {
        strengthWrap.hidden = false;
        strengthWrap.setAttribute('data-level', String(res.level));
        if (strengthLabel) strengthLabel.textContent = res.label;
      }
    });
  }

  // Shared auth UI state coordinating REST API (email/password JWT) and Firebase OAuth (Google/Apple)
  var authState = {
    emailUser: null,
    oauthUser: null,
    accessToken: null,
    oauthSignOutHandler: null,
    resetMode: false,
  };

  function formatMemberDate(isoString) {
    if (!isoString) return '';
    try {
      var d = new Date(isoString);
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  }

  function renderSignedInCard(card, user) {
    var displayName = (user.displayName || '').trim() || (user.email ? user.email.split('@')[0] : 'Customer');
    var email = user.email || '';
    var partnerApp = user.partnerApplication || null;
    var isPartnerApplicant =
      Boolean(partnerApp) ||
      user.accountType === 'kitchen_partner' ||
      user.partnerApplicationStatus === 'APPLIED';
    var partnerStatus = partnerApp && partnerApp.status ? partnerApp.status : 'APPLIED';
    var partnerPending = partnerStatus === 'APPLIED' || partnerStatus === 'UNDER_REVIEW';
    var roleLabel = isPartnerApplicant
      ? 'KITCHEN PARTNER · ' + (partnerPending ? 'PENDING REVIEW' : partnerStatus.replace(/_/g, ' '))
      : (user.role || 'CUSTOMER').toUpperCase().replace(/_/g, ' ');
    var providerLabel = user.providerLabel || 'Email & Password';
    var memberSince = formatMemberDate(user.createdAt);
    var initial = displayName.charAt(0).toUpperCase() || 'J';

    card.replaceChildren();

    var header = document.createElement('div');
    header.className = 'signed-in-header';

    if (user.photoURL && (user.photoURL.indexOf('https://') === 0 || user.photoURL.indexOf('http://') === 0)) {
      var img = document.createElement('img');
      img.className = 'signed-in-avatar';
      img.src = user.photoURL;
      img.alt = displayName;
      img.referrerPolicy = 'no-referrer';
      header.appendChild(img);
    } else {
      var avatarFallback = document.createElement('div');
      avatarFallback.className = 'signed-in-avatar signed-in-avatar-fallback';
      avatarFallback.setAttribute('aria-hidden', 'true');
      avatarFallback.textContent = initial;
      header.appendChild(avatarFallback);
    }

    var meta = document.createElement('div');
    meta.className = 'signed-in-meta';

    var badge = document.createElement('span');
    badge.className = 'signed-in-badge';
    badge.textContent = roleLabel + ' · ' + providerLabel;
    meta.appendChild(badge);

    var nameEl = document.createElement('h3');
    nameEl.className = 'signed-in-name';
    nameEl.textContent = displayName;
    meta.appendChild(nameEl);

    if (email) {
      var emailEl = document.createElement('p');
      emailEl.className = 'signed-in-email';
      emailEl.textContent = user.phoneNumber ? email + ' · ' + user.phoneNumber : email;
      meta.appendChild(emailEl);
    }

    if (memberSince) {
      var sinceEl = document.createElement('p');
      sinceEl.className = 'signed-in-since';
      sinceEl.textContent = 'Member since ' + memberSince;
      meta.appendChild(sinceEl);
    }

    header.appendChild(meta);
    card.appendChild(header);

    var copy = document.createElement('p');
    copy.className = 'signed-in-copy';
    if (isPartnerApplicant && !partnerPending) {
      var statusCopy = {
        APPROVED: 'has been approved. Our team will activate your kitchen shortly.',
        ACTIVE: 'is approved and active. Your kitchen can now receive orders.',
        SUSPENDED: 'is currently suspended. Please contact the JJKhozatech team.',
        CLOSED: 'has been closed. Please contact the JJKhozatech team if you have questions.',
        DECLINED: 'was not approved because one or more of your documents were declined.',
      };
      copy.textContent =
        'Your kitchen partner application' +
        (partnerApp && partnerApp.businessName ? ' for ' + partnerApp.businessName : '') +
        ' ' + (statusCopy[partnerStatus] || 'is being processed.');
    } else if (isPartnerApplicant) {
      var kitchenTitle = (partnerApp && partnerApp.businessName) || user.kitchenName || '';
      var areaTitle = (partnerApp && partnerApp.serviceArea) || user.serviceArea || '';
      if (kitchenTitle && areaTitle) {
        copy.textContent =
          'Your kitchen partner application for ' +
          kitchenTitle +
          ' (' +
          areaTitle +
          ') has been received. Our team will review and approve your application before your kitchen goes live.';
      } else if (kitchenTitle) {
        copy.textContent =
          'Your kitchen partner application for ' +
          kitchenTitle +
          ' has been received. Our team will review and approve your application before your kitchen goes live.';
      } else {
        copy.textContent =
          'Your kitchen partner application has been submitted. Our team will review and approve your application before your kitchen goes live.';
      }
    } else {
      copy.textContent =
        'Your JJKhozatech customer account is active and authenticated. You are ready to explore approved local kitchens in your neighbourhood.';
    }
    card.appendChild(copy);

    // Show which documents were declined and why.
    if (partnerApp && partnerStatus === 'DECLINED') {
      var declinedDocs = (partnerApp.documents || []).filter(function (d) {
        return d.reviewStatus === 'DECLINED';
      });
      if (declinedDocs.length) {
        var declinedList = document.createElement('ul');
        declinedList.className = 'signed-in-copy';
        declinedList.setAttribute('data-testid', 'list-declined-documents');
        declinedDocs.forEach(function (d) {
          var item = document.createElement('li');
          var label = String(d.documentType || 'document').replace(/_/g, ' ');
          item.textContent = label + ': ' + (d.reviewNote || 'No reason given');
          declinedList.appendChild(item);
        });
        card.appendChild(declinedList);
      }
    }

    if (user.providerLabel === 'Email & Password') {
      var workspaceLink = document.createElement('a');
      workspaceLink.className = 'submit-button';
      workspaceLink.href = '/app';
      workspaceLink.setAttribute('data-testid', 'link-workspace');
      workspaceLink.textContent = 'Open my workspace';
      card.appendChild(workspaceLink);
    }

    var signOutBtn = document.createElement('button');
    signOutBtn.type = 'button';
    signOutBtn.className = 'submit-button signed-out-trigger';
    signOutBtn.setAttribute('data-testid', 'button-sign-out');
    signOutBtn.textContent = 'Sign out';
    signOutBtn.addEventListener('click', function () {
      signOutBtn.disabled = true;
      signOutBtn.textContent = 'Signing out...';
      handleUnifiedSignOut()
        .then(function () {
          showNotice('You have signed out of your JJKhozatech account.', 'success');
        })
        .catch(function () {
          showNotice('Could not sign out right now. Please try again.', 'error');
          signOutBtn.disabled = false;
          signOutBtn.textContent = 'Sign out';
        });
    });
    card.appendChild(signOutBtn);
  }

  function syncAuthView() {
    var activeUser = authState.oauthUser || authState.emailUser;
    var modeSwitch = document.querySelector('.mode-switch');
    var socialBlock = document.querySelector('.auth-social-block');
    var primaryForm = document.querySelector('form[data-form="login"], form[data-form="signup"]');
    var resetPanel = document.querySelector('[data-reset-panel]');
    var signedInCard = document.querySelector('.signed-in-card');
    var headingKicker = document.querySelector('.form-kicker');
    var headingTitle = document.querySelector('.form-heading h2');
    var headingSubtitle = document.querySelector('.form-subtitle');
    var accountSwitch = document.querySelector('[data-testid="text-account-switch"]');

    if (!signedInCard) return;

    if (headingKicker && !headingKicker.dataset.defaultText) {
      headingKicker.dataset.defaultText = headingKicker.textContent;
    }
    if (headingTitle && !headingTitle.dataset.defaultText) {
      headingTitle.dataset.defaultText = headingTitle.textContent;
    }
    if (headingSubtitle && !headingSubtitle.dataset.defaultText) {
      headingSubtitle.dataset.defaultText = headingSubtitle.textContent;
    }

    if (activeUser) {
      authState.resetMode = false;
      renderSignedInCard(signedInCard, activeUser);
      signedInCard.hidden = false;
      if (modeSwitch) modeSwitch.hidden = true;
      if (socialBlock) socialBlock.hidden = true;
      if (primaryForm) primaryForm.hidden = true;
      if (resetPanel) resetPanel.hidden = true;
      if (accountSwitch) accountSwitch.hidden = true;
      var isPartner =
        Boolean(activeUser.partnerApplication) ||
        activeUser.accountType === 'kitchen_partner' ||
        activeUser.partnerApplicationStatus === 'APPLIED';
      var applicationDeclined = Boolean(activeUser.partnerApplication) && activeUser.partnerApplication.status === 'DECLINED';
      if (headingKicker) headingKicker.textContent = applicationDeclined ? 'APPLICATION DECLINED' : isPartner ? 'APPLICATION RECEIVED' : 'YOU ARE SIGNED IN';
      if (headingTitle) headingTitle.textContent = 'Welcome to the kitchen.';
      if (headingSubtitle) {
        headingSubtitle.textContent = applicationDeclined
          ? 'Your kitchen partner application was not approved. See the reasons below.'
          : isPartner
          ? 'Your kitchen partner application is currently being reviewed by our team.'
          : 'Your customer profile is verified and ready to order.';
      }
    } else if (authState.resetMode && resetPanel) {
      signedInCard.hidden = true;
      if (modeSwitch) modeSwitch.hidden = true;
      if (socialBlock) socialBlock.hidden = true;
      if (primaryForm) primaryForm.hidden = true;
      resetPanel.hidden = false;
      if (accountSwitch) accountSwitch.hidden = true;
      if (headingKicker) headingKicker.textContent = 'ACCOUNT RECOVERY';
      if (headingTitle) headingTitle.textContent = 'Reset your password.';
      if (headingSubtitle) {
        headingSubtitle.textContent = 'Enter your email address to get a 6-digit recovery code and set a new password.';
      }
    } else {
      signedInCard.hidden = true;
      if (modeSwitch) modeSwitch.hidden = false;
      if (socialBlock) socialBlock.hidden = false;
      if (primaryForm) primaryForm.hidden = false;
      if (resetPanel) resetPanel.hidden = true;
      if (accountSwitch) accountSwitch.hidden = false;
      if (headingKicker && headingKicker.dataset.defaultText) {
        headingKicker.textContent = headingKicker.dataset.defaultText;
      }
      if (headingTitle && headingTitle.dataset.defaultText) {
        headingTitle.textContent = headingTitle.dataset.defaultText;
      }
      if (headingSubtitle && headingSubtitle.dataset.defaultText) {
        headingSubtitle.textContent = headingSubtitle.dataset.defaultText;
      }
    }
  }

  function handleUnifiedSignOut() {
    var headers = { 'X-Requested-With': 'fetch' };
    if (authState.accessToken) {
      headers.Authorization = 'Bearer ' + authState.accessToken;
    }

    var tasks = [];
    if (authState.emailUser || authState.accessToken) {
      tasks.push(
        fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: headers,
        }).then(function () {
          authState.emailUser = null;
          authState.accessToken = null;
        })
      );
    }

    if (authState.oauthUser && typeof authState.oauthSignOutHandler === 'function') {
      tasks.push(
        Promise.resolve(authState.oauthSignOutHandler()).then(function () {
          authState.oauthUser = null;
        })
      );
    }

    return Promise.all(tasks).then(function () {
      syncAuthView();
    });
  }

  // Account type selector ("I'm here to") on signup.html
  var signupFormEl = document.querySelector('form[data-form="signup"]');
  var roleCards = Array.from(document.querySelectorAll('[data-role-card]'));
  var roleRadios = Array.from(document.querySelectorAll('input[name="accountType"]'));
  var partnerFieldsWrap = document.querySelector('[data-partner-fields]');
  var signupSubmitLabel = document.querySelector('[data-submit-label]');
  var legalLineEl = document.querySelector('[data-legal-line]');

  function getSelectedAccountType() {
    var checked = roleRadios.find(function (r) { return r.checked; });
    return checked && checked.value === 'kitchen_partner' ? 'kitchen_partner' : 'customer';
  }

  function syncAccountTypeUI() {
    var selectedType = getSelectedAccountType();
    var isPartner = selectedType === 'kitchen_partner';

    roleCards.forEach(function (card) {
      var cardType = card.getAttribute('data-role-card');
      card.classList.toggle('is-selected', cardType === selectedType);
    });

    if (partnerFieldsWrap) {
      partnerFieldsWrap.hidden = !isPartner;

      var partnerInputs = partnerFieldsWrap.querySelectorAll('input, select, textarea');

      partnerInputs.forEach(function (input) {
        input.disabled = !isPartner;
      });
    }

    if (signupSubmitLabel) {
      signupSubmitLabel.textContent = isPartner
        ? 'Apply as a kitchen partner'
        : 'Create customer account';
    }

    if (legalLineEl) {
      legalLineEl.textContent = isPartner
        ? 'Kitchen partner applications are reviewed and approved by our team before going live.'
        : 'By continuing, you agree to use JJKhozatech for customer ordering.';
    }

    if (!isPartner && signupFormEl) {
      setError(signupFormEl, 'kitchenName', '');
      setError(signupFormEl, 'serviceArea', '');
    }
  }

  if (roleRadios.length > 0) {
    try {
      if (new URLSearchParams(window.location.search).get('type') === 'partner') {
        roleRadios.forEach(function (radio) { radio.checked = radio.value === 'kitchen_partner'; });
      }
    } catch {
      // Older browsers: keep the default (customer)
    }
    roleRadios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (notice && notice.classList.contains('is-error')) hideNotice();
        syncAccountTypeUI();
      });
    });
    syncAccountTypeUI();
  }

  window.JJKAuthUI = {
    showNotice: showNotice,
    hideNotice: hideNotice,
    getSelectedAccountType: getSelectedAccountType,
    getPartnerDraft: function () {
      if (!signupFormEl || getSelectedAccountType() !== 'kitchen_partner') {
        return { accountType: 'customer' };
      }
      return {
        accountType: 'kitchen_partner',
        kitchenName: signupFormEl.elements.kitchenName ? signupFormEl.elements.kitchenName.value.trim() : '',
        serviceArea: signupFormEl.elements.serviceArea ? signupFormEl.elements.serviceArea.value.trim() : '',
      };
    },
    setOAuthUser: function (user) {
      authState.oauthUser = user;
      syncAuthView();
    },
    registerOAuthSignOut: function (fn) {
      authState.oauthSignOutHandler = fn;
    },
  };

  // Restore existing REST API session on page load
  fetch('/api/auth/me', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })
    .then(function (res) {
      if (!res.ok) return null;
      return res.json();
    })
    .then(function (data) {
      if (data && data.user) {
        authState.emailUser = {
          displayName: data.user.fullName,
          email: data.user.email,
          phoneNumber: data.user.phoneNumber || '',
          role: data.user.role || 'CUSTOMER',
          accountType: data.user.accountType || 'customer',
          partnerApplication: data.user.partnerApplication || null,
          createdAt: data.user.createdAt,
          providerLabel: 'Email & Password',
        };
        syncAuthView();
      }
    })
    .catch(function () {
      // No active email/password session
    });

  // Show one-time confirmation banner and pre-fill email after redirecting from Sign Up
  var loginFormOnPage = document.querySelector('form[data-form="login"]');
  if (loginFormOnPage) {
    var registeredParam = false;
    try {
      var params = new URLSearchParams(window.location.search);
      registeredParam = params.get('registered') === '1';
      if (registeredParam && window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState({}, '', window.location.pathname);
      }
    } catch {
      // Ignore URLSearchParams restrictions
    }

    var flashShown = false;
    try {
      var flashRaw = window.sessionStorage.getItem('jjk_registered_flash');
      if (flashRaw) {
        window.sessionStorage.removeItem('jjk_registered_flash');
        var flash = JSON.parse(flashRaw);
        if (flash && flash.email && loginFormOnPage.elements.email) {
          loginFormOnPage.elements.email.value = flash.email;
        }
        showNotice(
          (flash && flash.message) || 'Account created successfully! Sign in with your email and password.',
          'success'
        );
        if (loginFormOnPage.elements.password) {
          loginFormOnPage.elements.password.focus();
        }
        flashShown = true;
      }
    } catch {
      // Ignore storage restrictions
    }

    if (!flashShown && registeredParam) {
      showNotice('Account created successfully! Sign in with your email and password.', 'success');
      if (loginFormOnPage.elements.email) {
        loginFormOnPage.elements.email.focus();
      }
    }
  }

  var emailPattern = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
  var phoneCharsPattern = /^[+]?[\d\s\-()]{7,25}$/;

  function validateStrongPassword(v) {
    if (v.length < 8) return 'Use at least 8 characters.';
    if (!/[A-Za-z]/.test(v) || !/\d/.test(v)) return 'Include at least one letter and one number.';
    return '';
  }

  var rules = {
    login: {
      email: function (v) { return emailPattern.test(v.trim()) ? '' : 'Enter a valid email address.'; },
      password: function (v) { return v.length >= 1 ? '' : 'Enter your password.'; },
    },
    signup: {
      fullName: function (v) {
        var name = v.trim();
        if (name.length < 2) return 'Enter your full name.';
        if (name.length > 80) return 'Name is too long.';
        return '';
      },
      email: function (v) { return emailPattern.test(v.trim()) ? '' : 'Enter a valid email address.'; },
      phoneNumber: function (v) {
        var trimmed = v.trim();
        if (!trimmed) return 'Enter your phone number.';
        var digits = trimmed.replace(/\D/g, '');
        if (!phoneCharsPattern.test(trimmed) || digits.length < 9 || digits.length > 15) {
          return 'Enter a valid phone number (9 to 15 digits).';
        }
        return '';
      },
      kitchenName: function (v) {
        if (getSelectedAccountType() !== 'kitchen_partner') return '';
        var name = v.trim();
        if (name.length < 2) return 'Enter your kitchen or business name.';
        if (name.length > 120) return 'Kitchen name is too long.';
        return '';
      },
      serviceArea: function (v) {
        if (getSelectedAccountType() !== 'kitchen_partner') return '';
        var area = v.trim();
        if (area.length < 2) return 'Enter your neighbourhood or service area.';
        if (area.length > 120) return 'Service area is too long.';
        return '';
      },
      password: validateStrongPassword,
      confirmPassword: function (v, form) {
        if (v.length < 1) return 'Please confirm your password.';
        return v === form.elements.password.value ? '' : 'Those passwords do not match.';
      },
      terms: function (_, form) {
        return form.elements.terms.checked ? '' : 'Please accept the terms to continue.';
      },
    },
    forgot: {
      resetEmail: function (v) { return emailPattern.test(v.trim()) ? '' : 'Enter a valid email address.'; },
    },
    reset: {
      resetCode: function (v) { return /^\d{6}$/.test(v.trim()) ? '' : 'Enter the 6-digit recovery code.'; },
      resetNewPassword: validateStrongPassword,
      resetConfirmPassword: function (v, form) {
        if (v.length < 1) return 'Please confirm your new password.';
        return v === form.elements.resetNewPassword.value ? '' : 'Those passwords do not match.';
      },
    },
  };

  function setError(form, name, message) {
    var input = form.elements[name];
    var error = document.getElementById(name + '-error');
    if (!input || !error) return;
    var shell = input.closest('.input-shell');
    if (shell) shell.classList.toggle('has-error', Boolean(message));
    input.setAttribute('aria-invalid', String(Boolean(message)));
    if (message) input.setAttribute('aria-describedby', name + '-error');
    else input.removeAttribute('aria-describedby');
    error.textContent = message;
    error.hidden = !message;
  }

  function validate(form, name) {
    var formType = form.getAttribute('data-form');
    var rule = rules[formType] && rules[formType][name];
    if (!rule) return true;
    var message = rule(form.elements[name].value, form);
    setError(form, name, message);
    return !message;
  }

  var PARTNER_DOCUMENTS = [
    { name: 'ownerId', label: 'Owner ID', types: ['pdf', 'jpg', 'jpeg', 'png'], kinds: 'a PDF, JPG or PNG file' },
    { name: 'cipcCertificate', label: 'CIPC certificate', types: ['pdf', 'jpg', 'jpeg', 'png'], kinds: 'a PDF, JPG or PNG file' },
    { name: 'businessAddress', label: 'Proof of business address', types: ['pdf', 'jpg', 'jpeg', 'png'], kinds: 'a PDF, JPG or PNG file' },
    { name: 'bankProof', label: 'Bank confirmation', types: ['pdf', 'jpg', 'jpeg', 'png'], kinds: 'a PDF, JPG or PNG file' },
    { name: 'coaCertificate', label: 'Certificate of acceptability', types: ['pdf', 'jpg', 'jpeg', 'png'], kinds: 'a PDF, JPG or PNG file' },
    { name: 'menu', label: 'Menu', types: ['pdf'], kinds: 'a PDF file' },
    { name: 'kitchenBanner', label: 'Kitchen banner', types: ['jpg', 'jpeg', 'png'], kinds: 'a JPG or PNG image' },
  ];
  var MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

  // Returns a message for the first missing or unsuitable document, or '' when all seven are fine.
  function partnerDocumentProblem(form) {
    for (var i = 0; i < PARTNER_DOCUMENTS.length; i++) {
      var doc = PARTNER_DOCUMENTS[i];
      var input = form.elements[doc.name];
      var file = input && input.files && input.files[0];
      var problem = '';
      if (!file) problem = 'Please upload your ' + doc.label + ' (' + doc.kinds + ').';
      else if (doc.types.indexOf(String(file.name.split('.').pop() || '').toLowerCase()) < 0) problem = doc.label + ' must be ' + doc.kinds + '. "' + file.name + '" is not.';
      else if (file.size > MAX_DOCUMENT_BYTES) problem = doc.label + ' is larger than 10 MB. Please upload a smaller file.';
      else if (!file.size) problem = doc.label + ' is an empty file. Please choose it again.';
      if (problem) {
        if (input) input.focus();
        return problem;
      }
    }
    return '';
  }

  function setButtonLoading(button, loadingText) {
    if (!button) return function () {};
    var originalNodes = Array.from(button.childNodes);
    button.disabled = true;
    button.textContent = loadingText;
    return function () {
      button.disabled = false;
      button.replaceChildren();
      originalNodes.forEach(function (node) {
        button.appendChild(node);
      });
    };
  }

  // Inline password reset panel toggle (index.html)
  var openResetBtn = document.querySelector('[data-open-reset]');
  var closeResetBtn = document.querySelector('[data-close-reset]');
  var forgotForm = document.querySelector('form[data-form="forgot"]');
  var resetForm = document.querySelector('form[data-form="reset"]');
  var activeResetEmail = '';

  if (openResetBtn && forgotForm && resetForm) {
    openResetBtn.addEventListener('click', function () {
      hideNotice();
      var loginEmailInput = document.getElementById('email');
      var resetEmailInput = document.getElementById('resetEmail');
      if (loginEmailInput && resetEmailInput && loginEmailInput.value.trim()) {
        resetEmailInput.value = loginEmailInput.value.trim();
      }
      forgotForm.hidden = false;
      resetForm.hidden = true;
      authState.resetMode = true;
      syncAuthView();
      if (resetEmailInput) resetEmailInput.focus();
    });
  }

  if (closeResetBtn && forgotForm && resetForm) {
    closeResetBtn.addEventListener('click', function () {
      hideNotice();
      authState.resetMode = false;
      forgotForm.hidden = false;
      resetForm.hidden = true;
      syncAuthView();
    });
  }

  // ------------------------------------------------------------------ Account verification
  // After sign-up (signup.html) or when an unverified account logs in (index.html), the person enters
  // the 6-digit code we sent by email or SMS. A correct code verifies the account and signs them in.
  var verifyPanel = null;
  var verifyTimer = null;

  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
    });
  }

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  function closeVerifyPanel() {
    if (verifyTimer) window.clearInterval(verifyTimer);
    verifyTimer = null;
    if (verifyPanel) verifyPanel.remove();
    verifyPanel = null;
    syncAuthView();
  }

  function openVerifyPanel(info, opts) {
    opts = opts || {};
    if (verifyPanel) verifyPanel.remove();
    if (verifyTimer) window.clearInterval(verifyTimer);
    var email = info.email;
    var channels = info.channels || { email: true, sms: false };
    var channel = info.channel || 'email';

    ['.mode-switch', '.auth-social-block', 'form[data-form="login"]', 'form[data-form="signup"]', '[data-reset-panel]', '[data-testid="text-account-switch"]'].forEach(function (sel) {
      var node = document.querySelector(sel);
      if (node) node.hidden = true;
    });
    var kicker = document.querySelector('.form-kicker');
    var title = document.querySelector('.form-heading h2');
    var subtitle = document.querySelector('.form-subtitle');
    [kicker, title, subtitle].forEach(function (node) { if (node && !node.dataset.defaultText) node.dataset.defaultText = node.textContent; });

    verifyPanel = make('div', 'verify-panel');
    verifyPanel.setAttribute('data-verify-panel', '');
    var lead = make('p', 'verify-lead');
    var preview = make('p', 'verify-preview');
    var form = make('form', 'auth-form verify-form');
    form.noValidate = true;
    var wrap = make('div', 'field-wrap');
    var label = make('label', 'field-label', '6-digit code');
    label.setAttribute('for', 'verifyCode');
    var shell = make('div', 'input-shell');
    var input = make('input');
    input.id = 'verifyCode';
    input.name = 'verifyCode';
    input.type = 'text';
    input.inputMode = 'numeric';
    input.maxLength = 6;
    input.placeholder = '123456';
    input.autocomplete = 'one-time-code';
    input.setAttribute('aria-describedby', 'verifyCode-error');
    input.setAttribute('data-testid', 'input-verify-code');
    var err = make('p', 'field-error');
    err.id = 'verifyCode-error';
    err.setAttribute('role', 'alert');
    err.hidden = true;
    shell.appendChild(input);
    wrap.append(label, shell, err);
    var submit = make('button', 'submit-button', 'Verify and continue');
    submit.type = 'submit';
    submit.setAttribute('data-testid', 'button-verify');
    form.append(wrap, submit);

    var actions = make('div', 'verify-actions');
    var resend = make('button', 'verify-link');
    resend.type = 'button';
    resend.setAttribute('data-testid', 'button-resend-code');
    var swap = make('button', 'verify-link');
    swap.type = 'button';
    swap.setAttribute('data-testid', 'button-switch-channel');
    actions.append(resend, swap);
    var back = make('button', 'reset-back-button', opts.fromSignup ? '← Back to log in' : '← Back to log in');
    back.type = 'button';
    verifyPanel.append(lead, preview, form, actions, back);

    var anchor = document.querySelector('.form-bottom');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(verifyPanel, anchor);
    else document.querySelector('form[data-form]').parentNode.appendChild(verifyPanel);

    function render(data) {
      if (data.channel) channel = data.channel;
      if (kicker) kicker.textContent = 'VERIFY YOUR ACCOUNT';
      if (title) title.textContent = channel === 'sms' ? 'Check your phone.' : 'Check your email.';
      if (subtitle) subtitle.textContent = 'For your security, every new account is verified before it can be used.';
      lead.textContent = data.sendError
        ? data.sendError
        : data.sentTo
          ? 'We sent a 6-digit code to ' + data.sentTo + '. It expires in 10 minutes.'
          : 'Enter the code we sent you, or ask for a new one.';
      lead.classList.toggle('is-error', Boolean(data.sendError));
      preview.hidden = !data.previewCode;
      preview.textContent = data.previewCode
        ? 'Test mode: no ' + (channel === 'sms' ? 'SMS' : 'email') + ' service is set up yet, so your code is ' + data.previewCode + '.'
        : '';
      var other = channel === 'sms' ? 'email' : 'sms';
      swap.hidden = !channels[other];
      swap.textContent = other === 'sms' ? 'Text the code to my phone instead' : 'Email the code instead';
      countdown(data.resendInSeconds || 0);
    }

    function countdown(seconds) {
      if (verifyTimer) window.clearInterval(verifyTimer);
      var left = seconds;
      function tick() {
        resend.disabled = left > 0;
        resend.textContent = left > 0 ? 'Send a new code in ' + left + 's' : 'Send a new code';
        if (left <= 0 && verifyTimer) { window.clearInterval(verifyTimer); verifyTimer = null; }
        left -= 1;
      }
      tick();
      if (seconds > 0) verifyTimer = window.setInterval(tick, 1000);
    }

    function showFieldError(message) {
      err.textContent = message || '';
      err.hidden = !message;
      input.setAttribute('aria-invalid', message ? 'true' : 'false');
    }

    function requestCode(nextChannel, button) {
      hideNotice();
      button.disabled = true;
      return postJson('/api/auth/verification/send', { email: email, channel: nextChannel }).then(function (r) {
        if (!r.ok) {
          showNotice((r.data && r.data.error) || 'Could not send a new code.', 'error');
          if (r.data && r.data.retryAfter) countdown(r.data.retryAfter);
          else button.disabled = false;
          return;
        }
        if (r.data.verification && r.data.verification.required) render(r.data.verification);
        showNotice(r.data.verification && r.data.verification.previewCode ? 'A new code is ready.' : r.data.message, 'success');
        input.value = '';
        input.focus();
      }).catch(function () {
        showNotice('Unable to reach the server. Please try again.', 'error');
        button.disabled = false;
      }).finally(function () { if (button === swap) swap.disabled = false; });
    }

    resend.addEventListener('click', function () { requestCode(channel, resend); });
    swap.addEventListener('click', function () { requestCode(channel === 'sms' ? 'email' : 'sms', swap); });
    back.addEventListener('click', function () {
      hideNotice();
      if (opts.fromSignup) { window.location.href = 'index.html'; return; }
      closeVerifyPanel();
    });
    input.addEventListener('input', function () {
      var digits = input.value.replace(/\D/g, '').slice(0, 6);
      if (input.value !== digits) input.value = digits;
      showFieldError('');
      if (notice && notice.classList.contains('is-error')) hideNotice();
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      hideNotice();
      if (!/^\d{6}$/.test(input.value)) { showFieldError('Enter the 6-digit code.'); input.focus(); return; }
      var restore = setButtonLoading(submit, 'Checking code...');
      postJson('/api/auth/verification/confirm', { email: email, code: input.value }).then(function (r) {
        if (!r.ok) {
          showFieldError(r.data && r.data.fieldErrors && r.data.fieldErrors.verifyCode ? r.data.fieldErrors.verifyCode : '');
          showNotice((r.data && r.data.error) || 'That code did not work.', 'error');
          input.select();
          restore();
          return;
        }
        var user = r.data.user;
        if (verifyTimer) window.clearInterval(verifyTimer);
        showNotice('Your account is verified. Opening ' + (user.partnerApplication ? 'your application' : 'your account') + '...', 'success');
        window.location.href = user.role === 'ADMIN' ? 'admin.html' : user.dashboardRoute || '/app';
      }).catch(function () {
        showNotice('Unable to reach the server. Please try again.', 'error');
        restore();
      });
    });

    render(info);
    input.focus();
  }

  document.querySelectorAll('form[data-form]').forEach(function (form) {
    var formType = form.getAttribute('data-form');
    var formRules = rules[formType];
    if (!formRules) return;
    var touched = {};

    Object.keys(formRules).forEach(function (name) {
      var input = form.elements[name];
      if (!input) return;
      var eventName = input.type === 'checkbox' ? 'change' : 'blur';
      input.addEventListener(eventName, function () {
        if (input.type === 'checkbox' && notice && notice.classList.contains('is-error')) {
          hideNotice();
        }
        touched[name] = true;
        validate(form, name);
      });
      input.addEventListener('input', function () {
        if (formType === 'reset' && name === 'resetCode') {
          var digitsOnly = input.value.replace(/\D/g, '').slice(0, 6);
          if (input.value !== digitsOnly) input.value = digitsOnly;
        }
        if (notice && notice.classList.contains('is-error')) hideNotice();
        if (touched[name]) validate(form, name);
        if (formType === 'signup' && name === 'password' && signupConfirmInput && signupConfirmInput.value) {
          validate(form, 'confirmPassword');
        }
        if (
          formType === 'reset' &&
          name === 'resetNewPassword' &&
          form.elements.resetConfirmPassword &&
          form.elements.resetConfirmPassword.value
        ) {
          validate(form, 'resetConfirmPassword');
        }
      });
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      hideNotice();
      var firstInvalid = null;
      Object.keys(formRules).forEach(function (name) {
        touched[name] = true;
        if (!validate(form, name) && !firstInvalid) {
          firstInvalid = form.elements[name];
        }
      });
      if (firstInvalid) {
        firstInvalid.focus();
        return;
      }

      var submitBtn = form.querySelector('button[type="submit"]');

      if (formType === 'forgot') {
        var restoreForgot = setButtonLoading(submitBtn, 'Sending code...');
        var targetEmail = form.elements.resetEmail.value.trim();
        fetch('/api/auth/forgot-password', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Requested-With': 'fetch',
          },
          body: JSON.stringify({ email: targetEmail }),
        })
          .then(function (res) {
            return res.json().then(function (data) {
              return { ok: res.ok, data: data };
            });
          })
          .then(function (result) {
            if (!result.ok) {
              if (result.data && result.data.fieldErrors && result.data.fieldErrors.resetEmail) {
                setError(form, 'resetEmail', result.data.fieldErrors.resetEmail);
              }
              showNotice((result.data && result.data.error) || 'Could not send recovery code.', 'error');
              return;
            }
            activeResetEmail = targetEmail;
            forgotForm.hidden = true;
            resetForm.hidden = false;
            showNotice(result.data.message, 'success');
            var codeInput = document.getElementById('resetCode');
            if (codeInput) codeInput.focus();
          })
          .catch(function () {
            showNotice('Unable to reach the authentication server. Please try again.', 'error');
          })
          .finally(restoreForgot);
        return;
      }

      if (formType === 'reset') {
        var restoreReset = setButtonLoading(submitBtn, 'Updating password...');
        fetch('/api/auth/reset-password', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Requested-With': 'fetch',
          },
          body: JSON.stringify({
            email: activeResetEmail,
            code: form.elements.resetCode.value.trim(),
            newPassword: form.elements.resetNewPassword.value,
            confirmPassword: form.elements.resetConfirmPassword.value,
          }),
        })
          .then(function (res) {
            return res.json().then(function (data) {
              return { ok: res.ok, data: data };
            });
          })
          .then(function (result) {
            if (!result.ok) {
              if (result.data && result.data.fieldErrors) {
                Object.keys(result.data.fieldErrors).forEach(function (field) {
                  setError(form, field, result.data.fieldErrors[field]);
                });
              }
              showNotice((result.data && result.data.error) || 'Could not reset password.', 'error');
              return;
            }
            resetForm.reset();
            authState.resetMode = false;
            forgotForm.hidden = false;
            resetForm.hidden = true;
            syncAuthView();
            var loginEmailInput = document.getElementById('email');
            if (loginEmailInput && activeResetEmail) {
              loginEmailInput.value = activeResetEmail;
            }
            showNotice(result.data.message, 'success');
            var loginPasswordInput = document.getElementById('password');
            if (loginPasswordInput) loginPasswordInput.focus();
          })
          .catch(function () {
            showNotice('Unable to reach the authentication server. Please try again.', 'error');
          })
          .finally(restoreReset);
        return;
      }

      var selectedType = formType === 'signup' ? getSelectedAccountType() : 'customer';
      var isPartnerSignup = formType === 'signup' && selectedType === 'kitchen_partner';

      // Check each partner document here, so a wrong file type or a big file is caught before uploading.
      if (isPartnerSignup) {
        var docProblem = partnerDocumentProblem(form);
        if (docProblem) {
          showNotice(docProblem, 'error');
          return;
        }
      }

      var restoreSubmit = setButtonLoading(
        submitBtn,
        formType === 'signup'
          ? isPartnerSignup
            ? 'Submitting application...'
            : 'Creating account...'
          : 'Logging in...'
      );

      var endpoint = formType === 'signup' ? '/api/auth/register' : '/api/auth/login';
      var payload =
        formType === 'signup'
          ? {
              accountType: selectedType,
              fullName: form.elements.fullName.value.trim(),
              email: form.elements.email.value.trim(),
              phoneNumber: form.elements.phoneNumber.value.trim(),
              kitchenName:
                isPartnerSignup && form.elements.kitchenName
                  ? form.elements.kitchenName.value.trim()
                  : undefined,
              serviceArea:
                isPartnerSignup && form.elements.serviceArea
                  ? form.elements.serviceArea.value.trim()
                  : undefined,
              password: form.elements.password.value,
              confirmPassword: form.elements.confirmPassword.value,
              termsAccepted: Boolean(form.elements.terms.checked),
            }
          : {
              email: form.elements.email.value.trim(),
              password: form.elements.password.value,
              rememberMe: Boolean(form.elements.rememberMe && form.elements.rememberMe.checked),
            };

      var requestOptions = {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
           'X-Requested-With': 'fetch',
        },
      };

     if (isPartnerSignup) {
       var formData = new FormData(form);

       formData.set('accountType', selectedType);
       formData.set('fullName', payload.fullName);
       formData.set('email', payload.email);
       formData.set('phoneNumber', payload.phoneNumber);
       formData.set('kitchenName', payload.kitchenName);
       formData.set('serviceArea', payload.serviceArea);
       formData.set('password', payload.password);
       formData.set('confirmPassword', payload.confirmPassword);
       formData.set('termsAccepted', String(payload.termsAccepted));

       requestOptions.body = formData;
     } else {
       requestOptions.headers['Content-Type'] = 'application/json';
       requestOptions.body = JSON.stringify(payload);
     }

     fetch(endpoint, requestOptions)

        .then(function (res) {
          return res.json().then(function (data) {
            return { ok: res.ok, data: data };
          });
        })
        .then(function (result) {
          if (!result.ok && result.data && result.data.verificationRequired && result.data.verification) {
            if (form.elements.password) form.elements.password.value = '';
            openVerifyPanel(result.data.verification);
            showNotice(result.data.error, 'success');
            return;
          }
          if (!result.ok) {
            if (result.data && result.data.fieldErrors) {
              Object.keys(result.data.fieldErrors).forEach(function (field) {
                setError(form, field, result.data.fieldErrors[field]);
              });
            }
            showNotice(
              (result.data && result.data.error) ||
                'Unable to complete your request. Please try again.',
              'error'
            );
            return;
          }

          var user = result.data.user;
          if (formType === 'signup' && result.data.verification && result.data.verification.required) {
            if (strengthWrap) strengthWrap.hidden = true;
            openVerifyPanel(result.data.verification, { fromSignup: true });
            showNotice(result.data.message, 'success');
            return;
          }
          if (formType === 'signup') {
            form.reset();
            syncAccountTypeUI();
            if (strengthWrap) strengthWrap.hidden = true;
            try {
              window.sessionStorage.setItem(
                'jjk_registered_flash',
                JSON.stringify({
                  email: user.email,
                  message:
                    result.data.message ||
                    (isPartnerSignup
                      ? 'Kitchen partner application submitted! Our team will review and approve your application.'
                      : 'Account created successfully! Sign in with your email and password.'),
                })
              );
            } catch {
              // Ignore storage restrictions
            }
            showNotice(
              isPartnerSignup
                ? 'Application submitted! Redirecting you to the sign-in page...'
                : 'Account created! Redirecting you to the sign-in page...',
              'success'
            );
            window.setTimeout(function () {
              window.location.href = 'index.html?registered=1';
            }, 700);
            return;
          }

          authState.accessToken = result.data.accessToken || null;
          authState.emailUser = {
            displayName: user.fullName,
            email: user.email,
            phoneNumber: user.phoneNumber || '',
            role: user.role || 'CUSTOMER',
            accountType: user.accountType || 'customer',
            partnerApplication: user.partnerApplication || null,
            createdAt: user.createdAt,
            providerLabel: 'Email & Password',
          };
          form.reset();
          // Admins go to the admin page; every other role goes to its workspace.
          if (user.role === 'ADMIN') {
            showNotice('Welcome back, ' + user.fullName + '. Opening the admin page...', 'success');
            window.location.href = 'admin.html';
            return;
          }

          showNotice('Welcome back, ' + user.fullName + '. Opening your workspace...', 'success');
          window.location.href = user.dashboardRoute || '/app';
        })
        .catch(function () {
          showNotice('Unable to reach the authentication server. Please try again.', 'error');
        })
        .finally(restoreSubmit);
    });
  });
})();
