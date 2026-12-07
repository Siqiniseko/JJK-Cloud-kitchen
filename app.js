/* JJKhozatech Cloud Kitchen — role-aware workspace (customer, kitchen, fulfilment, operations, auditor).
 * Plain JS. All server data is rendered with textContent (never innerHTML). */
(function () {
  'use strict';

  // ------------------------------------------------------------------ helpers
  var STATUS = {
    PLACED: 'Awaiting payment', PAYMENT_CONFIRMED: 'Paid · awaiting kitchen', PAYMENT_FAILED: 'Payment failed',
    ACCEPTED: 'Accepted', REJECTED: 'Rejected', PREPARING: 'Preparing', QUALITY_CHECKED: 'Quality checked',
    READY_FOR_COLLECTION: 'Ready for collection', OUT_FOR_DELIVERY: 'Out for delivery', COMPLETED: 'Completed',
    CANCELLED: 'Cancelled', REFUND_PENDING: 'Refund pending', REFUNDED: 'Refunded',
    APPLIED: 'Applied', UNDER_REVIEW: 'Under review', APPROVED: 'Approved', ACTIVE: 'Active', SUSPENDED: 'Suspended', CLOSED: 'Closed',
  };
  var ROLE_LABEL = {
    CUSTOMER: 'CUSTOMER', KITCHEN_MANAGER: 'KITCHEN', KITCHEN_STAFF: 'KITCHEN', FULFILMENT_OPERATOR: 'FULFILMENT',
    CENTRAL_OPERATIONS_MANAGER: 'OPERATIONS', VIEWER_AUDITOR: 'AUDITOR',
  };

  var state = { me: null, view: null, drawerOrderId: null, seenNew: null };

  function $(s, r) { return (r || document).querySelector(s); }
  function $all(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function el(tag, o, kids) {
    var n = document.createElement(tag);
    o = o || {};
    if (o.className) n.className = o.className;
    if (o.text !== undefined && o.text !== null) n.textContent = String(o.text);
    if (o.attrs) Object.keys(o.attrs).forEach(function (k) { if (o.attrs[k] !== null && o.attrs[k] !== undefined) n.setAttribute(k, o.attrs[k]); });
    if (o.on) Object.keys(o.on).forEach(function (k) { n.addEventListener(k, o.on[k]); });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function money(c) { return 'R ' + (Number(c || 0) / 100).toFixed(2); }
  function humanize(v) { return String(v || '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, function (c) { return c.toUpperCase(); }); }
  function when(v) {
    if (!v) return '—';
    var d = new Date(v);
    return isNaN(d) ? '—' : d.toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  function ago(v) {
    var m = Math.round((Date.now() - new Date(v).getTime()) / 60000);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago';
  }
  function pill(s) { return el('span', { className: 'ui-pill', text: STATUS[s] || humanize(s), attrs: { 'data-s': s } }); }
  function btn(text, onClick, cls) {
    return el('button', { className: 'ui-btn ' + (cls || ''), text: text, attrs: { type: 'button' }, on: { click: onClick } });
  }
  function field(label, input) { return el('label', { className: 'ws-field' }, [label, input]); }
  function input(attrs) { return el('input', { attrs: attrs }); }
  function textarea(attrs) { return el('textarea', { attrs: attrs }); }
  function select(options, value, attrs) {
    var s = el('select', { attrs: attrs });
    options.forEach(function (o) {
      var opt = el('option', { text: o[1], attrs: { value: o[0] } });
      if (o[0] === value) opt.selected = true;
      s.appendChild(opt);
    });
    return s;
  }
  function header(kicker, title, sub, right) {
    return el('header', { className: 'ui-header' + (right ? ' ui-header-row' : '') }, [
      el('div', {}, [el('p', { className: 'form-kicker', text: kicker }), el('h1', { text: title }), sub ? el('p', { className: 'ui-sub', text: sub }) : null]),
      right || null,
    ]);
  }
  function table(headers, rows, empty) {
    var t = el('table', { className: 'ui-table' });
    t.appendChild(el('thead', {}, [el('tr', {}, headers.map(function (h) { return el('th', { text: h }); }))]));
    var tb = el('tbody');
    if (!rows.length) tb.appendChild(el('tr', {}, [el('td', { className: 'empty', text: empty || 'Nothing here yet.', attrs: { colspan: String(headers.length) } })]));
    rows.forEach(function (r) { tb.appendChild(r); });
    t.appendChild(tb);
    return el('div', { className: 'ui-table-wrap' }, [t]);
  }
  function td(content, cls) {
    var c = el('td', { className: cls });
    if (content instanceof Node) c.appendChild(content); else c.textContent = content === null || content === undefined || content === '' ? '—' : String(content);
    return c;
  }

  var toastTimer;
  function toast(msg, isError) {
    var t = $('[data-toast]');
    t.textContent = msg;
    t.classList.toggle('is-error', Boolean(isError));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 4500);
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { Accept: 'application/json', 'X-Requested-With': 'fetch' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, { method: opts.method || 'GET', credentials: 'same-origin', headers: headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (res.status === 401) { gate('Your session has ended. Please sign in again.'); throw new Error('Signed out.'); }
          if (!res.ok) {
            var fe = data.fieldErrors ? Object.keys(data.fieldErrors).map(function (k) { return data.fieldErrors[k]; }).filter(Boolean) : [];
            var e = new Error(data.error || 'Request failed.');
            e.details = fe;
            throw e;
          }
          return data;
        });
      });
  }
  function fail(e) { toast(e.message, true); }

  function gate(msg) {
    $('[data-app]').hidden = true;
    $('[data-gate]').hidden = false;
    $('[data-gate-text]').textContent = msg;
    $('[data-gate-link]').hidden = false;
  }

  var isOps = function () { return state.me.role === 'CENTRAL_OPERATIONS_MANAGER'; };

  // ------------------------------------------------------------------ order drawer
  var ACTION_LABEL = {
    ACCEPTED: 'Accept order', REJECTED: 'Reject order', PREPARING: 'Start preparing', READY_FOR_COLLECTION: 'Mark ready for collection',
    OUT_FOR_DELIVERY: 'Out for delivery', COMPLETED: 'Record handover & complete', CANCELLED: 'Cancel order', REFUNDED: 'Mark refunded',
  };
  function actionLabel(to) {
    if (to === 'REFUND_PENDING') return state.me.role === 'CUSTOMER' ? 'Cancel & request refund' : 'Start refund';
    return ACTION_LABEL[to] || humanize(to);
  }
  var NEEDS_INPUT = ['REJECTED', 'REFUND_PENDING', 'COMPLETED'];
  var DANGER = ['REJECTED', 'CANCELLED', 'REFUND_PENDING'];

  function openOrder(id) {
    state.drawerOrderId = id;
    $('[data-drawer-body]').replaceChildren(el('p', { className: 'ui-muted', text: 'Loading…' }));
    $('[data-drawer]').hidden = false;
    api('/api/orders/' + encodeURIComponent(id)).then(function (d) { renderOrder(d.order); })
      .catch(function (e) { $('[data-drawer-body]').replaceChildren(el('p', { className: 'ui-form-error', text: e.message })); });
  }
  function closeDrawer() { $('[data-drawer]').hidden = true; state.drawerOrderId = null; refreshView(); }

  function afterAction(d, msg) {
    toast(msg || ('Order ' + d.order.orderNumber + ': ' + (STATUS[d.order.status] || d.order.status)));
    if (state.drawerOrderId === d.order.id) renderOrder(d.order);
    refreshView();
  }

  function progress(order) {
    var steps = ['Paid', 'Accepted', 'Preparing', order.fulfilmentMethod === 'DELIVERY' ? 'On the way' : 'Ready', 'Completed'];
    var rank = { PLACED: 0, PAYMENT_FAILED: 0, PAYMENT_CONFIRMED: 1, ACCEPTED: 2, PREPARING: 3, QUALITY_CHECKED: 3, READY_FOR_COLLECTION: 4, OUT_FOR_DELIVERY: 4, COMPLETED: 5 };
    var r = rank[order.status];
    if (r === undefined) return null;
    return el('div', { className: 'ws-panel' }, [
      el('div', { className: 'ws-progress' }, steps.map(function (_s, i) { return el('span', { className: i < r ? 'is-done' : '' }); })),
      el('div', { className: 'ws-progress-labels' }, steps.map(function (s) { return el('span', { text: s }); })),
    ]);
  }

  function renderOrder(o) {
    state.drawerStatus = o.status;
    var body = $('[data-drawer-body]');
    var kids = [
      el('h2', { text: 'Order ' + o.orderNumber, attrs: { id: 'drawer-title' } }),
      el('div', { className: 'ui-actions' }, [pill(o.status), el('span', { className: 'ui-muted', text: humanize(o.fulfilmentMethod) + ' · ' + o.kitchen.name + ' · ' + when(o.createdAt) })]),
      progress(o),
    ];

    var lines = el('table', { className: 'ws-lines' }, [el('tbody', {}, o.items.map(function (i) {
      return el('tr', {}, [td(i.quantity + ' × ' + i.name + (i.notes ? ' (' + i.notes + ')' : '')), td(money(i.lineTotalCents))]);
    }).concat([
      el('tr', {}, [td('Subtotal'), td(money(o.subtotalCents))]),
      o.deliveryFeeCents ? el('tr', {}, [td('Delivery fee'), td(money(o.deliveryFeeCents))]) : null,
      el('tr', {}, [td(el('strong', { text: 'Total' })), td(el('strong', { text: money(o.totalCents) }))]),
    ].filter(Boolean)))]);
    kids.push(el('h3', { text: 'Items' }), lines);

    var dl = el('dl', { className: 'ui-dl' });
    [isCustomer() ? ['Kitchen', o.kitchen.name] : ['Customer', o.customerName], isCustomer() ? ['Method', humanize(o.fulfilmentMethod)] : ['Phone', o.customerPhone], ['Area', o.serviceArea], ['Address', o.deliveryAddress], ['Notes', o.notes],
      ['Payment', o.payment ? humanize(o.payment.status) + ' · ' + o.payment.reference + ' (sandbox)' : null],
      ['Fulfilment', o.fulfilment ? humanize(o.fulfilment.status) + (o.fulfilment.assignedToMe ? ' · assigned to you' : '') : null],
      ['Handed to', o.fulfilment && o.fulfilment.handoverTo],
    ].forEach(function (r) {
      if (!r[1]) return;
      dl.appendChild(el('dt', { text: r[0] }));
      dl.appendChild(el('dd', { text: r[1] }));
    });
    kids.push(el('h3', { text: 'Details' }), dl);

    if (o.qualityChecks.length) {
      kids.push(el('h3', { text: 'Quality checks' }));
      o.qualityChecks.forEach(function (q) {
        kids.push(el('div', { className: 'ws-panel' }, [
          el('div', { className: 'ui-actions' }, [el('span', { className: 'ui-pill', text: q.passed ? 'Passed' : 'Failed', attrs: { 'data-s': q.passed ? 'COMPLETED' : 'REJECTED' } }), el('span', { className: 'ui-muted', text: when(q.createdAt) })]),
          q.passed ? null : el('p', { text: 'Problem: ' + q.exceptionNotes + ' · Action: ' + q.correctiveAction }),
        ]));
      });
    }

    var actions = buildActions(o);
    if (actions.length) kids.push(el('h3', { text: 'Actions' }));
    actions.forEach(function (a) { kids.push(a); });

    if (o.feedback) {
      kids.push(el('h3', { text: o.feedback.isComplaint ? 'Complaint' : 'Feedback' }),
        el('p', { text: '★'.repeat(o.feedback.rating) + '☆'.repeat(5 - o.feedback.rating) + (o.feedback.comment ? ' — ' + o.feedback.comment : '') }));
    }

    if (o.history && o.history.length) {
      kids.push(el('h3', { text: 'Timeline' }), el('ol', { className: 'ws-timeline' }, o.history.slice().reverse().map(function (h) {
        return el('li', {}, [el('b', { text: STATUS[h.to] || h.to }), el('span', { className: 'ui-muted', text: when(h.at) + ' · ' + humanize(h.role) + (h.note ? ' · ' + h.note : '') })]);
      })));
    }
    body.replaceChildren.apply(body, kids.filter(Boolean));
  }

  function buildActions(o) {
    var out = [];
    var base = '/api/orders/' + encodeURIComponent(o.id);

    if (o.canPay) {
      out.push(el('div', { className: 'ws-panel' }, [
        el('p', { className: 'ws-sandbox', text: 'Sandbox payment. No card details are collected or stored.' }),
        el('div', { className: 'ui-actions' }, [
          btn('Pay ' + money(o.totalCents), function (e) { e.target.disabled = true; api(base + '/payment', { method: 'POST', body: {} }).then(function (d) { afterAction(d, 'Payment confirmed. The kitchen has your order.'); }).catch(fail); }, 'is-primary'),
          btn('Simulate declined card', function () { api(base + '/payment', { method: 'POST', body: { simulateFailure: true } }).then(function (d) { afterAction(d, 'Payment declined (simulated). You can try again.'); }).catch(fail); }),
        ]),
      ]));
    }

    if (o.canClaim) {
      out.push(btn('Claim this delivery', function () { api(base + '/assignment', { method: 'POST', body: {} }).then(function (d) { afterAction(d, 'Delivery claimed.'); }).catch(fail); }, 'is-primary'));
    }

    if (isOps() && o.fulfilmentMethod === 'DELIVERY' && ['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED'].indexOf(o.status) >= 0) {
      var opSel = select([['', 'Choose operator…']], '', { 'aria-label': 'Fulfilment operator' });
      api('/api/operators').then(function (d) { d.operators.forEach(function (op) { opSel.appendChild(el('option', { text: op.fullName, attrs: { value: op.id } })); }); });
      out.push(el('div', { className: 'ws-panel' }, [field('Assign delivery to', opSel), btn('Assign', function () {
        if (!opSel.value) return toast('Choose an operator.', true);
        api(base + '/assignment', { method: 'POST', body: { operatorUserId: opSel.value } }).then(function (d) { afterAction(d, 'Delivery assigned.'); }).catch(fail);
      })]));
    }

    if (o.canQualityCheck) out.push(qcForm(o, base));

    if (o.nextActions.length) {
      var note = textarea({ placeholder: 'Reason / note', maxlength: '300', 'aria-label': 'Note' });
      var handover = input({ placeholder: 'Name of the person who received the order', maxlength: '80' });
      var needsNote = o.nextActions.some(function (a) { return a === 'REJECTED' || (a === 'REFUND_PENDING' && isOps()); });
      var needsHandover = o.nextActions.indexOf('COMPLETED') >= 0;
      var row = el('div', { className: 'ui-actions' }, o.nextActions.map(function (to) {
        return btn(actionLabel(to), function () {
          if (DANGER.indexOf(to) >= 0 && !window.confirm(actionLabel(to) + '?')) return;
          api(base + '/status', { method: 'POST', body: { status: to, note: note.value, handoverTo: handover.value } }).then(function (d) { afterAction(d); })
            .catch(function (e) { toast(e.message + (e.details && e.details.length ? ' ' + e.details.join(' ') : ''), true); });
        }, DANGER.indexOf(to) >= 0 ? 'is-danger' : 'is-primary');
      }));
      out.push(el('div', { className: 'ws-panel' }, [needsHandover ? field('Handed over to', handover) : null, needsNote ? field('Reason', note) : null, row].filter(Boolean)));
    }

    if (o.canReassign) {
      var kSel = select([['', 'Loading kitchens…']], '', { 'aria-label': 'Kitchen' });
      var reason = input({ placeholder: 'Reason for reassignment', maxlength: '300' });
      api(base + '/eligible-kitchens').then(function (d) {
        kSel.replaceChildren(el('option', { text: d.kitchens.length ? 'Choose kitchen…' : 'No other kitchens in this area', attrs: { value: '' } }));
        d.kitchens.forEach(function (k) {
          var opt = el('option', { text: k.name + (k.eligible ? ' (' + k.activeOrders + '/' + k.capacity + ' busy)' : ' — ' + k.reasons.join(' ')), attrs: { value: k.id } });
          opt.disabled = !k.eligible;
          kSel.appendChild(opt);
        });
      }).catch(fail);
      out.push(el('div', { className: 'ws-panel' }, [field('Reassign to another kitchen', kSel), field('Reason', reason), btn('Reassign', function () {
        api(base + '/reassign', { method: 'POST', body: { kitchenId: kSel.value, reason: reason.value } }).then(function (d) { afterAction(d, 'Order reassigned.'); }).catch(fail);
      })]));
    }

    if (o.canGiveFeedback) out.push(feedbackForm(o, base));
    return out;
  }

  function qcForm(o, base) {
    var a = input({ type: 'checkbox' }); var p = input({ type: 'checkbox' }); var f = input({ type: 'checkbox' });
    var notes = input({ placeholder: 'What was wrong?', maxlength: '300' });
    var fix = input({ placeholder: 'Corrective action taken', maxlength: '300' });
    var failWrap = el('div', { className: 'ws-panel' }, [field('Exception', notes), field('Corrective action', fix)]);
    failWrap.hidden = true;
    function sync() { failWrap.hidden = a.checked && p.checked && f.checked; }
    [a, p, f].forEach(function (c) { c.addEventListener('change', sync); });
    sync();
    return el('div', { className: 'ws-panel' }, [
      el('strong', { text: 'Quality check' }),
      el('label', { className: 'ws-check' }, [a, 'Order is accurate (items & quantities)']),
      el('label', { className: 'ws-check' }, [p, 'Packaging is sealed and correct']),
      el('label', { className: 'ws-check' }, [f, 'Food quality meets the brand standard']),
      failWrap,
      btn('Record quality check', function () {
        api(base + '/quality-checks', { method: 'POST', body: { orderAccurate: a.checked, packagingOk: p.checked, foodQualityOk: f.checked, exceptionNotes: notes.value, correctiveAction: fix.value } })
          .then(function (d) { afterAction(d, d.order.status === 'QUALITY_CHECKED' ? 'Quality check passed.' : 'Exception recorded. Fix it and check again.'); }).catch(fail);
      }, 'is-primary'),
    ]);
  }

  function feedbackForm(o, base) {
    var rating = 0;
    var stars = el('div', { className: 'ws-stars', attrs: { role: 'radiogroup', 'aria-label': 'Rating' } });
    function paint() { $all('button', stars).forEach(function (b, i) { b.classList.toggle('is-on', i < rating); b.setAttribute('aria-checked', String(i + 1 === rating)); }); }
    for (var i = 1; i <= 5; i++) {
      (function (n) { stars.appendChild(el('button', { text: '★', attrs: { type: 'button', role: 'radio', 'aria-label': n + ' star' + (n > 1 ? 's' : '') }, on: { click: function () { rating = n; paint(); } } })); })(i);
    }
    var comment = textarea({ placeholder: 'Tell us about your order (optional)', maxlength: '500' });
    var complaint = input({ type: 'checkbox' });
    return el('div', { className: 'ws-panel' }, [
      el('strong', { text: 'How was your order?' }), stars, comment,
      el('label', { className: 'ws-check' }, [complaint, 'This is a complaint']),
      btn('Send feedback', function (e) {
        if (!rating) return toast('Tap a star to rate your order.', true);
        if (complaint.checked && comment.value.trim().length < 5) { comment.focus(); return toast('Please tell us what went wrong.', true); }
        e.target.disabled = true;
        api(base + '/feedback', { method: 'POST', body: { rating: rating, comment: comment.value.trim(), isComplaint: complaint.checked } })
          .then(function (d) { afterAction(d, complaint.checked ? 'Complaint received. Our team will look into it.' : 'Thank you for your feedback.'); })
          .catch(function (err) { e.target.disabled = false; fail(err); });
      }, 'is-primary'),
    ]);
  }

  function orderCard(o, quick) {
    var card = el('div', { className: 'ws-card', attrs: { tabindex: '0', role: 'button', 'aria-label': 'Open order ' + o.orderNumber } , on: {
      click: function (e) { if (e.target.closest('button')) return; openOrder(o.id); },
      keydown: function (e) { if (e.key === 'Enter' && e.target === card) openOrder(o.id); },
    } }, [
      el('div', { className: 'ws-card-top' }, [el('span', { className: 'ws-card-num', text: o.orderNumber }), pill(o.status)]),
      el('div', { className: 'ws-card-items', text: o.items.map(function (i) { return i.quantity + '× ' + i.name; }).join(', ') }),
      // Customers see where their food comes from and what it cost; staff see who ordered.
      isCustomer()
        ? el('div', { className: 'ws-card-meta' }, [el('span', { text: o.kitchen.name + ' · ' + humanize(o.fulfilmentMethod) + ' · ' + money(o.totalCents) }), el('span', { text: isActiveOrder(o) ? ago(o.createdAt) : when(o.createdAt) })])
        : el('div', { className: 'ws-card-meta' }, [el('span', { text: humanize(o.fulfilmentMethod) + ' · ' + o.customerName }), el('span', { text: ago(o.createdAt) })]),
      isCustomer() && isActiveOrder(o) ? progressBar(o) : null,
    ]);
    if (quick && quick.length) card.appendChild(el('div', { className: 'ui-actions' }, quick));
    return card;
  }

  function quickStatus(o, to) {
    return btn(actionLabel(to), function (e) {
      e.target.disabled = true;
      api('/api/orders/' + encodeURIComponent(o.id) + '/status', { method: 'POST', body: { status: to } }).then(function (d) { afterAction(d); }).catch(function (err) { e.target.disabled = false; fail(err); });
    }, 'is-primary');
  }

  function column(title, orders, quickFn, empty) {
    return el('section', { className: 'ws-col' }, [
      el('h2', {}, [el('span', { text: title }), el('span', { text: String(orders.length) })]),
    ].concat(orders.length ? orders.map(function (o) { return orderCard(o, quickFn ? quickFn(o) : null); }) : [el('p', { className: 'ws-empty', text: empty })]));
  }

  // ------------------------------------------------------------------ customer
  var FINISHED = ['COMPLETED', 'CANCELLED', 'REFUNDED', 'REJECTED'];
  var NOT_PAID = ['PLACED', 'PAYMENT_FAILED', 'REJECTED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED'];
  var MAX_QTY = 20;
  var cart = { items: new Map(), area: '', method: 'COLLECTION', address: '', notes: '', restored: false };

  var isCustomer = function () { return state.me && state.me.role === 'CUSTOMER'; };
  var isActiveOrder = function (o) { return FINISHED.indexOf(o.status) < 0; };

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

  function progressBar(o) {
    var steps = ['Paid', 'Accepted', 'Preparing', o.fulfilmentMethod === 'DELIVERY' ? 'On the way' : 'Ready', 'Completed'];
    var rank = { PLACED: 0, PAYMENT_FAILED: 0, PAYMENT_CONFIRMED: 1, ACCEPTED: 2, PREPARING: 3, QUALITY_CHECKED: 3, READY_FOR_COLLECTION: 4, OUT_FOR_DELIVERY: 4, COMPLETED: 5 }[o.status];
    if (rank === undefined) return null;
    return el('div', { className: 'ws-track', attrs: { 'aria-label': 'Progress: ' + rank + ' of 5 steps done' } }, [
      el('div', { className: 'ws-progress' }, steps.map(function (_s, i) { return el('span', { className: i < rank ? 'is-done' : '' }); })),
      el('div', { className: 'ws-progress-labels' }, steps.map(function (s, i) { return el('span', { className: i < rank ? 'is-done' : '', text: s }); })),
    ]);
  }

  function customerQuick(o) {
    if (o.canPay) return [btn('Pay ' + money(o.totalCents), function () { openOrder(o.id); }, 'is-primary')];
    if (o.canGiveFeedback) return [btn('Rate order', function () { openOrder(o.id); })];
    return [btn(isActiveOrder(o) ? 'Track order' : 'View details', function () { openOrder(o.id); })];
  }

  // ---- Home
  function viewHome(main) {
    var body = el('div', { className: 'ws-stack' }, [el('p', { className: 'ws-empty', text: 'Loading your orders…' })]);
    main.replaceChildren(
      header('WELCOME', 'Hi, ' + firstName() + '!', 'Track your orders or find something new to eat.', btn('Order food', function () { show('order'); }, 'is-primary ws-cta')),
      body
    );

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
    main.replaceChildren(
      header('ORDER', 'What are you craving?', 'Choose your area to see what nearby kitchens are cooking.',
        el('div', { className: 'ws-tools' }, [field('Service area', areaSel), field('Search', search)])),
      el('div', { className: 'ws-grid-menu' }, [menuWrap, cartWrap]),
      cartBar
    );
    var menuData = null;
    var cartError = '';

    function itemsById() {
      var m = new Map();
      (menuData ? menuData.categories : []).forEach(function (c) { c.items.forEach(function (i) { m.set(i.id, i); }); });
      return m;
    }

    function renderMenu() {
      if (!menuData) {
        menuWrap.replaceChildren(el('p', { className: 'ws-empty', text: areaSel.options.length > 1 ? 'Choose a service area to see the menu.' : 'No kitchens are taking orders yet. Please check back soon.' }));
        return;
      }
      var term = search.value.trim().toLowerCase();
      var open = menuData.kitchens.filter(function (k) { return k.acceptingOrders; });
      var kids = [el('p', { className: 'ws-kitchens', text: open.length
        ? open.length + ' kitchen' + (open.length > 1 ? 's' : '') + ' cooking in ' + menuData.serviceArea + ': ' + open.map(function (k) { return k.name; }).join(', ')
        : 'No kitchens in ' + menuData.serviceArea + ' are taking orders right now.' })];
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
          return el('article', { className: 'ws-item' + (i.available ? '' : ' is-unavailable') + (line ? ' is-in-cart' : '') }, [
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
        serviceArea: cart.area, fulfilmentMethod: cart.method,
        deliveryAddress: cart.method === 'DELIVERY' ? cart.address.trim() : '', notes: cart.notes.trim(),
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
      api('/api/catalog/menu?area=' + encodeURIComponent(area)).then(function (d) {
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
      cart.items.clear();
      saveCart();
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
        }
      }
      if (!cart.area && profile.serviceArea && areas.indexOf(profile.serviceArea) >= 0) cart.area = profile.serviceArea;
      if (!cart.address && profile.defaultAddress) cart.address = profile.defaultAddress;
      if (!cart.area && areas.length === 1) cart.area = areas[0];
      areaSel.replaceChildren(el('option', { text: areas.length ? 'Choose your area…' : 'No kitchens are live yet', attrs: { value: '' } }));
      areas.forEach(function (a) { var o = el('option', { text: a, attrs: { value: a } }); if (a === cart.area) o.selected = true; areaSel.appendChild(o); });
      loadMenu();
    }).catch(fail);
    renderMenu();
    renderCart();
  }

  // ---- My orders
  function viewMyOrders(main) {
    var filter = state.orderFilter || 'active';
    var list = el('div', { className: 'ws-order-list' }, [el('p', { className: 'ws-empty', text: 'Loading your orders…' })]);
    var tabs = el('div', { className: 'ws-tabs', attrs: { role: 'tablist', 'aria-label': 'Which orders' } });
    main.replaceChildren(header('TRACKING', 'My orders', 'Follow each order from the kitchen to your door.', tabs), list);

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
        var orders = groups[filter];
        list.replaceChildren.apply(list, orders.length ? orders.map(function (o) { return orderCard(o, customerQuick(o)); }) : [
          el('div', { className: 'ws-empty' }, [
            el('p', { text: !d.orders.length ? "You haven't ordered yet." : filter === 'active' ? 'No orders in progress.' : 'No past orders yet.' }),
            btn('Order food', function () { show('order'); }, 'is-primary'),
          ]),
        ]);
      }
      render();
    }).catch(fail);
  }

  // ---- My details
  function viewProfile(main) {
    var addr = textarea({ maxlength: '300', placeholder: 'Street address, complex/unit, landmark', rows: '3' });
    var areaSel = select([['', 'No preference']], '', { 'aria-label': 'Preferred area' });
    main.replaceChildren(header('ACCOUNT', 'My details', 'Saved details fill in your next order for you.'));
    Promise.all([api('/api/me/profile'), api('/api/catalog/areas')]).then(function (r) {
      var p = r[0];
      addr.value = p.defaultAddress || '';
      r[1].areas.concat(p.serviceArea && r[1].areas.indexOf(p.serviceArea) < 0 ? [p.serviceArea] : []).forEach(function (a) {
        var o = el('option', { text: a, attrs: { value: a } }); if (a === p.serviceArea) o.selected = true; areaSel.appendChild(o);
      });
      var save = btn('Save details', function () {
        save.disabled = true;
        save.textContent = 'Saving…';
        api('/api/me/profile', { method: 'PUT', body: { defaultAddress: addr.value.trim(), serviceArea: areaSel.value } }).then(function (saved) {
          cart.address = saved.defaultAddress || cart.address;
          if (saved.serviceArea && !cart.items.size) cart.area = saved.serviceArea;
          toast('Your details have been saved.');
        }).catch(fail).finally(function () { save.disabled = false; save.textContent = 'Save details'; });
      }, 'is-primary');
      main.appendChild(el('div', { className: 'ws-profile' }, [
        el('div', { className: 'ui-card' }, [
          el('h2', { text: 'Account' }),
          el('dl', { className: 'ui-dl' }, [el('dt', { text: 'Name' }), el('dd', { text: p.fullName }), el('dt', { text: 'Email' }), el('dd', { text: p.email }), el('dt', { text: 'Phone' }), el('dd', { text: p.phoneNumber || '—' })]),
          el('p', { className: 'ui-muted', text: 'To change your name, email or phone, please contact support.' }),
        ]),
        el('div', { className: 'ui-card' }, [
          el('h2', { text: 'Delivery preferences' }),
          field('Preferred service area', areaSel), field('Default delivery address', addr),
          el('div', { className: 'ui-actions' }, [save]),
        ]),
      ]));
    }).catch(fail);
  }

  // ------------------------------------------------------------------ kitchen
  function viewKitchenBoard(main) {
    var board = el('div', { className: 'ws-board' });
    var canAccept = state.me.role === 'KITCHEN_MANAGER';
    main.replaceChildren(header('KITCHEN', 'Order board', canAccept ? 'Accept new orders, prepare, quality-check and hand over.' : 'Prepare accepted orders, quality-check and hand over.'), board);
    return api('/api/orders?status=ACTIVE').then(function (d) {
      var by = function (statuses) { return d.orders.filter(function (o) { return statuses.indexOf(o.status) >= 0; }).sort(function (a, b) { return a.createdAt.localeCompare(b.createdAt); }); };
      var fresh = by(['PAYMENT_CONFIRMED']);
      notifyNew(fresh);
      board.replaceChildren(
        column('New', fresh, function (o) { return canAccept ? [quickStatus(o, 'ACCEPTED'), btn('Reject…', function () { openOrder(o.id); }, 'is-danger')] : null; }, 'No new orders.'),
        column('Preparing', by(['ACCEPTED', 'PREPARING']), function (o) {
          return o.status === 'ACCEPTED' ? [quickStatus(o, 'PREPARING')] : [btn('Quality check…', function () { openOrder(o.id); }, 'is-primary')];
        }, 'Nothing cooking.'),
        column('Ready / handover', by(['QUALITY_CHECKED', 'READY_FOR_COLLECTION', 'OUT_FOR_DELIVERY']), function (o) {
          if (o.status === 'QUALITY_CHECKED' && o.fulfilmentMethod === 'COLLECTION') return [quickStatus(o, 'READY_FOR_COLLECTION')];
          if (o.status === 'READY_FOR_COLLECTION') return [btn('Hand over…', function () { openOrder(o.id); }, 'is-primary')];
          return null;
        }, 'Nothing waiting.')
      );
    }).catch(fail);
  }

  function notifyNew(fresh) {
    var ids = fresh.map(function (o) { return o.id; });
    if (state.seenNew) {
      var added = ids.filter(function (id) { return state.seenNew.indexOf(id) < 0; });
      if (added.length) toast(added.length === 1 ? 'New order received.' : added.length + ' new orders received.');
    }
    state.seenNew = ids;
  }

  function viewKitchens(main) {
    var wrap = el('div', { className: 'ui-main', attrs: { style: 'padding:0' } });
    var title = isOps() || state.me.role === 'VIEWER_AUDITOR' ? 'Kitchens' : 'My kitchen';
    main.replaceChildren(header('KITCHENS', title, 'Operating hours, capacity, menu readiness and staff.'), wrap);
    Promise.all([api('/api/kitchens/mine'), api('/api/menu')]).then(function (r) {
      var kitchens = r[0].kitchens;
      var menu = r[1];
      if (!kitchens.length) { wrap.replaceChildren(el('p', { className: 'ws-empty', text: 'No kitchen is linked to your account yet. Your kitchen appears here once it is approved and you are assigned.' })); return; }
      wrap.replaceChildren.apply(wrap, kitchens.map(function (k) { return kitchenCard(k, menu); }));
    }).catch(fail);
  }

  function kitchenCard(k, menu) {
    var hours = input({ value: k.operatingHours || '', placeholder: 'e.g. 09:00-21:00 (blank = always open)', maxlength: '20' });
    var cap = input({ type: 'number', min: '1', max: '500', value: String(k.capacity) });
    hours.disabled = cap.disabled = !k.canManage;
    var staffEmail = input({ type: 'email', placeholder: 'staff member email' });
    var availability = el('div', {}, menu.items.filter(function (i) { return i.isPublished; }).map(function (i) {
      var cb = input({ type: 'checkbox' });
      cb.checked = k.unavailableItemIds.indexOf(i.id) < 0;
      cb.disabled = !k.canManage;
      cb.addEventListener('change', function () {
        api('/api/kitchens/' + k.id + '/menu/' + i.id, { method: 'PUT', body: { available: cb.checked } })
          .then(function () { toast(i.name + (cb.checked ? ' is available.' : ' marked unavailable.')); }).catch(function (e) { cb.checked = !cb.checked; fail(e); });
      });
      return el('label', { className: 'ws-toggle-row' }, [el('span', { text: i.name }), cb]);
    }));
    return el('section', { className: 'ui-card' }, [
      el('div', { className: 'ui-actions' }, [el('h2', { text: k.name }), pill(k.status), el('span', { className: 'ui-muted', text: k.serviceArea + ' · ' + k.activeOrders + '/' + k.capacity + ' active orders' })]),
      el('div', { className: 'ui-grid-2' }, [
        el('div', { className: 'ws-panel' }, [
          el('strong', { text: 'Operations' }), field('Operating hours (SAST)', hours), field('Capacity (active orders)', cap),
          k.canManage ? btn('Save', function () {
            api('/api/kitchens/' + k.id, { method: 'PATCH', body: { operatingHours: hours.value, capacity: Number(cap.value) } }).then(function () { toast('Kitchen updated.'); }).catch(fail);
          }, 'is-primary') : null,
        ].filter(Boolean)),
        el('div', { className: 'ws-panel' }, [
          el('strong', { text: 'Staff' }),
          k.staff.length ? el('div', {}, k.staff.map(function (s) {
            return el('div', { className: 'ws-toggle-row' }, [el('span', { text: s.fullName + ' · ' + s.email }), k.canManage ? btn('Remove', function () {
              api('/api/kitchens/' + k.id + '/staff/' + s.id, { method: 'DELETE' }).then(function () { toast('Staff member removed.'); refreshView(); }).catch(fail);
            }, 'is-danger') : null]);
          })) : el('p', { className: 'ui-muted', text: 'No staff assigned.' }),
          k.canManage ? field('Add Kitchen Staff by email', staffEmail) : null,
          k.canManage ? btn('Add staff', function () {
            api('/api/kitchens/' + k.id + '/staff', { method: 'POST', body: { email: staffEmail.value } }).then(function () { toast('Staff member added.'); refreshView(); }).catch(fail);
          }) : null,
        ].filter(Boolean)),
      ]),
      el('div', { className: 'ws-panel' }, [el('strong', { text: 'Menu readiness' }), el('p', { className: 'ui-muted', text: 'Untick items this kitchen cannot make right now. Orders needing them go to another kitchen.' }), availability]),
    ]);
  }

  // ------------------------------------------------------------------ fulfilment
  function viewDeliveries(main) {
    var board = el('div', { className: 'ws-board' });
    main.replaceChildren(header('FULFILMENT', 'Deliveries & handovers', 'Claim deliveries, record pickup and handover.'), board);
    return api('/api/orders?status=ACTIVE').then(function (d) {
      var available = d.orders.filter(function (o) { return o.canClaim; });
      var mine = d.orders.filter(function (o) { return o.fulfilment && o.fulfilment.assignedToMe; });
      var collections = d.orders.filter(function (o) { return o.status === 'READY_FOR_COLLECTION'; });
      board.replaceChildren(
        column('Available deliveries', available, function (o) {
          return [btn('Claim', function () { api('/api/orders/' + o.id + '/assignment', { method: 'POST', body: {} }).then(function (r) { afterAction(r, 'Delivery claimed.'); }).catch(fail); }, 'is-primary')];
        }, 'No deliveries waiting.'),
        column('My deliveries', mine, function (o) {
          if (o.status === 'QUALITY_CHECKED') return [quickStatus(o, 'OUT_FOR_DELIVERY')];
          if (o.status === 'OUT_FOR_DELIVERY') return [btn('Hand over…', function () { openOrder(o.id); }, 'is-primary')];
          return [el('span', { className: 'ui-muted', text: 'Waiting for the kitchen' })];
        }, 'Claim a delivery to start.'),
        column('Collections ready', collections, function (o) { return [btn('Hand over…', function () { openOrder(o.id); }, 'is-primary')]; }, 'No collections waiting.')
      );
    }).catch(fail);
  }

  // ------------------------------------------------------------------ operations
  function viewDashboard(main) {
    var stats = el('div', { className: 'ui-stats' });
    var attention = el('div');
    main.replaceChildren(header('OPERATIONS', 'Operations dashboard', 'Live view of every kitchen and order.'), stats, el('div', { className: 'ui-card' }, [el('h2', { text: 'Needs attention' }), attention]));
    return Promise.all([api('/api/dashboard'), api('/api/orders?status=ACTIVE&sort=oldest')]).then(function (r) {
      var b = r[0].buckets;
      stats.replaceChildren.apply(stats, [
        ['Awaiting payment', b.awaitingPayment], ['Awaiting acceptance', b.awaitingAcceptance, b.awaitingAcceptance > 0], ['In preparation', b.inPreparation],
        ['Ready / out', b.ready], ['Completed', b.completed], ['Exceptions', b.exceptions, b.exceptions > 0],
      ].map(function (s) {
        return el('div', { className: 'ui-stat' + (s[2] ? ' is-attention' : '') }, [el('p', { className: 'ui-stat-label', text: s[0] }), el('p', { className: 'ui-stat-value', text: s[1] })]);
      }));
      var needs = r[1].orders.filter(function (o) { return ['PAYMENT_CONFIRMED', 'REJECTED', 'REFUND_PENDING', 'PAYMENT_FAILED'].indexOf(o.status) >= 0; });
      attention.replaceChildren(ordersTable(needs, 'Nothing needs attention right now.'));
    }).catch(fail);
  }

  function ordersTable(orders, empty) {
    return table(['Order', 'Status', 'Kitchen', 'Customer', 'Method', 'Total', 'Placed'], orders.map(function (o) {
      return el('tr', { className: 'is-clickable', attrs: { tabindex: '0' }, on: { click: function () { openOrder(o.id); }, keydown: function (e) { if (e.key === 'Enter') openOrder(o.id); } } }, [
        td(el('strong', { text: o.orderNumber })), td(pill(o.status)), td(o.kitchen.name), td(o.customerName), td(humanize(o.fulfilmentMethod)), td(money(o.totalCents)), td(when(o.createdAt), 'muted'),
      ]);
    }), empty);
  }

  function viewOrders(main) {
    var statuses = [['', 'All statuses'], ['ACTIVE', 'Active (not closed)'], ['EXCEPTIONS', 'Exceptions']].concat(Object.keys(STATUS).slice(0, 13).map(function (s) { return [s, STATUS[s]]; }));
    var st = select(statuses, state.filterStatus || '', { 'aria-label': 'Status' });
    var search = input({ type: 'search', placeholder: 'Search order number or customer', value: state.filterSearch || '' });
    var sort = select([['newest', 'Newest first'], ['oldest', 'Oldest first'], ['total', 'Highest total']], state.filterSort || 'newest', { 'aria-label': 'Sort' });
    var kitchenSel = select([['', 'All kitchens']], '', { 'aria-label': 'Kitchen' });
    var out = el('div');
    main.replaceChildren(header('ORDERS', 'All orders', 'Search, filter and open any order.'), el('div', { className: 'ui-filters' }, [search, st, kitchenSel, sort]), out);
    api('/api/kitchens/mine').then(function (d) { d.kitchens.forEach(function (k) { kitchenSel.appendChild(el('option', { text: k.name, attrs: { value: k.id } })); }); }).catch(function () {});
    function load() {
      state.filterStatus = st.value; state.filterSearch = search.value; state.filterSort = sort.value;
      var q = new URLSearchParams({ status: st.value, search: search.value, sort: sort.value, kitchenId: kitchenSel.value });
      return api('/api/orders?' + q.toString()).then(function (d) { out.replaceChildren(ordersTable(d.orders, 'No orders match.')); }).catch(fail);
    }
    var t;
    search.addEventListener('input', function () { clearTimeout(t); t = setTimeout(load, 250); });
    [st, sort, kitchenSel].forEach(function (s) { s.addEventListener('change', load); });
    return load();
  }

  function viewMenu(main) {
    var wrap = el('div', { className: 'ui-main', attrs: { style: 'padding:0' } });
    var canEdit = isOps();
    main.replaceChildren(header('MENU', 'Brand menu', 'One menu for every kitchen. New items start unpublished.', canEdit ? btn('Add menu item', function () { editItem(null); }, 'is-primary') : null), wrap);
    api('/api/menu').then(function (m) {
      state.menu = m;
      var catName = {};
      m.categories.forEach(function (c) { catName[c.id] = c.name; });
      var newCat = input({ placeholder: 'New category name', maxlength: '60' });
      wrap.replaceChildren(
        el('div', { className: 'ui-card' }, [el('h2', { text: 'Categories' }), el('div', { className: 'ui-actions' }, m.categories.map(function (c) {
          return el('span', { className: 'ui-pill', text: c.name + (c.isActive ? '' : ' (hidden)'), attrs: { 'data-s': c.isActive ? 'ACTIVE' : 'CLOSED' } });
        })), canEdit ? el('div', { className: 'ui-filters' }, [newCat, btn('Add category', function () {
          api('/api/menu/categories', { method: 'POST', body: { name: newCat.value, sortOrder: m.categories.length + 1 } }).then(function () { toast('Category added.'); refreshView(); }).catch(fail);
        })]) : null].filter(Boolean)),
        table(['Item', 'Category', 'Price', 'Allergens', 'Published', 'Available', ''], m.items.map(function (i) {
          function toggle(key, label) {
            var cb = input({ type: 'checkbox', 'aria-label': label + ' ' + i.name });
            cb.checked = i[key];
            cb.disabled = !canEdit;
            cb.addEventListener('change', function () {
              var body = {}; body[key] = cb.checked;
              api('/api/menu/items/' + i.id, { method: 'PATCH', body: body }).then(function () { toast(i.name + ' updated.'); }).catch(function (e) { cb.checked = !cb.checked; fail(e); });
            });
            return cb;
          }
          return el('tr', {}, [td(el('strong', { text: i.name })), td(catName[i.categoryId]), td(money(i.priceCents)), td(i.allergens, 'muted'),
            td(toggle('isPublished', 'Published')), td(toggle('isAvailable', 'Available')), td(canEdit ? btn('Edit', function () { editItem(i); }) : '')]);
        }), 'No menu items yet.')
      );
    }).catch(fail);
  }

  function editItem(i) {
    var m = state.menu;
    var name = input({ value: i ? i.name : '', maxlength: '80' });
    var desc = textarea({ maxlength: '300' }); desc.value = i ? i.description || '' : '';
    var price = input({ type: 'number', min: '0.01', step: '0.01', value: i ? (i.priceCents / 100).toFixed(2) : '' });
    var cat = select(m.categories.map(function (c) { return [c.id, c.name]; }), i ? i.categoryId : (m.categories[0] || {}).id);
    var allergens = input({ value: i ? i.allergens || '' : '', maxlength: '200', placeholder: 'e.g. gluten, dairy' });
    var recipe = input({ value: i ? i.recipeRef || '' : '', maxlength: '60', placeholder: 'Recipe reference' });
    $('[data-drawer-body]').replaceChildren(
      el('h2', { text: i ? 'Edit ' + i.name : 'New menu item', attrs: { id: 'drawer-title' } }),
      field('Name', name), field('Category', cat), field('Price (R)', price), field('Description', desc), field('Allergens', allergens), field('Recipe reference', recipe),
      btn(i ? 'Save changes' : 'Create item (unpublished)', function () {
        var body = { name: name.value, categoryId: cat.value, priceCents: Math.round(Number(price.value) * 100), description: desc.value, allergens: allergens.value, recipeRef: recipe.value };
        api(i ? '/api/menu/items/' + i.id : '/api/menu/items', { method: i ? 'PATCH' : 'POST', body: body })
          .then(function () { toast(i ? 'Item saved.' : 'Item created. Publish it when ready.'); closeDrawer(); })
          .catch(function (e) { toast(e.message + (e.details && e.details.length ? ' ' + e.details.join(' ') : ''), true); });
      }, 'is-primary')
    );
    state.drawerOrderId = null;
    $('[data-drawer]').hidden = false;
  }

  function viewReports(main) {
    var from = input({ type: 'date', 'aria-label': 'From date' });
    var to = input({ type: 'date', 'aria-label': 'To date' });
    var out = el('div', { className: 'ui-main', attrs: { style: 'padding:0' } });
    main.replaceChildren(header('REPORTS', 'Sales & performance', 'Paid orders count as sales; refunded and unpaid orders do not.'), el('div', { className: 'ui-filters' }, [field('From', from), field('To', to)]), out);
    function load() {
      api('/api/reports?' + new URLSearchParams({ from: from.value, to: to.value }).toString()).then(function (r) {
        var csv = btn('Download CSV', function () {
          var rows = [['Date', 'Kitchen', 'Orders', 'Revenue (ZAR)']].concat(r.sales.rows.map(function (x) { return [x.date, x.kitchenName, x.orders, (x.revenueCents / 100).toFixed(2)]; }));
          var blob = new Blob([rows.map(function (row) { return row.map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','); }).join('\n')], { type: 'text/csv' });
          var a = el('a', { attrs: { href: URL.createObjectURL(blob), download: 'jjk-sales.csv' } });
          document.body.appendChild(a); a.click(); a.remove();
        });
        out.replaceChildren(
          el('div', { className: 'ui-stats' }, [
            el('div', { className: 'ui-stat' }, [el('p', { className: 'ui-stat-label', text: 'Sales' }), el('p', { className: 'ui-stat-value', text: money(r.sales.totals.revenueCents) })]),
            el('div', { className: 'ui-stat' }, [el('p', { className: 'ui-stat-label', text: 'Paid orders' }), el('p', { className: 'ui-stat-value', text: r.sales.totals.orders })]),
            el('div', { className: 'ui-stat' }, [el('p', { className: 'ui-stat-label', text: 'Avg order' }), el('p', { className: 'ui-stat-value', text: r.sales.totals.orders ? money(Math.round(r.sales.totals.revenueCents / r.sales.totals.orders)) : '—' })]),
          ]),
          el('div', { className: 'ui-card' }, [el('div', { className: 'ui-header-row' }, [el('h2', { text: 'Sales by date and kitchen' }), csv]),
            table(['Date', 'Kitchen', 'Orders', 'Revenue'], r.sales.rows.map(function (x) { return el('tr', {}, [td(x.date), td(x.kitchenName), td(x.orders), td(money(x.revenueCents))]); }), 'No sales in this period.')]),
          el('div', { className: 'ui-card' }, [el('h2', { text: 'Kitchen performance' }),
            table(['Kitchen', 'Orders', 'Completed', 'Rejected', 'Exceptions', 'Avg minutes to complete'], r.performance.kitchens.map(function (k) {
              return el('tr', {}, [td(k.kitchenName), td(k.total), td(k.completed), td(k.rejected), td(k.exceptions), td(k.avgMinutesToComplete)]);
            }), 'No orders in this period.')]),
          el('div', { className: 'ui-card' }, [el('h2', { text: 'Orders by status' }), el('ul', { className: 'ui-breakdown' }, Object.keys(r.performance.byStatus).map(function (s) {
            return el('li', {}, [el('span', { text: STATUS[s] || s }), el('b', { text: r.performance.byStatus[s] })]);
          }))])
        );
      }).catch(fail);
    }
    [from, to].forEach(function (i) { i.addEventListener('change', load); });
    load();
  }

  function viewFeedback(main) {
    main.replaceChildren(header('CUSTOMERS', 'Feedback & complaints'));
    api('/api/feedback').then(function (d) {
      main.appendChild(table(['Order', 'Rating', 'Type', 'Comment', 'When'], d.feedback.map(function (f) {
        return el('tr', { className: 'is-clickable', on: { click: function () { openOrder(f.orderId); } } }, [
          td(el('strong', { text: f.orderNumber })), td('★'.repeat(f.rating) + '☆'.repeat(5 - f.rating)),
          td(el('span', { className: 'ui-pill' + (f.isComplaint ? ' pill-alert' : ''), text: f.isComplaint ? 'Complaint' : 'Feedback' })), td(f.comment), td(when(f.createdAt), 'muted'),
        ]);
      }), 'No feedback yet.'));
    }).catch(fail);
  }

  // ------------------------------------------------------------------ management (operations)
  var DOC_LABELS = {
    owner_id: 'Owner ID', cipc_certificate: 'CIPC certificate', business_address: 'Proof of business address',
    bank_proof: 'Bank confirmation', coa_certificate: 'Certificate of acceptability', menu: 'Menu', kitchen_banner: 'Kitchen banner',
  };
  var PARTNER_ACTION = { UNDER_REVIEW: 'Start review', APPROVED: 'Approve', ACTIVE: 'Activate', SUSPENDED: 'Suspend', CLOSED: 'Close' };

  function managementMeta() {
    if (state.mgmtMeta) return Promise.resolve(state.mgmtMeta);
    return api('/api/management/roles').then(function (m) { state.mgmtMeta = m; return m; });
  }

  function viewPartners(main) {
    var search = input({ type: 'search', placeholder: 'Search business, email or area' });
    var st = select([['', 'All statuses']], '', { 'aria-label': 'Status' });
    var out = el('div');
    main.replaceChildren(header('KITCHEN LIFECYCLE', 'Partner applications', 'Applied → Under review → Approved → Active → Suspended / Closed. Only active kitchens receive live orders.'),
      el('div', { className: 'ui-filters' }, [search, st]), out);
    function load() {
      var q = new URLSearchParams({ search: search.value, status: st.value });
      return api('/api/management/partners?' + q.toString()).then(function (d) {
        out.replaceChildren(table(['Business', 'Applicant', 'Service area', 'Status', 'Documents', 'Applied'], d.partners.map(function (p) {
          return el('tr', { className: 'is-clickable', attrs: { tabindex: '0' }, on: { click: function () { openPartner(p.id); }, keydown: function (e) { if (e.key === 'Enter') openPartner(p.id); } } }, [
            td(el('strong', { text: p.businessName })), td(p.ownerName || p.contactEmail), td(p.serviceArea), td(pill(p.status)), td(p.documentCount + ' / 7', 'muted'), td(when(p.appliedAt), 'muted'),
          ]);
        }), 'No kitchen partner applications match.'));
      }).catch(fail);
    }
    managementMeta().then(function (m) { m.partnerStatuses.forEach(function (s) { st.appendChild(el('option', { text: STATUS[s] || humanize(s), attrs: { value: s } })); }); }).catch(fail);
    var t;
    search.addEventListener('input', function () { clearTimeout(t); t = setTimeout(load, 250); });
    st.addEventListener('change', load);
    return load();
  }

  function openPartner(id) {
    state.drawerOrderId = null;
    $('[data-drawer-body]').replaceChildren(el('p', { className: 'ui-muted', text: 'Loading…' }));
    $('[data-drawer]').hidden = false;
    api('/api/management/partners/' + encodeURIComponent(id)).then(function (d) { renderPartner(d.partner); })
      .catch(function (e) { $('[data-drawer-body]').replaceChildren(el('p', { className: 'ui-form-error', text: e.message })); });
  }

  function renderPartner(p) {
    var dl = el('dl', { className: 'ui-dl' });
    [['Applicant', p.ownerName], ['Email', p.contactEmail], ['Phone', p.contactPhone], ['Service area', p.serviceArea],
      ['Applied', when(p.appliedAt)], ['Last updated', when(p.updatedAt)], ['Review notes', p.reviewNotes]].forEach(function (r) {
      dl.appendChild(el('dt', { text: r[0] }));
      dl.appendChild(el('dd', { text: r[1] || '—' }));
    });
    var docs = el('ul', { className: 'ui-docs' }, (p.documents || []).map(function (doc) {
      return el('li', {}, [el('a', { attrs: { href: '/api/management/partners/' + encodeURIComponent(p.id) + '/documents/' + encodeURIComponent(doc.id), target: '_blank', rel: 'noopener' } },
        [el('span', { text: DOC_LABELS[doc.documentType] || humanize(doc.documentType) }), el('span', { className: 'ui-muted', text: doc.originalFileName })])]);
    }));
    if (!p.documents || !p.documents.length) docs.appendChild(el('li', { className: 'ui-muted', text: 'No documents on file.' }));
    var notes = textarea({ placeholder: 'Review notes (required when rejecting an application)', maxlength: '500', 'aria-label': 'Review notes' });
    var actions = el('div', { className: 'ui-actions' }, (p.allowedTransitions || []).map(function (next) {
      var danger = next === 'CLOSED' || next === 'SUSPENDED';
      var label = next === 'CLOSED' && p.status === 'APPLIED' ? 'Reject' : PARTNER_ACTION[next] || humanize(next);
      return btn(label, function () {
        if (danger && !window.confirm(label + ' ' + p.businessName + '?')) return;
        api('/api/management/partners/' + encodeURIComponent(p.id) + '/status', { method: 'PATCH', body: { status: next, notes: notes.value } })
          .then(function (d) { toast(p.businessName + ': ' + d.message); openPartner(p.id); })
          .catch(fail);
      }, danger ? 'is-danger' : 'is-primary');
    }));
    $('[data-drawer-body]').replaceChildren.apply($('[data-drawer-body]'), [
      el('h2', { text: p.businessName, attrs: { id: 'drawer-title' } }),
      el('div', { className: 'ui-actions' }, [pill(p.status)]),
      dl,
      el('h3', { text: 'Compliance documents' }),
      el('p', { className: 'ui-note', text: 'An uploaded document is not proof of validity. Check each document before approving.' }),
      docs,
    ].concat(p.allowedTransitions && p.allowedTransitions.length
      ? [el('h3', { text: 'Decision' }), notes, actions]
      : [el('p', { className: 'ui-muted', text: 'This partner is closed. No further changes are possible.' })]));
  }

  function viewUsers(main) {
    var search = input({ type: 'search', placeholder: 'Search name or email' });
    var roleSel = select([['', 'All roles']], '', { 'aria-label': 'Role' });
    var statusSel = select([['', 'Any status'], ['active', 'Active'], ['inactive', 'Inactive']], '', { 'aria-label': 'Status' });
    var out = el('div');
    main.replaceChildren(header('ACCESS CONTROL', 'Users & roles', 'Give staff their roles. Changing a role or deactivating someone signs them out everywhere.',
      btn('Add staff user', openCreateUser, 'is-primary')), el('div', { className: 'ui-filters' }, [search, roleSel, statusSel]), out);
    var meta;
    function load() {
      var q = new URLSearchParams({ search: search.value, role: roleSel.value, status: statusSel.value });
      return api('/api/management/users?' + q.toString()).then(function (d) {
        out.replaceChildren(table(['User', 'Phone', 'Role', 'Status', 'Joined', ''], d.users.map(function (u) {
          var locked = u.id === state.me.id;
          var roleCell;
          if (locked) roleCell = el('span', { text: humanize(u.role) + (u.id === state.me.id ? ' (you)' : '') });
          else {
            roleCell = select(meta.roles.map(function (r) { return [r, humanize(r)]; }), u.role, { 'aria-label': 'Role for ' + u.email });
            roleCell.addEventListener('change', function () {
              if (!window.confirm('Change ' + u.email + ' to ' + humanize(roleCell.value) + '? They will need to sign in again.')) { roleCell.value = u.role; return; }
              api('/api/management/users/' + encodeURIComponent(u.id) + '/role', { method: 'PATCH', body: { role: roleCell.value } })
                .then(function (r) { toast(r.message); load(); }).catch(function (e) { roleCell.value = u.role; fail(e); });
            });
          }
          var toggle = btn(u.active ? 'Deactivate' : 'Activate', function () {
            if (u.active && !window.confirm('Deactivate ' + u.email + '? They will be signed out immediately.')) return;
            api('/api/management/users/' + encodeURIComponent(u.id) + '/status', { method: 'PATCH', body: { active: !u.active } })
              .then(function (r) { toast(r.message); load(); }).catch(fail);
          }, u.active ? 'is-danger' : '');
          toggle.disabled = locked;
          return el('tr', {}, [
            td(el('div', {}, [el('strong', { text: u.fullName }), el('div', { className: 'muted', text: u.email })])),
            td(u.phoneNumber, 'muted'), td(roleCell),
            td(el('span', { className: 'ui-pill', text: u.active ? 'Active' : 'Inactive', attrs: { 'data-s': u.active ? 'active' : 'inactive' } })),
            td(when(u.createdAt), 'muted'), td(toggle),
          ]);
        }), 'No users match.'));
      }).catch(fail);
    }
    managementMeta().then(function (m) {
      meta = m;
      m.roles.forEach(function (r) { roleSel.appendChild(el('option', { text: humanize(r), attrs: { value: r } })); });
      var t;
      search.addEventListener('input', function () { clearTimeout(t); t = setTimeout(load, 250); });
      [roleSel, statusSel].forEach(function (x) { x.addEventListener('change', load); });
      load();
    }).catch(fail);

    function openCreateUser() {
      var name = input({ maxlength: '80' });
      var email = input({ type: 'email', maxlength: '254' });
      var phone = input({ maxlength: '25' });
      var role = select(meta.roles.filter(function (r) { return r !== 'CUSTOMER'; }).map(function (r) { return [r, humanize(r)]; }), 'KITCHEN_STAFF');
      var pw = input({ type: 'password', minlength: '8', maxlength: '128', autocomplete: 'new-password' });
      state.drawerOrderId = null;
      $('[data-drawer-body]').replaceChildren(
        el('h2', { text: 'Add staff user', attrs: { id: 'drawer-title' } }),
        field('Full name', name), field('Email', email), field('Phone', phone), field('Role', role), field('Temporary password', pw),
        btn('Create user', function () {
          api('/api/management/users', { method: 'POST', body: { fullName: name.value, email: email.value, phoneNumber: phone.value, role: role.value, password: pw.value } })
            .then(function (d) { toast('Created ' + d.user.email + ' as ' + humanize(d.user.role) + '.'); closeDrawer(); })
            .catch(function (e) { toast(e.message + (e.details && e.details.length ? ' ' + e.details.join(' ') : ''), true); });
        }, 'is-primary')
      );
      $('[data-drawer]').hidden = false;
    }
  }

  function viewAudit(main) {
    var action = input({ type: 'search', placeholder: 'Filter by action, e.g. LOGIN_FAILED' });
    var out = el('div');
    main.replaceChildren(header('TRACEABILITY', 'Audit log', 'Who did what, and when.'), el('div', { className: 'ui-filters' }, [action]), out);
    function load() {
      return api('/api/management/audit-logs?limit=200' + (action.value.trim() ? '&action=' + encodeURIComponent(action.value.trim()) : '')).then(function (d) {
        out.replaceChildren(table(['When', 'Action', 'Details', 'Actor', 'Target'], d.logs.map(function (l) {
          return el('tr', {}, [td(when(l.createdAt), 'muted'), td(el('span', { className: 'mono', text: l.action })), td(l.details), td(l.actorId, 'mono muted'), td(l.targetId, 'mono muted')]);
        }), 'No audit events match.'));
      }).catch(fail);
    }
    var t;
    action.addEventListener('input', function () { clearTimeout(t); t = setTimeout(load, 300); });
    return load();
  }

  // ------------------------------------------------------------------ shell
  var VIEWS = {
    home: { label: 'Home', render: viewHome, poll: true },
    order: { label: 'Order food', render: viewOrderFood },
    myorders: { label: 'My orders', render: viewMyOrders, poll: true },
    profile: { label: 'My details', render: viewProfile },
    board: { label: 'Order board', render: viewKitchenBoard, poll: true },
    kitchen: { label: 'Kitchen', render: viewKitchens },
    deliveries: { label: 'Deliveries', render: viewDeliveries, poll: true },
    dashboard: { label: 'Dashboard', render: viewDashboard, poll: true },
    orders: { label: 'Orders', render: viewOrders },
    menu: { label: 'Menu', render: viewMenu },
    reports: { label: 'Reports', render: viewReports },
    feedback: { label: 'Feedback', render: viewFeedback },
    partners: { label: 'Partner applications', render: viewPartners },
    users: { label: 'Users & roles', render: viewUsers },
    audit: { label: 'Audit log', render: viewAudit },
  };
  var ROLE_VIEWS = {
    CUSTOMER: ['home', 'order', 'myorders', 'profile'],
    KITCHEN_MANAGER: ['board', 'kitchen', 'reports'],
    KITCHEN_STAFF: ['board', 'kitchen'],
    FULFILMENT_OPERATOR: ['deliveries'],
    CENTRAL_OPERATIONS_MANAGER: ['dashboard', 'orders', 'partners', 'kitchen', 'menu', 'users', 'reports', 'feedback', 'audit'],
    VIEWER_AUDITOR: ['dashboard', 'orders', 'menu', 'reports', 'feedback', 'audit'],
  };

  function show(view) {
    var allowed = ROLE_VIEWS[state.me.role] || [];
    if (allowed.indexOf(view) < 0) view = allowed[0];
    state.view = view;
    state.seenNew = null;
    $all('[data-nav] button').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-view') === view); });
    if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
    VIEWS[view].render($('[data-main]'));
  }
  function refreshView() {
    if (!state.view) return;
    if (state.view === 'order') return; // keep the cart and menu as they are
    VIEWS[state.view].render($('[data-main]'));
  }

  function boot() {
    fetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.user) return gate('Please sign in to continue.');
        state.me = d.user;
        // Customers use Customer.html; staff and kitchen applicants (still CUSTOMER accounts) use /app.
        var onCustomerPage = document.body.getAttribute('data-page') === 'customer';
        var plainCustomer = d.user.role === 'CUSTOMER' && !d.user.partnerApplication;
        if (onCustomerPage !== plainCustomer) {
          var route = plainCustomer ? '/Customer.html' : (d.user.dashboardRoute && !/customer/i.test(d.user.dashboardRoute) ? d.user.dashboardRoute : '/app');
          gate('Opening your page…');
          $('[data-gate-link]').hidden = true;
          location.replace(route + location.hash);
          return;
        }
        if (!ROLE_VIEWS[d.user.role]) return gate('Your account has no workspace yet.');
        $('[data-role-caption]').textContent = ROLE_LABEL[d.user.role];
        $('[data-me-name]').textContent = d.user.fullName;
        $('[data-me-email]').textContent = d.user.email + ' · ' + humanize(d.user.role);
        var nav = $('[data-nav]');
        ROLE_VIEWS[d.user.role].forEach(function (v) {
          var label = v === 'kitchen' && d.user.role === 'CENTRAL_OPERATIONS_MANAGER' ? 'Kitchens' : VIEWS[v].label;
          nav.appendChild(el('button', { text: label, attrs: { type: 'button', 'data-view': v }, on: { click: function () { show(v); } } }));
        });
        $('[data-gate]').hidden = true;
        $('[data-app]').hidden = false;
        show((location.hash || '').slice(1));
        if (isCustomer()) {
          var saved = savedCart();
          setNavCount('order', saved && Array.isArray(saved.items) ? saved.items.reduce(function (s, i) { return s + (Number(i.qty) || 0); }, 0) : 0);
          if (state.view !== 'home' && state.view !== 'myorders') api('/api/orders').then(function (o) { updateOrderBadge(o.orders); }).catch(function () {});
        }
        if (d.user.partnerApplication && d.user.role === 'CUSTOMER') {
          toast('Your kitchen partner application (' + d.user.partnerApplication.businessName + ') is ' + (STATUS[d.user.partnerApplication.status] || d.user.partnerApplication.status).toLowerCase() + '.');
        }
        setInterval(function () {
          if (document.visibilityState !== 'visible') return;
          if (VIEWS[state.view].poll && $('[data-drawer]').hidden) refreshView();
          // A customer watching an open order sees it move. Finished orders are left alone so a review being typed is kept.
          var id = state.drawerOrderId;
          if (isCustomer() && id && !$('[data-drawer]').hidden && FINISHED.indexOf(state.drawerStatus) < 0) {
            api('/api/orders/' + encodeURIComponent(id)).then(function (d) { if (state.drawerOrderId === id) renderOrder(d.order); }).catch(function () {});
          }
        }, 15000);
      })
      .catch(function () { gate('Unable to reach the server. Please try again.'); });

    $all('[data-close-drawer]').forEach(function (b) { b.addEventListener('click', closeDrawer); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('[data-drawer]').hidden) closeDrawer(); });
    $('[data-sign-out]').addEventListener('click', function () {
      fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } }).finally(function () { location.href = '/'; });
    });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
