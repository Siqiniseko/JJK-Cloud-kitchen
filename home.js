/* JJKhozatech Cloud Kitchen: landing page (home.html).
 *   - Mobile menu
 *   - Signed-in visitors see "Open my account" instead of sign-up buttons
 *   - Live "Kitchens near you": areas, kitchens and dishes from the public catalog API
 * All server data is written with textContent. */
(function () {
  'use strict';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function money(cents) { return 'R ' + (cents / 100).toFixed(2); }
  function getJson(url) {
    return fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  var year = $('[data-year]');
  if (year) year.textContent = String(new Date().getFullYear());

  // ---------------------------------------------------------------- Mobile menu
  var toggle = $('[data-menu-toggle]');
  var nav = $('[data-nav]');
  function setMenu(open) {
    nav.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  }
  if (toggle && nav) {
    toggle.addEventListener('click', function () { setMenu(!nav.classList.contains('is-open')); });
    $all('a', nav).forEach(function (a) { a.addEventListener('click', function () { setMenu(false); }); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && nav.classList.contains('is-open')) { setMenu(false); toggle.focus(); } });
    window.matchMedia('(min-width: 1101px)').addEventListener('change', function (m) { if (m.matches) setMenu(false); });
  }

  // ---------------------------------------------------------------- Signed in?
  var signedIn = false;
  fetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d || !d.user) return;
      signedIn = true;
      var route = d.user.dashboardRoute || '/index.html';
      var first = (d.user.fullName || '').split(' ')[0];
      $all('[data-signed-out]').forEach(function (n) { n.hidden = true; });
      $all('[data-signed-in]').forEach(function (n) { n.hidden = false; n.setAttribute('href', route); });
      var label = $('[data-account-label]');
      if (label && first) label.textContent = 'Hi ' + first + ' · My account';
      $all('[data-order-cta]').forEach(function (a) { a.setAttribute('href', route); a.textContent = 'Order now'; });
    })
    .catch(function () {});

  // ---------------------------------------------------------------- Kitchens near you
  var areaSelect = $('[data-area]');
  var live = $('[data-live]');
  var MAX_DISHES = 8;

  function empty(text) { return el('p', 'live__empty', text); }

  function initials(name) {
    return name.split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join('');
  }

  function kitchenCard(k) {
    var card = el('article', 'kitchen');
    var banner = el('div', 'kitchen__banner');
    if (k.bannerUrl) {
      var img = el('img');
      img.src = k.bannerUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', function () { banner.replaceChildren(document.createTextNode(initials(k.name))); });
      banner.appendChild(img);
    } else {
      banner.textContent = initials(k.name);
    }
    var body = el('div', 'kitchen__body');
    body.appendChild(el('h3', null, k.name));
    var meta = el('div', 'kitchen__meta');
    meta.appendChild(el('span', 'status ' + (k.acceptingOrders ? 'status--open' : 'status--closed'), k.acceptingOrders ? 'Taking orders' : 'Not taking orders right now'));
    meta.appendChild(el('span', null, k.operatingHours ? 'Open ' + k.operatingHours : 'Open all day'));
    body.appendChild(meta);
    card.append(banner, body);
    return card;
  }

  function dishCard(item, category) {
    var card = el('article', 'dish');
    var photo = el('div', 'dish__photo');
    if (item.photoUrl) {
      var img = el('img');
      img.src = item.photoUrl;
      img.alt = item.name;
      img.loading = 'lazy';
      photo.appendChild(img);
    } else {
      photo.innerHTML = '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11h18a9 9 0 0 1-18 0Z"/><path d="M7 7c0-1 1-1 1-2s-1-1-1-2M12 7c0-1 1-1 1-2s-1-1-1-2M17 7c0-1 1-1 1-2s-1-1-1-2"/></svg>';
    }
    var body = el('div', 'dish__body');
    body.appendChild(el('span', 'dish__cat', category));
    body.appendChild(el('h3', null, item.name));
    if (item.description) body.appendChild(el('p', null, item.description));
    body.appendChild(el('span', 'dish__price', money(item.priceCents)));
    card.append(photo, body);
    return card;
  }

  function showArea(area) {
    live.replaceChildren(empty('Loading ' + area + '…'));
    getJson('/api/catalog/menu?area=' + encodeURIComponent(area)).then(function (m) {
      if (areaSelect.value !== area) return; // the visitor picked another area meanwhile
      var parts = [];
      var open = m.kitchens.filter(function (k) { return k.acceptingOrders; }).length;
      var kTitle = el('h3', 'live__title', 'Kitchens in ' + m.serviceArea);
      kTitle.appendChild(el('span', null, open + ' of ' + m.kitchens.length + ' taking orders now'));
      parts.push(el('div', null));
      parts[0].append(kTitle);
      var kRow = el('div', 'kitchen-row');
      m.kitchens.forEach(function (k) { kRow.appendChild(kitchenCard(k)); });
      parts[0].appendChild(kRow);
      kTitle.style.marginBottom = '14px';

      // A taste of the menu: dishes with photos first.
      var dishes = [];
      m.categories.forEach(function (c) { c.items.forEach(function (i) { if (i.available) dishes.push({ item: i, category: c.name }); }); });
      dishes.sort(function (a, b) { return (b.item.photoUrl ? 1 : 0) - (a.item.photoUrl ? 1 : 0); });
      if (dishes.length) {
        var dWrap = el('div', null);
        var dTitle = el('h3', 'live__title', 'On the menu');
        dTitle.appendChild(el('span', null, dishes.length > MAX_DISHES ? 'Showing ' + MAX_DISHES + ' of ' + dishes.length + ' dishes' : dishes.length + ' dishes'));
        dTitle.style.marginBottom = '14px';
        var dRow = el('div', 'dish-row');
        dishes.slice(0, MAX_DISHES).forEach(function (d) { dRow.appendChild(dishCard(d.item, d.category)); });
        dWrap.append(dTitle, dRow);
        parts.push(dWrap);
      }

      var cta = el('div', 'live__cta');
      cta.appendChild(el('p', null, open
        ? 'Delivery in ' + m.serviceArea + ' is ' + money(m.deliveryFeeCents) + ', or collect it for free.'
        : 'No kitchen is taking orders in ' + m.serviceArea + ' right now. Check back soon.'));
      var go = el('a', 'btn btn--sun', signedIn ? 'Order now' : 'Create an account to order');
      go.setAttribute('href', signedIn ? ($('[data-signed-in]') || {}).getAttribute('href') || '/index.html' : '/signup.html');
      go.setAttribute('data-order-cta', '');
      cta.appendChild(go);
      parts.push(cta);
      live.replaceChildren.apply(live, parts);
    }).catch(function () {
      live.replaceChildren(empty('We could not load the menu for ' + area + '. Please try again in a moment.'));
    });
  }

  // ---------------------------------------------------------------- Kitchens near me
  // The browser asks the visitor first. The position is only used for this search and is not stored.
  var nearBtn = $('[data-near-me]');
  function km(n) { if (n < 0.1) return 'under 100 m'; return (n < 10 ? n.toFixed(1) : String(Math.round(n))).replace('.0', '') + ' km'; }
  function getLocation() {
    return new Promise(function (resolve, reject) {
      if (!window.isSecureContext || !navigator.geolocation) return reject(new Error('This browser cannot share its location. Choose your area instead.'));
      navigator.geolocation.getCurrentPosition(function (p) { resolve({ lat: p.coords.latitude, lng: p.coords.longitude }); }, function (err) {
        reject(new Error(err.code === 1
          ? 'Location is blocked for this site. Allow it in your browser settings, or choose your area instead.'
          : 'We could not find your location. Try again, or choose your area instead.'));
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
    });
  }
  function nearCard(k) {
    var card = kitchenCard(k);
    var meta = $('.kitchen__meta', card);
    var dist = el('span', 'distance', km(k.distanceKm) + ' away');
    meta.insertBefore(dist, meta.firstChild);
    $('.kitchen__body', card).appendChild(el('span', 'reach ' + (k.deliversToYou ? 'reach--yes' : 'reach--no'),
      k.deliversToYou ? 'Delivers to you' : 'Collection only · delivers up to ' + km(k.deliveryRadiusKm)));
    return card;
  }
  if (nearBtn && live) {
    var nearLabel = nearBtn.innerHTML;
    nearBtn.addEventListener('click', function () {
      nearBtn.disabled = true;
      nearBtn.textContent = 'Finding you…';
      getLocation().then(function (p) {
        return getJson('/api/catalog/nearby?lat=' + encodeURIComponent(p.lat) + '&lng=' + encodeURIComponent(p.lng));
      }).then(function (d) {
        if (!d.kitchens.length) {
          live.replaceChildren(empty('No kitchens near you have shared their location yet. Choose your area instead.'));
          return;
        }
        var head = el('h3', 'live__title', 'Kitchens near you');
        head.appendChild(el('span', null, 'Closest first · ' + d.kitchens.filter(function (k) { return k.deliversToYou; }).length + ' deliver to you'));
        head.style.marginBottom = '14px';
        var row = el('div', 'kitchen-row');
        d.kitchens.slice(0, 9).forEach(function (k) { row.appendChild(nearCard(k)); });
        var wrap = el('div', null);
        wrap.append(head, row);
        var cta = el('div', 'live__cta');
        cta.appendChild(el('p', null, 'Sign in to see their menus and order. We only use your location for this search.'));
        var go = el('a', 'btn btn--sun', signedIn ? 'Order now' : 'Create an account to order');
        go.setAttribute('href', signedIn ? (($('[data-signed-in]') || {}).getAttribute('href') || '/index.html') : '/signup.html');
        cta.appendChild(go);
        live.replaceChildren(wrap, cta);
      }).catch(function (e) {
        live.replaceChildren(empty(e.message || 'We could not find kitchens near you. Choose your area instead.'));
      }).then(function () { nearBtn.disabled = false; nearBtn.innerHTML = nearLabel; });
    });
  }

  if (areaSelect && live) {
    getJson('/api/catalog/areas').then(function (d) {
      var areas = d.areas || [];
      var faq = $('[data-faq-areas]');
      if (!areas.length) {
        areaSelect.replaceChildren(el('option', null, 'No areas yet'));
        live.replaceChildren(empty('Our first kitchens are getting ready. Create an account and we will be ready for you soon.'));
        return;
      }
      areaSelect.replaceChildren.apply(areaSelect, areas.map(function (a) { var o = el('option', null, a); o.value = a; return o; }));
      areaSelect.disabled = false;
      var saved = null;
      try { saved = window.localStorage.getItem('jjk_area'); } catch (e) { saved = null; }
      areaSelect.value = saved && areas.indexOf(saved) >= 0 ? saved : areas[0];
      areaSelect.addEventListener('change', function () {
        try { window.localStorage.setItem('jjk_area', areaSelect.value); } catch (e) { /* storage off */ }
        showArea(areaSelect.value);
      });
      if (faq) {
        faq.textContent = 'Right now our kitchens cook for: ' + areas.join(', ') + '. We are adding more areas as new kitchens join.';
      }
      showArea(areaSelect.value);
    }).catch(function () {
      areaSelect.replaceChildren(el('option', null, 'Unavailable'));
      live.replaceChildren(empty('We could not load the kitchens right now. Please try again in a moment.'));
    });
  }
})();
