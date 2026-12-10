/* JJKhozatech Cloud Kitchen — customer screens: Home, Order food, My orders, My details.
 * Loaded after app.js on Customer.html, and on Kitchen.html so kitchen applicants can still order food.
 * Uses the helpers app.js shares on window.JJK. All server data is rendered with textContent. */
(function () {
  'use strict';

  var A = window.JJK;
  if (!A) return;
  var $ = A.$, el = A.el, money = A.money, btn = A.btn,
    field = A.field, input = A.input, textarea = A.textarea, select = A.select, header = A.header,
    toast = A.toast, api = A.api, fail = A.fail, state = A.state, show = A.show, openOrder = A.openOrder,
    orderCard = A.orderCard, isCustomer = A.isCustomer, isActiveOrder = A.isActiveOrder;

  var NOT_PAID = ['PLACED', 'PAYMENT_FAILED', 'REJECTED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED'];
  var MAX_QTY = 20;
  // cart.location / cart.placeLabel: the delivery spot the customer chose (kept in this browser only).
  var cart = { items: new Map(), area: '', method: 'COLLECTION', address: '', notes: '', restored: false, location: null, placeLabel: '', kitchenId: null };
  function km(n) { if (n < 0.1) return 'under 100 m'; return (n < 10 ? n.toFixed(1) : String(Math.round(n))).replace('.0', '') + ' km'; }


  function firstName() { return String(state.me.fullName || '').trim().split(' ')[0] || 'there'; }

  // Small counter on a sidebar button (cart items, orders in progress).
  function setNavCount(view, n) {
    var b = $('[data-nav] button[data-view="' + view + '"]');
    if (!b) return;
    var badge = $('.ui-count', b);
    if (!n) { if (badge) badge.remove(); return; }
    if (!badge) { badge = el('span', { className: 'ui-count' }); b.appendChild(badge); }
    badge.textContent = String(n);
  }

  function cartCount() { return Array.from(cart.items.values()).reduce(function (s, l) { return s + l.qty; }, 0); }

  // The cart is kept in this browser, so a refresh or sign-in later does not lose it.
  function cartKey() { return 'jjk-cart-' + state.me.id; }
  function saveCart() {
    setNavCount('order', cartCount());
    try {
      localStorage.setItem(cartKey(), JSON.stringify({
        area: cart.area, method: cart.method, notes: cart.notes,
        location: cart.location, placeLabel: cart.placeLabel, kitchenId: cart.items.size ? cart.kitchenId : null,
        items: Array.from(cart.items.values()).map(function (l) { return { id: l.item.id, qty: l.qty }; }),
      }));
    } catch (e) { /* storage blocked: the cart simply won't survive a refresh */ }
  }
  function savedCart() {
    try {
      var s = JSON.parse(localStorage.getItem(cartKey()) || 'null');
      return s && typeof s === 'object' ? s : null;
    } catch (e) { return null; }
  }

  function updateOrderBadge(orders) { setNavCount('myorders', orders.filter(isActiveOrder).length); }

  function customerQuick(o) {
    if (o.canPay) return [btn('Pay ' + money(o.totalCents), function () { openOrder(o.id); }, 'is-primary')];
    if (o.canGiveFeedback) return [btn('Rate order', function () { openOrder(o.id); })];
    return [btn(isActiveOrder(o) ? 'Track order' : 'View details', function () { openOrder(o.id); })];
  }

  // ---- Home
  function viewHome(main) {
    // On the 15-second refresh the screen is already showing: update it in place instead of
    // flashing "Loading…" (which made the page flicker and jump).
    var body = $(':scope > .ws-home-body', main);
    if (!body) {
      body = el('div', { className: 'ws-stack ws-home-body' }, [el('p', { className: 'ws-empty', text: 'Loading your orders…' })]);
      main.replaceChildren(
        header('WELCOME', 'Hi, ' + firstName() + '!', 'Track your orders or find something new to eat.', btn('Order food', function () { show('order'); }, 'is-primary ws-cta')),
        body
      );
    }

    return Promise.all([api('/api/orders'), api('/api/me/profile')]).then(function (r) {
      var orders = r[0].orders;
      var profile = r[1];
      updateOrderBadge(orders);
      var active = orders.filter(isActiveOrder);
      var past = orders.filter(function (o) { return !isActiveOrder(o); });
      var toPay = orders.filter(function (o) { return o.canPay; });
      var toRate = orders.filter(function (o) { return o.canGiveFeedback; });
      var spent = orders.filter(function (o) { return NOT_PAID.indexOf(o.status) < 0; }).reduce(function (s, o) { return s + o.totalCents; }, 0);

      function stat(label, value, attention) {
        return el('div', { className: 'ui-stat' + (attention ? ' is-attention' : '') }, [el('p', { className: 'ui-stat-label', text: label }), el('p', { className: 'ui-stat-value', text: value })]);
      }

      var kids = [el('div', { className: 'ui-stats' }, [
        stat('In progress', String(active.length), active.length > 0),
        stat('Completed', String(orders.filter(function (o) { return o.status === 'COMPLETED'; }).length)),
        stat('Total spent', money(spent)),
        el('div', { className: 'ui-stat' }, [el('p', { className: 'ui-stat-label', text: 'Delivering to' }),
          el('p', { className: 'ws-stat-text', text: profile.defaultAddress || 'No address saved yet' }),
          profile.defaultAddress ? null : el('button', { className: 'ui-link-button ws-dark-link', text: 'Add address', attrs: { type: 'button' }, on: { click: function () { show('profile'); } } })]),
      ])];

      if (toPay.length) {
        kids.push(el('div', { className: 'ws-alert' }, [
          el('span', { text: toPay.length === 1 ? 'Order ' + toPay[0].orderNumber + ' is waiting for payment. The kitchen only starts once it is paid.' : toPay.length + ' orders are waiting for payment. The kitchen only starts once they are paid.' }),
          btn(toPay.length === 1 ? 'Pay now' : 'View orders', function () { if (toPay.length === 1) openOrder(toPay[0].id); else show('myorders'); }, 'is-primary'),
        ]));
      }

      kids.push(el('section', { className: 'ui-card' }, [
        el('div', { className: 'ws-card-head' }, [el('h2', { text: 'Orders in progress' }), active.length ? el('span', { className: 'ui-muted', text: 'Updates automatically' }) : null]),
        active.length
          ? el('div', { className: 'ws-order-list' }, active.map(function (o) { return orderCard(o, customerQuick(o)); }))
          : el('div', { className: 'ws-empty' }, [el('p', { text: 'Nothing cooking right now.' }), btn('Browse the menu', function () { show('order'); }, 'is-primary')]),
      ]));

      if (past.length) {
        kids.push(el('section', { className: 'ui-card' }, [
          el('div', { className: 'ws-card-head' }, [el('h2', { text: toRate.length ? 'Recent orders · ' + toRate.length + ' to rate' : 'Recent orders' }),
            el('button', { className: 'ui-link-button ws-dark-link', text: 'See all', attrs: { type: 'button' }, on: { click: function () { show('myorders'); } } })]),
          el('div', { className: 'ws-order-list' }, past.slice(0, 3).map(function (o) { return orderCard(o, customerQuick(o)); })),
        ]));
      }
      body.replaceChildren.apply(body, kids);
    }).catch(function (e) { body.replaceChildren(el('p', { className: 'ws-empty', text: e.message })); });
  }

  // ---- Order food
  function viewOrderFood(main) {
    var areaSel = select([['', 'Loading areas…']], '', { 'aria-label': 'Service area' });
    var search = input({ type: 'search', placeholder: 'Search the menu', 'aria-label': 'Search the menu' });
    var menuWrap = el('div', { className: 'ws-menu' });
    var cartWrap = el('aside', { className: 'ws-cart', attrs: { 'aria-label': 'Your order', id: 'ws-cart' } });
    var cartBar = el('button', { className: 'ws-cart-bar', attrs: { type: 'button' }, on: { click: function () { cartWrap.scrollIntoView({ behavior: 'smooth', block: 'start' }); } } });
    // "Deliver to": the customer types their address (or uses where they are) and sees the kitchens near it.
    var deliverBar = el('section', { className: 'ws-deliver', attrs: { 'aria-label': 'Delivery address' } });
    var areaMode = false;
    var savedAddressHint = '';
    var lastPlaceLabel = ''; // the address before "Change", so the delivery address follows the new one
    main.replaceChildren(
      header('ORDER', 'What are you craving?', 'Enter your delivery address to see the kitchens near you.',
        el('div', { className: 'ws-tools' }, [field('Search the menu', search)])),
      deliverBar,
      el('div', { className: 'ws-grid-menu' }, [menuWrap, cartWrap]),
      cartBar
    );
    var menuData = null;
    var cartError = '';
    var selectedKitchen = null;
    var nearby = null; // kitchens sorted by distance, after "Find kitchens near me"

    function renderDeliverBar() {
      if (cart.location && !areaMode) {
        deliverBar.replaceChildren(el('div', { className: 'ws-deliver-set' }, [
          el('span', { className: 'ws-deliver-pin', attrs: { 'aria-hidden': 'true' }, text: '📍' }),
          el('div', { className: 'ws-deliver-text' }, [
            el('span', { className: 'ws-deliver-kicker', text: 'Deliver to' }),
            el('strong', { text: cart.placeLabel || 'Your current location' }),
          ]),
          btn('Change', function () { lastPlaceLabel = cart.placeLabel; cart.location = null; cart.placeLabel = ''; nearby = null; saveCart(); renderDeliverBar(); renderMenu(); var q = $('input', deliverBar); if (q) q.focus(); }),
        ]));
        return;
      }
      var finder = A.placeSearch(function (p) { setPlace(p.lat, p.lng, p.label); }, 'Enter your delivery address, e.g. 12 Vilakazi St, Orlando West');
      var q = $('input', finder);
      q.setAttribute('aria-label', 'Your delivery address');
      if (savedAddressHint && !q.value) q.value = savedAddressHint;
      deliverBar.replaceChildren(
        el('h2', { text: 'Where should we deliver?' }),
        finder,
        el('div', { className: 'ws-deliver-more' }, [
          btn('📍 Use my current location', useCurrentLocation),
          el('button', { className: 'ui-link-button ws-dark-link', text: areaMode ? 'Hide areas' : 'Or choose an area', attrs: { type: 'button' }, on: { click: function () { areaMode = !areaMode; renderDeliverBar(); } } }),
        ]),
        areaMode ? field('Area', areaSel) : el('span')
      );
      if (areaMode) areaSel.focus();
    }

    function setPlace(lat, lng, label) {
      var previous = cart.placeLabel || lastPlaceLabel;
      cart.location = { lat: lat, lng: lng };
      cart.placeLabel = label || '';
      // Use it as the delivery address unless the customer already typed their own.
      if (label && (!cart.address.trim() || cart.address === previous)) cart.address = label;
      areaMode = false;
      saveCart();
      renderDeliverBar();
      renderCart();
      return loadNearby();
    }

    function useCurrentLocation() {
      return A.getLocation().then(function (p) {
        return api('/api/geo/reverse?lat=' + p.lat + '&lng=' + p.lng)
          .then(function (d) { return d.place ? d.place.label : ''; }, function () { return ''; })
          .then(function (label) { return setPlace(p.lat, p.lng, label); });
      }).catch(fail);
    }

    function loadNearby() {
      if (!cart.location) return Promise.resolve();
      menuWrap.replaceChildren(el('p', { className: 'ws-empty', text: 'Finding kitchens near you…' }));
      return api('/api/catalog/nearby?lat=' + cart.location.lat + '&lng=' + cart.location.lng).then(function (d) {
        nearby = d;
        if (!cart.items.size) selectedKitchen = null;
        else if (selectedKitchen) {
          // Same kitchen, new address: update how far it is and whether it delivers there.
          var fresh = d.kitchens.filter(function (k) { return k.id === selectedKitchen.id; })[0];
          selectedKitchen = Object.assign({}, selectedKitchen, fresh || { distanceKm: null, deliversToYou: false });
          renderCart();
        }
        renderMenu();
      }).catch(function (e) { menuWrap.replaceChildren(el('p', { className: 'ws-empty', text: e.message })); });
    }

    // Kitchens nearest first, with the distance and whether they deliver to the customer.
    function nearbyCards() {
      var list = nearby.kitchens;
      return el('div', { className: 'ws-kitchen-picker' }, [
        el('div', { className: 'ws-near-head' }, [
          el('p', { className: 'ws-kitchens', text: list.length
            ? list.length + ' kitchen' + (list.length === 1 ? '' : 's') + ' near this address, closest first. Tap one to see its menu.'
            : 'No kitchens near this address have shared their location yet. Try choosing an area.' }),
          el('button', { className: 'ui-link-button ws-dark-link', text: 'Choose an area instead', attrs: { type: 'button' }, on: { click: function () { areaMode = true; nearby = null; renderDeliverBar(); renderMenu(); } } }),
        ]),
        el('div', { className: 'ws-kitchen-cards' }, list.map(function (k) {
          return el('button', { className: 'ws-kitchen-card ' + (k.acceptingOrders ? 'is-open' : 'is-closed'),
            attrs: { type: 'button', 'aria-label': 'Open the menu for ' + k.name + ', ' + km(k.distanceKm) + ' away' }, on: { click: function () { openNearby(k); } } }, [
            k.bannerUrl
              ? el('img', { className: 'ws-kitchen-banner', attrs: { src: k.bannerUrl, alt: '', loading: 'lazy' } })
              : el('span', { className: 'ws-kitchen-banner is-empty', text: k.name }),
            el('strong', { text: k.name }),
            el('span', { className: 'ws-distance', text: km(k.distanceKm) + ' away · ' + k.serviceArea }),
            el('span', { className: 'ws-reach ' + (k.deliversToYou ? 'is-yes' : 'is-no'), text: k.deliversToYou ? 'Delivers to you' : 'Collection only (delivers up to ' + km(k.deliveryRadiusKm) + ')' }),
            el('span', { className: 'ws-kitchen-status', text: k.acceptingOrders ? 'Open now' : 'Not taking orders right now' }),
          ]);
        })),
      ]);
    }

    function openNearby(k) {
      if (cart.items.size && selectedKitchen && selectedKitchen.id !== k.id &&
          !window.confirm('Opening another kitchen empties your cart. Continue?')) return;
      if (!selectedKitchen || selectedKitchen.id !== k.id) cart.items.clear();
      cart.area = k.serviceArea;
      if (Array.prototype.some.call(areaSel.options, function (o) { return o.value === k.serviceArea; })) areaSel.value = k.serviceArea;
      // Too far to deliver: start on collection.
      if (!k.deliversToYou && cart.method === 'DELIVERY') { cart.method = 'COLLECTION'; toast(k.name + ' delivers up to ' + km(k.deliveryRadiusKm) + '. You can collect your order there.'); }
      selectedKitchen = k;
      cart.kitchenId = k.id;
      saveCart();
      search.value = '';
      loadMenu();
    }

    function itemsById() {
      var m = new Map();
      (menuData ? menuData.categories : []).forEach(function (c) { c.items.forEach(function (i) { m.set(i.id, i); }); });
      return m;
    }

    function kitchenCards() {
  var open = menuData.kitchens.filter(function (k) { return k.acceptingOrders; });
  return el('div', { className: 'ws-kitchen-picker' }, [
    el('p', { className: 'ws-kitchens', text: open.length
      ? 'Tap a kitchen to see its menu. ' + open.length + ' open in ' + menuData.serviceArea + ' right now.'
      : 'No kitchens in ' + menuData.serviceArea + ' are taking orders right now. You can still look at their menus.' }),
    el('div', { className: 'ws-kitchen-cards' }, menuData.kitchens.map(function (k) {
      return el('button', { className: 'ws-kitchen-card ' + (k.acceptingOrders ? 'is-open' : 'is-closed'),
        attrs: { type: 'button', 'aria-label': 'Open the menu for ' + k.name }, on: { click: function () { openKitchen(k); } } }, [
        k.bannerUrl
          ? el('img', { className: 'ws-kitchen-banner', attrs: { src: k.bannerUrl, alt: '', loading: 'lazy' } })
          : el('span', { className: 'ws-kitchen-banner is-empty', text: k.name }),
        el('strong', { text: k.name }),
        el('span', { text: (k.acceptingOrders ? 'Open' : 'Not taking orders') + (k.operatingHours ? ' · Hours ' + k.operatingHours : k.acceptingOrders ? ' · All day' : '') }),
      ]);
    })),
  ]);
}

function openKitchen(k) {
  if (cart.items.size && selectedKitchen && selectedKitchen.id !== k.id &&
      !window.confirm('Opening another kitchen empties your cart. Continue?')) return;
  if (!selectedKitchen || selectedKitchen.id !== k.id) { cart.items.clear(); }
  selectedKitchen = k;
  cart.kitchenId = k.id;
  saveCart();
  search.value = '';
  loadMenu();
}

function backToKitchens() {
  if (cart.items.size && !window.confirm('Going back to the kitchen list empties your cart. Continue?')) return;
  cart.items.clear();
  saveCart();
  selectedKitchen = null;
  search.value = '';
  if (nearby) { renderMenu(); renderCart(); return; }
  loadMenu();
}

    function renderMenu() {
      if (!selectedKitchen && nearby) { menuWrap.replaceChildren(nearbyCards()); return; }
      if (!menuData) {
        menuWrap.replaceChildren(el('p', { className: 'ws-empty', text: areaSel.options.length > 1 ? 'Enter your delivery address above to see the kitchens near you.' : 'No kitchens are taking orders yet. Please check back soon.' }));
        return;
      }
      if (!selectedKitchen) { menuWrap.replaceChildren(kitchenCards()); return; }
var term = search.value.trim().toLowerCase();
var kids = [el('div', { className: 'ws-kitchen-head' }, [
  btn('← All kitchens', backToKitchens),
  el('strong', { text: selectedKitchen.name }),
  el('span', { className: 'ui-muted', text: selectedKitchen.acceptingOrders ? 'Open now' : 'Not taking orders right now. You can still look at the menu.' }),
])];
      var shown = 0;
      menuData.categories.forEach(function (c) {
        var items = c.items.filter(function (i) { return !term || (i.name + ' ' + (i.description || '') + ' ' + c.name).toLowerCase().indexOf(term) >= 0; });
        if (!items.length) return;
        shown += items.length;
        kids.push(el('section', { className: 'ws-category' }, [el('h2', { text: c.name }), el('div', { className: 'ws-items' }, items.map(function (i) {
          var line = cart.items.get(i.id);
          var control = !i.available
            ? el('span', { className: 'ui-muted', text: 'Unavailable' })
            : line
              ? el('span', { className: 'ws-qty' }, [
                  el('button', { text: '−', attrs: { type: 'button', 'aria-label': 'Remove one ' + i.name }, on: { click: function () { changeQty(i, -1); } } }),
                  el('span', { text: String(line.qty), attrs: { 'aria-label': line.qty + ' in your order' } }),
                  el('button', { text: '+', attrs: { type: 'button', 'aria-label': 'Add one more ' + i.name }, on: { click: function () { changeQty(i, 1); } } }),
                ])
              : btn('Add', function () { changeQty(i, 1); }, 'is-primary');
          // Food photos come from the kitchens (Menu & photos on Kitchen.html).
          return el('article', { className: 'ws-item' + (i.photoUrl ? ' has-photo' : '') + (i.available ? '' : ' is-unavailable') + (line ? ' is-in-cart' : '') }, [
            i.photoUrl ? el('div', { className: 'ws-item-photo' }, [el('img', { attrs: { src: i.photoUrl, alt: i.name, loading: 'lazy', decoding: 'async' } })]) : null,
            i.kitchenId ? el('span', { className: 'ws-own-badge', text: 'Kitchen special' }) : null,
            el('h3', { text: i.name }), el('p', { text: i.description || '' }),
            i.allergens ? el('p', { className: 'ws-allergens', text: 'Allergens: ' + i.allergens }) : null,
            el('div', { className: 'ws-item-foot' }, [el('span', { className: 'ws-price', text: money(i.priceCents) }), control]),
          ]);
        }))]));
      });
      if (!shown) kids.push(el('p', { className: 'ws-empty', text: term ? 'Nothing on the menu matches "' + search.value.trim() + '".' : 'This area has no menu items yet.' }));
      menuWrap.replaceChildren.apply(menuWrap, kids);
    }

    function changeQty(i, delta) {
      var line = cart.items.get(i.id) || { item: i, qty: 0 };
      if (line.qty + delta > MAX_QTY) return toast('You can order at most ' + MAX_QTY + ' of one item.', true);
      line.qty += delta;
      if (line.qty <= 0) cart.items.delete(i.id); else cart.items.set(i.id, line);
      cartError = '';
      saveCart();
      renderMenu();
      renderCart();
    }

    function totals() {
      var lines = Array.from(cart.items.values());
      var subtotal = lines.reduce(function (s, l) { return s + l.item.priceCents * l.qty; }, 0);
      var fee = cart.method === 'DELIVERY' && menuData ? menuData.deliveryFeeCents : 0;
      return { lines: lines, subtotal: subtotal, fee: fee, total: subtotal + fee };
    }

    function renderCart() {
      var t = totals();
      var count = cartCount();
      var seg = el('div', { className: 'ws-segment', attrs: { role: 'radiogroup', 'aria-label': 'Collection or delivery' } }, ['COLLECTION', 'DELIVERY'].map(function (m) {
        var r = input({ type: 'radio', name: 'method', value: m });
        r.checked = cart.method === m;
        r.addEventListener('change', function () { cart.method = m; cartError = ''; saveCart(); renderCart(); });
        return el('label', {}, [r, m === 'DELIVERY' ? 'Delivery' + (menuData && menuData.deliveryFeeCents ? ' · ' + money(menuData.deliveryFeeCents) : '') : 'Collect']);
      }));
      var addr = textarea({ placeholder: 'Street address, complex/unit, landmark', maxlength: '300', rows: '2' });
      addr.value = cart.address;
      addr.addEventListener('input', function () { cart.address = addr.value; });
      var useHere = cart.location
        ? el('p', { className: 'ws-fine ws-use-here', text: '📍 The driver gets a map pin for your delivery address. Add your house or unit number above.' })
        : el('button', { className: 'ui-link-button ws-dark-link ws-use-here', text: '📍 Pin my address on the map', attrs: { type: 'button' }, on: { click: function () {
          deliverBar.scrollIntoView({ behavior: 'smooth', block: 'center' });
          var q = $('input', deliverBar); if (q) q.focus();
        } } });
      var reach = selectedKitchen && selectedKitchen.distanceKm != null && cart.method === 'DELIVERY' && !selectedKitchen.deliversToYou
        ? el('p', { className: 'ui-form-error', text: selectedKitchen.name + ' delivers up to ' + km(selectedKitchen.deliveryRadiusKm) + ' and you are ' + km(selectedKitchen.distanceKm) + ' away. Choose Collect.' })
        : null;
      var notes = input({ placeholder: 'e.g. no onions, extra sauce', maxlength: '300' });
      notes.value = cart.notes;
      notes.addEventListener('input', function () { cart.notes = notes.value; saveCart(); });
      var place = btn(t.lines.length ? 'Place order · ' + money(t.total) : 'Add items to order', placeOrder, 'is-primary ws-place');
      place.disabled = !t.lines.length || !menuData;

      cartWrap.replaceChildren.apply(cartWrap, [
        el('div', { className: 'ws-card-head' }, [el('h2', { text: 'Your order' }),
          t.lines.length ? el('button', { className: 'ui-link-button ws-dark-link', text: 'Clear', attrs: { type: 'button' }, on: { click: function () {
            if (!window.confirm('Remove everything from your order?')) return;
            cart.items.clear(); saveCart(); renderMenu(); renderCart();
          } } }) : null]),
        t.lines.length ? null : el('p', { className: 'ui-muted', text: 'Your cart is empty. Tap "Add" on anything you like.' }),
      ].concat(t.lines.map(function (l) {
        return el('div', { className: 'ws-cart-line' }, [
          el('span', { text: l.item.name }), el('span', { text: money(l.item.priceCents * l.qty) }),
          el('span', { className: 'ws-qty' }, [
            el('button', { text: '−', attrs: { type: 'button', 'aria-label': 'Remove one ' + l.item.name }, on: { click: function () { changeQty(l.item, -1); } } }),
            el('span', { text: String(l.qty) }),
            el('button', { text: '+', attrs: { type: 'button', 'aria-label': 'Add one ' + l.item.name }, on: { click: function () { changeQty(l.item, 1); } } }),
          ]),
        ]);
      })).concat([
        seg,
        cart.method === 'DELIVERY' ? field('Delivery address', addr) : null,
        cart.method === 'DELIVERY' ? useHere : null,
        reach,
        field('Notes for the kitchen (optional)', notes),
        el('div', { className: 'ws-totals' }, [
          el('div', {}, [el('span', { text: 'Subtotal' }), el('span', { text: money(t.subtotal) })]),
          t.fee ? el('div', {}, [el('span', { text: 'Delivery' }), el('span', { text: money(t.fee) })]) : null,
          el('div', { className: 'ws-total' }, [el('span', { text: 'Total' }), el('span', { text: money(t.total) })]),
        ].filter(Boolean)),
        cartError ? el('p', { className: 'ui-form-error', text: cartError, attrs: { role: 'alert' } }) : null,
        place,
        t.lines.length ? el('p', { className: 'ws-fine', text: 'You pay on the next step. The kitchen starts once payment is confirmed.' }) : null,
      ]).filter(Boolean));

      cartBar.hidden = !count;
      cartBar.textContent = 'View your order · ' + count + ' item' + (count === 1 ? '' : 's') + ' · ' + money(t.total);
    }

    function placeOrder(e) {
      var t = totals();
      if (cart.method === 'DELIVERY' && cart.address.trim().length < 5) {
        cartError = 'Enter your delivery address (at least 5 characters).';
        renderCart();
        var box = $('textarea', cartWrap);
        if (box) box.focus();
        return;
      }
      e.target.disabled = true;
      e.target.textContent = 'Placing your order…';
      api('/api/orders', { method: 'POST', body: {
        // The order goes to the kitchen the customer chose.
        kitchenId: selectedKitchen ? selectedKitchen.id : undefined,
        serviceArea: cart.area, fulfilmentMethod: cart.method,
        deliveryAddress: cart.method === 'DELIVERY' ? cart.address.trim() : '', notes: cart.notes.trim(),
        // The position the customer shared: checks the kitchen delivers that far, and helps the driver.
        deliveryLatitude: cart.method === 'DELIVERY' && cart.location ? cart.location.lat : undefined,
        deliveryLongitude: cart.method === 'DELIVERY' && cart.location ? cart.location.lng : undefined,
        items: t.lines.map(function (l) { return { menuItemId: l.item.id, quantity: l.qty }; }),
      } }).then(function (d) {
        cart.items.clear();
        cart.notes = '';
        cartError = '';
        saveCart();
        renderMenu();
        renderCart();
        api('/api/orders').then(function (o) { updateOrderBadge(o.orders); }).catch(function () {});
        toast('Order ' + d.order.orderNumber + ' placed with ' + d.order.kitchen.name + '. Pay now to send it to the kitchen.');
        openOrder(d.order.id);
      }).catch(function (err) {
        cartError = err.message + (err.details && err.details.length ? ' ' + err.details.join(' ') : '');
        renderCart();
      });
    }

    function loadMenu() {
      if (!cart.area) { menuData = null; renderMenu(); renderCart(); return; }
      var area = cart.area;
      menuWrap.replaceChildren(el('p', { className: 'ws-empty', text: 'Loading the menu…' }));
      api('/api/catalog/menu?area=' + encodeURIComponent(area) + (selectedKitchen ? '&kitchen=' + encodeURIComponent(selectedKitchen.id) : '')).then(function (d) {
        if (cart.area !== area) return;
        menuData = d;
        // Refresh cart lines with today's menu: drop items that are gone or unavailable, update prices.
        var byId = itemsById();
        var saved = !cart.restored ? savedCart() : null;
        cart.restored = true;
        if (saved && saved.area === area && Array.isArray(saved.items)) {
          saved.items.forEach(function (s) {
            var item = byId.get(s.id);
            var qty = Math.min(MAX_QTY, Math.max(0, Math.floor(Number(s.qty) || 0)));
            if (item && item.available && qty) cart.items.set(item.id, { item: item, qty: qty });
          });
          // Reopen the kitchen the cart was for, so the customer carries on where they were.
          var back = cart.items.size && !selectedKitchen && saved.kitchenId
            ? (d.kitchens || []).filter(function (k) { return k.id === saved.kitchenId; })[0] : null;
          if (back) {
            var near = nearby && nearby.kitchens.filter(function (k) { return k.id === back.id; })[0];
            selectedKitchen = near ? Object.assign({}, back, near) : back;
            cart.kitchenId = back.id;
            loadMenu();
            return;
          }
        }
        var dropped = 0;
        Array.from(cart.items.values()).forEach(function (l) {
          var fresh = byId.get(l.item.id);
          if (!fresh || !fresh.available) { cart.items.delete(l.item.id); dropped += 1; } else l.item = fresh;
        });
        if (dropped) toast(dropped + ' item' + (dropped > 1 ? 's are' : ' is') + ' no longer available and ' + (dropped > 1 ? 'were' : 'was') + ' removed from your order.', true);
        saveCart();
        renderMenu();
        renderCart();
      }).catch(function (e) { menuWrap.replaceChildren(el('p', { className: 'ws-empty', text: e.message })); });
    }

    areaSel.addEventListener('change', function () {
      if (cart.items.size && !window.confirm('Changing your area empties your cart, because kitchens differ by area. Continue?')) {
        areaSel.value = cart.area;
        return;
      }
      cart.area = areaSel.value;
      nearby = null; // browsing by area now
      cart.items.clear();
      saveCart();
      selectedKitchen = null;
      loadMenu();
    });
    search.addEventListener('input', renderMenu);

    Promise.all([api('/api/catalog/areas'), api('/api/me/profile')]).then(function (res) {
      var areas = res[0].areas;
      var profile = res[1];
      if (!cart.restored) {
        var saved = savedCart();
        if (saved) {
          if (saved.area && areas.indexOf(saved.area) >= 0) cart.area = saved.area;
          if (saved.method === 'DELIVERY' || saved.method === 'COLLECTION') cart.method = saved.method;
          if (typeof saved.notes === 'string') cart.notes = saved.notes;
          if (saved.location && typeof saved.location.lat === 'number' && typeof saved.location.lng === 'number') {
            cart.location = { lat: saved.location.lat, lng: saved.location.lng };
            cart.placeLabel = typeof saved.placeLabel === 'string' ? saved.placeLabel : '';
            if (!cart.address && cart.placeLabel) cart.address = cart.placeLabel;
          }
        }
        // An empty cart starts with the customer's saved collection/delivery choice.
        if ((!saved || !saved.items || !saved.items.length) && profile.preferredMethod) cart.method = profile.preferredMethod;
      }
      if (!cart.area && profile.serviceArea && areas.indexOf(profile.serviceArea) >= 0) cart.area = profile.serviceArea;
      if (!cart.address && profile.defaultAddress) cart.address = profile.defaultAddress;
      if (!cart.area && areas.length === 1) cart.area = areas[0];
      areaSel.replaceChildren(el('option', { text: areas.length ? 'Choose your area…' : 'No kitchens are live yet', attrs: { value: '' } }));
      areas.forEach(function (a) { var o = el('option', { text: a, attrs: { value: a } }); if (a === cart.area) o.selected = true; areaSel.appendChild(o); });
      savedAddressHint = profile.defaultAddress || '';
      renderDeliverBar();
      // With a delivery spot: the kitchens near it (like a food delivery app). Otherwise the area, as before.
      // With a delivery spot: the kitchens near it, like a food delivery app. The menu load restores a saved cart.
      if (cart.location) loadNearby();
      loadMenu();
    }).catch(fail);
    renderDeliverBar();
    renderMenu();
    renderCart();
  }

  // ---- My orders
  function viewMyOrders(main) {
    var filter = state.orderFilter || 'active';
    // Same as Home: on refresh, reuse what is on screen instead of flashing "Loading…".
    var list = $(':scope > .ws-myorders-list', main);
    var tabs = list ? $('.ws-tabs', main) : null;
    var search = list ? $('[data-order-search]', main) : null;
    var sort = list ? $('[data-order-sort]', main) : null;
    if (!list || !tabs || !search || !sort) {
      list = el('div', { className: 'ws-order-list ws-myorders-list' }, [el('p', { className: 'ws-empty', text: 'Loading your orders…' })]);
      tabs = el('div', { className: 'ws-tabs', attrs: { role: 'tablist', 'aria-label': 'Which orders' } });
      search = input({ type: 'search', placeholder: 'Order number, kitchen or dish', 'aria-label': 'Search your orders', 'data-order-search': '' });
      search.value = state.orderSearch || '';
      sort = select([['newest', 'Newest first'], ['oldest', 'Oldest first'], ['highest', 'Highest total'], ['lowest', 'Lowest total']],
        state.orderSort || 'newest', { 'aria-label': 'Sort orders', 'data-order-sort': '' });
      main.replaceChildren(
        header('TRACKING', 'My orders', 'Follow each order from the kitchen to your door.', tabs),
        el('div', { className: 'ws-tools ws-order-tools' }, [field('Search', search), field('Sort by', sort)]),
        list);
    }

    return api('/api/orders').then(function (d) {
      updateOrderBadge(d.orders);
      var groups = {
        active: d.orders.filter(isActiveOrder),
        past: d.orders.filter(function (o) { return !isActiveOrder(o); }),
        all: d.orders,
      };
      function render() {
        tabs.replaceChildren.apply(tabs, [['active', 'In progress'], ['past', 'Past'], ['all', 'All']].map(function (t) {
          return el('button', { className: 'ws-tab' + (filter === t[0] ? ' is-active' : ''), text: t[1] + ' (' + groups[t[0]].length + ')',
            attrs: { type: 'button', role: 'tab', 'aria-selected': String(filter === t[0]) },
            on: { click: function () { filter = t[0]; state.orderFilter = filter; render(); } } });
        }));
        var term = search.value.trim().toLowerCase();
        var orders = groups[filter].filter(function (o) {
          if (!term) return true;
          var text = [o.orderNumber, o.kitchen && o.kitchen.name, A.humanize(o.status), o.fulfilmentMethod]
            .concat((o.items || []).map(function (i) { return i.name; })).join(' ').toLowerCase();
          return text.indexOf(term) >= 0;
        });
        var by = sort.value;
        orders.sort(function (a, b) {
          if (by === 'highest') return b.totalCents - a.totalCents;
          if (by === 'lowest') return a.totalCents - b.totalCents;
          var diff = new Date(a.createdAt) - new Date(b.createdAt);
          return by === 'oldest' ? diff : -diff;
        });
        list.replaceChildren.apply(list, orders.length ? orders.map(function (o) { return orderCard(o, customerQuick(o)); }) : [
          term && groups[filter].length
            ? el('div', { className: 'ws-empty' }, [
                el('p', { text: 'No orders match "' + search.value.trim() + '".' }),
                btn('Clear search', function () { search.value = ''; state.orderSearch = ''; render(); }),
              ])
            : el('div', { className: 'ws-empty' }, [
                el('p', { text: !d.orders.length ? "You haven't ordered yet." : filter === 'active' ? 'No orders in progress.' : 'No past orders yet.' }),
                btn('Order food', function () { show('order'); }, 'is-primary'),
              ]),
        ]);
      }
      // Listeners are added once per screen; each refresh points them at the latest orders.
      search.oninput = function () { state.orderSearch = search.value; render(); };
      sort.onchange = function () { state.orderSort = sort.value; render(); };
      render();
    }).catch(fail);
  }

  // ---- My details
  // A labelled input with room for its own error message under it.
  function formRow(label, control, hint) {
    var err = el('p', { className: 'ws-field-error', attrs: { role: 'alert' } });
    err.hidden = true;
    var row = el('label', { className: 'ws-field' }, [label, control, hint ? el('span', { className: 'ws-hint', text: hint }) : null, err].filter(Boolean));
    return { row: row, control: control, setError: function (msg) {
      err.textContent = msg || '';
      err.hidden = !msg;
      if (msg) control.setAttribute('aria-invalid', 'true'); else control.removeAttribute('aria-invalid');
    } };
  }

  function showFieldErrors(rows, e) {
    var errors = (e && e.fieldErrors) || {};
    var first = null;
    Object.keys(rows).forEach(function (k) {
      rows[k].setError(errors[k] || '');
      if (errors[k] && !first) first = rows[k].control;
    });
    if (first) first.focus();
    return Boolean(first);
  }

  function busy(button, on, label) {
    button.disabled = on;
    if (on) { button.dataset.label = button.textContent; button.textContent = label; } else if (button.dataset.label) button.textContent = button.dataset.label;
  }

  function contactCard(p) {
    var rows = {
      fullName: formRow('Full name', input({ maxlength: '80', autocomplete: 'name', required: '' })),
      email: formRow('Email', input({ type: 'email', maxlength: '254', autocomplete: 'email', required: '' }), 'You sign in with this email.'),
      phoneNumber: formRow('Phone number', input({ type: 'tel', maxlength: '25', autocomplete: 'tel', required: '' }), 'Kitchens and drivers use this to reach you about an order.'),
      currentPassword: formRow('Current password', input({ type: 'password', maxlength: '128', autocomplete: 'current-password' }), 'Needed because you are changing your sign-in email.'),
    };
    var original = { fullName: p.fullName || '', email: p.email || '', phoneNumber: p.phoneNumber || '' };
    function fill() {
      rows.fullName.control.value = original.fullName;
      rows.email.control.value = original.email;
      rows.phoneNumber.control.value = original.phoneNumber;
      rows.currentPassword.control.value = '';
      Object.keys(rows).forEach(function (k) { rows[k].setError(''); });
      update();
    }
    function emailChanged() { return rows.email.control.value.trim().toLowerCase() !== original.email.toLowerCase(); }
    function dirty() {
      return rows.fullName.control.value.trim() !== original.fullName || emailChanged() || rows.phoneNumber.control.value.trim() !== original.phoneNumber;
    }
    function update() {
      rows.currentPassword.row.hidden = !emailChanged();
      save.disabled = !dirty();
      cancel.hidden = !dirty();
    }
    var save = btn('Save changes', submit, 'is-primary');
    var cancel = btn('Undo changes', fill);
    var form = el('form', { className: 'ws-form', attrs: { novalidate: '' }, on: { submit: function (e) { e.preventDefault(); submit(); }, input: update } }, [
      rows.fullName.row, rows.email.row, rows.phoneNumber.row, rows.currentPassword.row,
      el('div', { className: 'ui-actions' }, [save, cancel]),
    ]);
    function submit() {
      if (!dirty()) return;
      var body = {
        fullName: rows.fullName.control.value.trim(),
        email: rows.email.control.value.trim(),
        phoneNumber: rows.phoneNumber.control.value.trim(),
      };
      // Quick checks here; the server checks everything again.
      var local = {};
      if (body.fullName.length < 2) local.fullName = 'Enter your full name.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(body.email)) local.email = 'Enter a valid email address.';
      if (body.phoneNumber.replace(/\D/g, '').length < 9) local.phoneNumber = 'Enter a valid phone number, e.g. 071 234 5678.';
      if (emailChanged()) {
        body.currentPassword = rows.currentPassword.control.value;
        if (!body.currentPassword) local.currentPassword = 'Enter your current password to change your email.';
      }
      if (showFieldErrors(rows, { fieldErrors: local })) return;
      busy(save, true, 'Saving…');
      api('/api/me/account', { method: 'PUT', body: body }).then(function (d) {
        state.me = d.user;
        $('[data-me-name]').textContent = d.user.fullName;
        $('[data-me-email]').textContent = d.user.email + ' · ' + A.humanize(d.user.role);
        original = { fullName: d.user.fullName, email: d.user.email, phoneNumber: d.user.phoneNumber };
        busy(save, false);
        fill();
        toast(body.email.toLowerCase() !== p.email.toLowerCase() ? 'Saved. Use ' + d.user.email + ' next time you sign in.' : 'Your contact details have been saved.');
        p.email = d.user.email;
      }).catch(function (e) {
        busy(save, false);
        update();
        if (!showFieldErrors(rows, e)) fail(e);
      });
    }
    fill();
    return el('div', { className: 'ui-card' }, [
      el('h2', { text: 'Contact details' }),
      el('p', { className: 'ui-muted', text: 'Keep these up to date so we can reach you about your orders.' }),
      form,
    ]);
  }

  function preferencesCard(p, areas) {
    var areaSel = select([['', 'No preference']], '', { 'aria-label': 'Preferred area' });
    areas.concat(p.serviceArea && areas.indexOf(p.serviceArea) < 0 ? [p.serviceArea] : []).forEach(function (a) {
      var o = el('option', { text: a, attrs: { value: a } }); if (a === p.serviceArea) o.selected = true; areaSel.appendChild(o);
    });
    var method = p.preferredMethod || '';
    var seg = el('div', { className: 'ws-segment ws-segment-3', attrs: { role: 'radiogroup', 'aria-label': 'Collect or delivery' } }, [['', 'No preference'], ['COLLECTION', 'Collect'], ['DELIVERY', 'Delivery']].map(function (m) {
      var r = input({ type: 'radio', name: 'pref-method', value: m[0] });
      r.checked = method === m[0];
      r.addEventListener('change', function () { method = m[0]; });
      return el('label', {}, [r, m[1]]);
    }));
    var rows = { defaultAddress: formRow('Default delivery address', textarea({ maxlength: '300', placeholder: 'Street address, complex/unit, landmark', rows: '3', autocomplete: 'street-address' })) };
    rows.defaultAddress.control.value = p.defaultAddress || '';
    var save = btn('Save preferences', function () {
      var address = rows.defaultAddress.control.value.trim();
      if (method === 'DELIVERY' && address.length < 5 && showFieldErrors(rows, { fieldErrors: { defaultAddress: 'Add your delivery address (at least 5 characters).' } })) return;
      busy(save, true, 'Saving…');
      api('/api/me/profile', { method: 'PUT', body: { defaultAddress: address, serviceArea: areaSel.value, preferredMethod: method } }).then(function (saved) {
        showFieldErrors(rows, {});
        cart.address = saved.defaultAddress || cart.address;
        if (!cart.items.size) {
          if (saved.serviceArea) cart.area = saved.serviceArea;
          if (saved.preferredMethod) cart.method = saved.preferredMethod;
          saveCart();
        }
        toast('Your preferences have been saved.');
      }).catch(function (e) { if (!showFieldErrors(rows, e)) fail(e); }).finally(function () { busy(save, false); });
    }, 'is-primary');
    return el('div', { className: 'ui-card' }, [
      el('h2', { text: 'Ordering preferences' }),
      el('p', { className: 'ui-muted', text: 'These fill in your next order for you. You can still change them on each order.' }),
      field('Preferred service area', areaSel),
      el('div', { className: 'ws-field' }, [el('span', { text: 'Usually I want to' }), seg]),
      rows.defaultAddress.row,
      el('div', { className: 'ui-actions' }, [save]),
    ]);
  }

  function passwordCard() {
    var rows = {
      currentPassword: formRow('Current password', input({ type: 'password', maxlength: '128', autocomplete: 'current-password' })),
      newPassword: formRow('New password', input({ type: 'password', maxlength: '128', autocomplete: 'new-password' }), 'At least 8 characters, with a letter and a number.'),
      confirmPassword: formRow('Confirm new password', input({ type: 'password', maxlength: '128', autocomplete: 'new-password' })),
    };
    var showBox = input({ type: 'checkbox' });
    showBox.addEventListener('change', function () {
      Object.keys(rows).forEach(function (k) { rows[k].control.type = showBox.checked ? 'text' : 'password'; });
    });
    var save = btn('Change password', submit, 'is-primary');
    function submit() {
      var cur = rows.currentPassword.control.value;
      var next = rows.newPassword.control.value;
      var local = {};
      if (!cur) local.currentPassword = 'Enter your current password.';
      if (next.length < 8) local.newPassword = 'Use at least 8 characters.';
      else if (!/[A-Za-z]/.test(next) || !/\d/.test(next)) local.newPassword = 'Include at least one letter and one number.';
      if (!local.newPassword && rows.confirmPassword.control.value !== next) local.confirmPassword = 'The two new passwords do not match.';
      if (showFieldErrors(rows, { fieldErrors: local })) return;
      busy(save, true, 'Changing…');
      api('/api/me/password', { method: 'PUT', body: { currentPassword: cur, newPassword: next } }).then(function () {
        Object.keys(rows).forEach(function (k) { rows[k].control.value = ''; rows[k].setError(''); });
        toast('Password changed. Other devices have been signed out.');
      }).catch(function (e) { if (!showFieldErrors(rows, e)) fail(e); }).finally(function () { busy(save, false); });
    }
    return el('div', { className: 'ui-card' }, [
      el('h2', { text: 'Password' }),
      el('p', { className: 'ui-muted', text: 'Changing it signs you out on other phones and computers.' }),
      el('form', { className: 'ws-form', attrs: { novalidate: '' }, on: { submit: function (e) { e.preventDefault(); submit(); } } }, [
        rows.currentPassword.row, rows.newPassword.row, rows.confirmPassword.row,
        el('label', { className: 'ws-check' }, [showBox, 'Show passwords']),
        el('div', { className: 'ui-actions' }, [save]),
      ]),
    ]);
  }

  function viewProfile(main) {
    main.replaceChildren(header('ACCOUNT', 'My details', 'Update your contact details, ordering preferences and password.'),
      el('p', { className: 'ws-empty', text: 'Loading your details…' }));
    Promise.all([api('/api/me/profile'), api('/api/catalog/areas')]).then(function (r) {
      var p = r[0];
      main.replaceChildren.apply(main, [
        header('ACCOUNT', 'My details', 'Update your contact details, ordering preferences and password.'),
        el('div', { className: 'ws-profile' }, [contactCard(p), preferencesCard(p, r[1].areas), passwordCard()]),
        p.memberSince ? el('p', { className: 'ws-fine', text: 'Customer since ' + new Date(p.memberSince).toLocaleDateString() + '.' }) : null,
      ].filter(Boolean));
    }).catch(fail);
  }

  // ---- Register the screens and hook into start-up and the 15-second refresh
  A.VIEWS.home = { label: 'Home', render: viewHome, poll: true };
  A.VIEWS.order = { label: 'Order food', render: viewOrderFood };
  A.VIEWS.myorders = { label: 'My orders', render: viewMyOrders, poll: true };
  A.VIEWS.profile = { label: 'My details', render: viewProfile };

  A.hooks.onStart.push(function () {
    if (!isCustomer()) return;
    // Lets customer.css fit the 4 menu buttons on phones (partner applicants have a 5th, so they keep the wrapping menu).
    if (!state.me.partnerApplication) document.body.classList.add('is-customer');
    var saved = savedCart();
    setNavCount('order', saved && Array.isArray(saved.items) ? saved.items.reduce(function (s, i) { return s + (Number(i.qty) || 0); }, 0) : 0);
    if (state.view !== 'home' && state.view !== 'myorders') api('/api/orders').then(function (o) { updateOrderBadge(o.orders); }).catch(function () {});
  });

  // A customer watching an open order sees it move. Finished orders are left alone so a review being typed is kept.
  A.hooks.onPoll.push(function () {
    var id = state.drawerOrderId;
    if (!isCustomer() || !id || $('[data-drawer]').hidden || A.FINISHED.indexOf(state.drawerStatus) >= 0) return;
    api('/api/orders/' + encodeURIComponent(id)).then(function (d) { if (state.drawerOrderId === id) A.renderOrder(d.order); }).catch(function () {});
  });
})();
