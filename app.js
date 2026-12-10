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
    APPLIED: 'Applied', UNDER_REVIEW: 'Under review', APPROVED: 'Approved', ACTIVE: 'Active', SUSPENDED: 'Suspended', CLOSED: 'Closed', DECLINED: 'Declined',
  };
  var ROLE_LABEL = {
    CUSTOMER: 'CUSTOMER', KITCHEN_MANAGER: 'KITCHEN', KITCHEN_STAFF: 'STAFF', FULFILMENT_OPERATOR: 'FULFILMENT',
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
  // A handler that returns a promise keeps its button disabled until the request finishes,
  // so a double click cannot send the same action twice.
  function btn(text, onClick, cls) {
    var b = el('button', { className: 'ui-btn ' + (cls || ''), text: text, attrs: { type: 'button' } });
    b.addEventListener('click', function (e) {
      if (b.getAttribute('aria-busy') === 'true') return;
      var r = onClick(e);
      if (r && typeof r.then === 'function') {
        b.disabled = true;
        b.setAttribute('aria-busy', 'true');
        var done = function () { b.disabled = false; b.removeAttribute('aria-busy'); };
        r.then(done, done);
      }
    });
    return b;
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
    // opts.form (FormData) is sent as-is so the browser sets the multipart boundary; opts.body is sent as JSON.
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    var payload = opts.form || (opts.body !== undefined ? JSON.stringify(opts.body) : undefined);
    return fetch(path, { method: opts.method || 'GET', credentials: 'same-origin', headers: headers, body: payload })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (res.status === 401) {
            // A partner whose kitchen was just approved is signed out so they come back with kitchen access.
            gate(isApplicant() ? 'Please sign in again. If your kitchen was just approved, you will now see your kitchen workspace.' : 'Your session has ended. Please sign in again.');
            throw new Error('Signed out.');
          }
          if (!res.ok) {
            var fe = data.fieldErrors ? Object.keys(data.fieldErrors).map(function (k) { return data.fieldErrors[k]; }).filter(Boolean) : [];
            var e = new Error(data.error || 'Request failed.');
            e.details = fe;
            e.fieldErrors = data.fieldErrors || {};
            e.status = res.status;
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
          btn('Pay ' + money(o.totalCents), function () { return api(base + '/payment', { method: 'POST', body: {} }).then(function (d) { afterAction(d, 'Payment confirmed. The kitchen has your order.'); }).catch(fail); }, 'is-primary'),
          btn('Simulate declined card', function () { return api(base + '/payment', { method: 'POST', body: { simulateFailure: true } }).then(function (d) { afterAction(d, 'Payment declined (simulated). You can try again.'); }).catch(fail); }),
        ]),
      ]));
    }

    if (o.canClaim) {
      out.push(btn('Claim this delivery', function () { return api(base + '/assignment', { method: 'POST', body: {} }).then(function (d) { afterAction(d, 'Delivery claimed.'); }).catch(fail); }, 'is-primary'));
    }

    if (isOps() && o.fulfilmentMethod === 'DELIVERY' && ['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED'].indexOf(o.status) >= 0) {
      var opSel = select([['', 'Choose operator…']], '', { 'aria-label': 'Fulfilment operator' });
      api('/api/operators').then(function (d) { d.operators.forEach(function (op) { opSel.appendChild(el('option', { text: op.fullName, attrs: { value: op.id } })); }); }).catch(fail);
      out.push(el('div', { className: 'ws-panel' }, [field('Assign delivery to', opSel), btn('Assign', function () {
        if (!opSel.value) return toast('Choose an operator.', true);
        return api(base + '/assignment', { method: 'POST', body: { operatorUserId: opSel.value } }).then(function (d) { afterAction(d, 'Delivery assigned.'); }).catch(fail);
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
          return api(base + '/status', { method: 'POST', body: { status: to, note: note.value, handoverTo: handover.value } }).then(function (d) { afterAction(d); })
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
        return api(base + '/reassign', { method: 'POST', body: { kitchenId: kSel.value, reason: reason.value } }).then(function (d) { afterAction(d, 'Order reassigned.'); }).catch(fail);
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
        return api(base + '/quality-checks', { method: 'POST', body: { orderAccurate: a.checked, packagingOk: p.checked, foodQualityOk: f.checked, exceptionNotes: notes.value, correctiveAction: fix.value } })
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
      btn('Send feedback', function () {
        if (!rating) return toast('Tap a star to rate your order.', true);
        if (complaint.checked && comment.value.trim().length < 5) { comment.focus(); return toast('Please tell us what went wrong.', true); }
        return api(base + '/feedback', { method: 'POST', body: { rating: rating, comment: comment.value.trim(), isComplaint: complaint.checked } })
          .then(function (d) { afterAction(d, complaint.checked ? 'Complaint received. Our team will look into it.' : 'Thank you for your feedback.'); })
          .catch(fail);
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
    return btn(actionLabel(to), function () {
      return api('/api/orders/' + encodeURIComponent(o.id) + '/status', { method: 'POST', body: { status: to } }).then(function (d) { afterAction(d); }).catch(fail);
    }, 'is-primary');
  }

  function column(title, orders, quickFn, empty) {
    return el('section', { className: 'ws-col' }, [
      el('h2', {}, [el('span', { text: title }), el('span', { text: String(orders.length) })]),
    ].concat(orders.length ? orders.map(function (o) { return orderCard(o, quickFn ? quickFn(o) : null); }) : [el('p', { className: 'ws-empty', text: empty })]));
  }

  // ------------------------------------------------------------------ customer (shared)
  // The customer screens live in customer.js. These helpers are also used by order cards and the drawer.
  var FINISHED = ['COMPLETED', 'CANCELLED', 'REFUNDED', 'REJECTED'];
  var isCustomer = function () { return state.me && state.me.role === 'CUSTOMER'; };
  var isActiveOrder = function (o) { return FINISHED.indexOf(o.status) < 0; };

  function progressBar(o) {
    var steps = ['Paid', 'Accepted', 'Preparing', o.fulfilmentMethod === 'DELIVERY' ? 'On the way' : 'Ready', 'Completed'];
    var rank = { PLACED: 0, PAYMENT_FAILED: 0, PAYMENT_CONFIRMED: 1, ACCEPTED: 2, PREPARING: 3, QUALITY_CHECKED: 3, READY_FOR_COLLECTION: 4, OUT_FOR_DELIVERY: 4, COMPLETED: 5 }[o.status];
    if (rank === undefined) return null;
    return el('div', { className: 'ws-track', attrs: { 'aria-label': 'Progress: ' + rank + ' of 5 steps done' } }, [
      el('div', { className: 'ws-progress' }, steps.map(function (_s, i) { return el('span', { className: i < rank ? 'is-done' : '' }); })),
      el('div', { className: 'ws-progress-labels' }, steps.map(function (s, i) { return el('span', { className: i < rank ? 'is-done' : '', text: s }); })),
    ]);
  }

  // ------------------------------------------------------------------ kitchen
  function viewKitchenBoard(main) {
    var board = el('div', { className: 'ws-board' }, [el('p', { className: 'ws-empty', text: 'Loading orders…' })]);
    var canAccept = state.me.role === 'KITCHEN_MANAGER';
    main.replaceChildren(header('KITCHEN', 'Order board', canAccept ? 'Accept new orders, prepare, quality-check and hand over.' : 'Prepare accepted orders, quality-check and hand over.'), board);
    return reloadWith(main, load);
    // Refreshes swap the columns in place, so the board never goes blank or jumps.
    function load(quiet) { return api('/api/orders?status=ACTIVE').then(function (d) {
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
    }).catch(quiet ? function () {} : fail); }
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
    var wrap = el('div', { className: 'ws-stack' }, [el('p', { className: 'ws-empty', text: 'Loading your kitchen…' })]);
    var title = isOps() || state.me.role === 'VIEWER_AUDITOR' ? 'Kitchens' : 'My kitchen';
    main.replaceChildren(header(VIEWS.dishes ? 'KITCHEN' : 'KITCHENS', title, VIEWS.dishes ? 'Operating hours, capacity and staff.' : 'Operating hours, capacity, menu readiness and staff.'), wrap);
    var many = isOps() || state.me.role === 'VIEWER_AUDITOR';
    var kSearch = input({ type: 'search', placeholder: 'Search kitchen or area', 'aria-label': 'Search kitchens' });
    var kStatus = select([['', 'All statuses'], ['ACTIVE', 'Active'], ['APPROVED', 'Approved'], ['SUSPENDED', 'Suspended'], ['CLOSED', 'Closed']], '', { 'aria-label': 'Kitchen status' });
    var kSort = select([['name', 'Name A–Z'], ['busy', 'Busiest first'], ['area', 'Area']], 'name', { 'aria-label': 'Sort kitchens' });
    var list = el('div', { className: 'ws-stack' });
    var data = null;
    if (many) main.insertBefore(el('div', { className: 'ui-filters' }, [kSearch, kStatus, kSort]), wrap);
    function draw() {
      var term = kSearch.value.trim().toLowerCase();
      var shown = data.kitchens.filter(function (k) {
        return (!kStatus.value || k.status === kStatus.value) && (!term || (k.name + ' ' + k.serviceArea).toLowerCase().indexOf(term) >= 0);
      }).sort(function (a, b) {
        if (kSort.value === 'busy') return (b.capacity ? b.activeOrders / b.capacity : 0) - (a.capacity ? a.activeOrders / a.capacity : 0);
        if (kSort.value === 'area') return a.serviceArea.localeCompare(b.serviceArea) || a.name.localeCompare(b.name);
        return a.name.localeCompare(b.name);
      });
      list.replaceChildren.apply(list, shown.length ? shown.map(function (k) { return kitchenCard(k, data.menu); }) : [el('p', { className: 'ws-empty', text: 'No kitchens match.' })]);
    }
    var kt;
    kSearch.addEventListener('input', function () { clearTimeout(kt); kt = setTimeout(draw, 200); });
    [kStatus, kSort].forEach(function (x) { x.addEventListener('change', draw); });
    return reloadWith(main, function () {
      return Promise.all([api('/api/kitchens/mine'), api('/api/menu')]).then(function (r) {
        data = { kitchens: r[0].kitchens, menu: r[1] };
        if (!data.kitchens.length) { wrap.replaceChildren(el('p', { className: 'ws-empty', text: many ? 'No kitchens yet. Approve a partner application to add one.' : 'No kitchen is linked to your account yet. Your kitchen appears here once it is approved and you are assigned.' })); return; }
        if (wrap.firstChild !== list) wrap.replaceChildren(list);
        draw();
      }).catch(fail);
    });
  }

  // ------------------------------------------------------------------ Locations
  // The browser's position (the person allows it), with messages people understand.
  function getLocation() {
    return new Promise(function (resolve, reject) {
      if (!window.isSecureContext) return reject(new Error('Location only works on the secure (https) website. Type the address instead.'));
      if (!navigator.geolocation) return reject(new Error('This browser cannot share its location. Type the address instead.'));
      navigator.geolocation.getCurrentPosition(function (p) {
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
      }, function (err) {
        reject(new Error(err.code === 1
          ? 'Location is blocked for this site. Allow it in your browser settings, or type the address instead.'
          : 'We could not find your location. Try again, or type the address instead.'));
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
    });
  }
  function mapLink(lat, lng) {
    return 'https://www.openstreetmap.org/?mlat=' + lat + '&mlon=' + lng + '#map=17/' + lat + '/' + lng;
  }
  // Search an address (OpenStreetMap) and pick one result. onPick({ lat, lng, label }).
  function placeSearch(onPick, placeholder) {
    var q = input({ type: 'search', placeholder: placeholder || 'Street and suburb, e.g. 12 Vilakazi St, Orlando West', maxlength: '150' });
    var results = el('div', { className: 'ws-place-results', attrs: { 'aria-live': 'polite' } });
    function run() {
      var text = q.value.trim();
      if (text.length < 3) { q.focus(); return toast('Type at least 3 letters of the address.', true); }
      results.replaceChildren(el('p', { className: 'ui-muted', text: 'Searching…' }));
      return api('/api/geo/search?q=' + encodeURIComponent(text)).then(function (d) {
        if (!d.places.length) { results.replaceChildren(el('p', { className: 'ui-muted', text: 'No address found. Try the street name and suburb.' })); return; }
        results.replaceChildren.apply(results, d.places.map(function (p) {
          return el('button', { className: 'ws-place', attrs: { type: 'button', title: p.fullLabel }, on: { click: function () { results.replaceChildren(); onPick(p); } } }, [
            el('strong', { text: p.label }), el('span', { className: 'ui-muted', text: p.fullLabel }),
          ]);
        }));
      }).catch(function (e) { results.replaceChildren(el('p', { className: 'ui-muted', text: e.message })); });
    }
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    return el('div', { className: 'ws-place-search' }, [el('div', { className: 'ws-place-row' }, [q, btn('Find', run)]), results]);
  }

  // Where the kitchen is and how far it delivers, so customers nearby find it.
  function locationPanel(k) {
    var pending = k.latitude != null ? { lat: k.latitude, lng: k.longitude, label: k.locationLabel || '' } : null;
    var where = el('div', { className: 'ws-location-now' });
    var radius = input({ type: 'number', min: '0.5', max: '100', step: '0.5', value: String(k.deliveryRadiusKm || 8), inputmode: 'decimal' });
    radius.disabled = !k.canManage;
    function showWhere() {
      where.replaceChildren(pending
        ? el('p', {}, [el('span', { text: '📍 ' + (pending.label || (pending.lat.toFixed(5) + ', ' + pending.lng.toFixed(5))) + ' ' }),
          el('a', { className: 'ws-map-link', text: 'Check on map', attrs: { href: mapLink(pending.lat, pending.lng), target: '_blank', rel: 'noopener' } })])
        : el('p', { className: 'ws-location-missing', text: 'Not set yet. Customers who use "Find kitchens near me" will not see this kitchen until you set it.' }));
    }
    showWhere();
    var tools = k.canManage ? [
      placeSearch(function (p) { pending = p; showWhere(); toast('Address chosen. Check it on the map, then press Save location.'); }, 'Kitchen address, e.g. 20 Rannoch Place, Westville'),
      btn('Use where I am now', function () {
        return getLocation().then(function (p) {
          pending = { lat: p.lat, lng: p.lng, label: '' };
          showWhere();
          return api('/api/geo/reverse?lat=' + p.lat + '&lng=' + p.lng).then(function (d) {
            if (d.place) { pending.label = d.place.label; showWhere(); }
          }).catch(function () { /* the position is enough */ });
        }).then(function () { toast('Location found. Only use this while you are at the kitchen. Press Save location.'); }).catch(fail);
      }),
    ] : [];
    return el('div', { className: 'ws-panel' }, [
      el('strong', { text: 'Location & delivery' }),
      where,
    ].concat(tools).concat([
      field('Delivers up to (km)', radius),
      k.canManage ? btn('Save location', function () {
        var r = Number(radius.value);
        if (!(r >= 0.5 && r <= 100)) { radius.focus(); return toast('Delivery distance must be from 0.5 to 100 km.', true); }
        var body = { deliveryRadiusKm: r };
        if (pending) { body.latitude = pending.lat; body.longitude = pending.lng; body.locationLabel = pending.label; }
        return api('/api/kitchens/' + k.id, { method: 'PATCH', body: body })
          .then(function () { toast('Location saved. Customers nearby can now find ' + k.name + '.'); refreshView(); }).catch(fail);
      }, 'is-primary') : null,
    ]).filter(Boolean));
  }

  function kitchenCard(k, menu) {
    var hours = input({ value: k.operatingHours || '', placeholder: 'e.g. 09:00-21:00 (blank = always open)', maxlength: '20' });
    var cap = input({ type: 'number', min: '1', max: '500', value: String(k.capacity), inputmode: 'numeric' });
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
            var h = hours.value.trim();
            if (h && !/^\d{2}:\d{2}\s*-\s*\d{2}:\d{2}$/.test(h)) { hours.focus(); return toast('Write hours like 09:00-21:00, or leave it blank for always open.', true); }
            var c = Number(cap.value);
            if (!Number.isInteger(c) || c < 1 || c > 500) { cap.focus(); return toast('Capacity must be a whole number from 1 to 500.', true); }
            return api('/api/kitchens/' + k.id, { method: 'PATCH', body: { operatingHours: h, capacity: c } })
              .then(function () { toast('Kitchen updated.'); refreshView(); }).catch(fail);
          }, 'is-primary') : null,
        ].filter(Boolean)),
        locationPanel(k),
        el('div', { className: 'ws-panel' }, [
          el('strong', { text: 'Staff' }),
          k.staff.length ? el('div', {}, k.staff.map(function (s) {
            return el('div', { className: 'ws-toggle-row' }, [el('span', { text: s.fullName + ' · ' + s.email }), k.canManage ? btn('Remove', function () {
              if (!window.confirm('Remove ' + s.fullName + ' from ' + k.name + '?')) return;
              return api('/api/kitchens/' + k.id + '/staff/' + s.id, { method: 'DELETE' }).then(function () { toast('Staff member removed.'); refreshView(); }).catch(fail);
            }, 'is-danger') : null]);
          })) : el('p', { className: 'ui-muted', text: 'No staff assigned.' }),
          k.canManage ? btn('Create staff login', function () { openCreateStaff(k); }, 'is-primary') : null,
          k.canManage ? el('details', { className: 'ws-more' }, [
            el('summary', { text: 'Add existing staff' }),
            el('p', { className: 'ui-muted', text: 'For someone who already has a Kitchen Staff login, for example from another kitchen.' }),
            field('Their email', staffEmail),
            btn('Add staff', function () {
              if (!staffEmail.value.trim()) { staffEmail.focus(); return toast('Enter the staff member\'s email.', true); }
              return api('/api/kitchens/' + k.id + '/staff', { method: 'POST', body: { email: staffEmail.value.trim() } }).then(function () { toast('Staff member added.'); refreshView(); }).catch(fail);
            }),
          ]) : null,
        ].filter(Boolean)),
      ]),
      VIEWS.dishes
        ? el('div', { className: 'ws-panel ws-dishes-link' }, [el('strong', { text: 'Menu & photos' }), el('p', { className: 'ui-muted', text: 'Turn dishes on or off and add food photos on the Menu & photos page.' }), btn('Open Menu & photos', function () { show('dishes'); })])
        : el('div', { className: 'ws-panel' }, [el('strong', { text: 'Menu readiness' }), el('p', { className: 'ui-muted', text: 'Untick items this kitchen cannot make right now. Orders needing them go to another kitchen.' }), availability]),
    ]);
  }

  // The kitchen creates its own staff logins. The starting password is shown once so the manager can pass it on.
  function makePassword() {
    var letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ', digits = '23456789', all = letters + digits;
    var r = new Uint32Array(10);
    crypto.getRandomValues(r);
    var out = Array.prototype.map.call(r, function (n) { return all[n % all.length]; });
    out[r[0] % 10] = digits[r[1] % digits.length]; // always at least one number…
    out[(r[0] % 10 + 5) % 10] = letters[r[2] % letters.length]; // …and one letter
    return out.join('');
  }

  function openCreateStaff(k) {
    var name = input({ maxlength: '80', autocomplete: 'off' });
    var email = input({ type: 'email', maxlength: '254', autocomplete: 'off' });
    var phone = input({ type: 'tel', maxlength: '25', autocomplete: 'off', placeholder: 'e.g. 082 123 4567' });
    var pw = input({ type: 'text', minlength: '8', maxlength: '128', autocomplete: 'new-password', spellcheck: 'false' });
    pw.value = makePassword();
    var inputs = { fullName: name, email: email, phoneNumber: phone, password: pw };
    var errors = {};
    Object.keys(inputs).forEach(function (key) { errors[key] = el('span', { className: 'ws-field-error', attrs: { hidden: '' } }); });
    function row(label, key, extra) { return el('label', { className: 'ws-field' }, [label, extra ? el('span', { className: 'ws-inline' }, [inputs[key], extra]) : inputs[key], errors[key]]); }
    state.drawerOrderId = null;
    var body = $('[data-drawer-body]');
    body.replaceChildren(
      el('h2', { text: 'Create staff login', attrs: { id: 'drawer-title' } }),
      el('p', { className: 'ui-muted', text: 'For ' + k.name + '. The staff member signs in with this email and password, then changes the password on their page.' }),
      row('Full name', 'fullName'), row('Email (they sign in with this)', 'email'), row('Phone', 'phoneNumber'),
      row('Starting password', 'password', btn('New', function () { pw.value = makePassword(); })),
      el('p', { className: 'ws-fine', text: 'At least 8 characters with a letter and a number.' }),
      btn('Create login', function () {
        Object.keys(errors).forEach(function (key) { errors[key].hidden = true; inputs[key].removeAttribute('aria-invalid'); });
        var sent = { fullName: name.value.trim(), email: email.value.trim(), phoneNumber: phone.value.trim(), password: pw.value };
        return api('/api/kitchens/' + k.id + '/staff-accounts', { method: 'POST', body: sent }).then(function (d) {
          refreshView();
          showLogin(k, d.staff, sent.password);
        }).catch(function (e) {
          var first = null;
          Object.keys(e.fieldErrors || {}).forEach(function (key) {
            if (!errors[key] || !e.fieldErrors[key]) return;
            errors[key].textContent = e.fieldErrors[key]; errors[key].hidden = false;
            inputs[key].setAttribute('aria-invalid', 'true');
            first = first || inputs[key];
          });
          if (first) first.focus();
          toast(e.message, true);
        });
      }, 'is-primary')
    );
    $('[data-drawer]').hidden = false;
    name.focus();
  }

  function showLogin(k, staff, password) {
    var signIn = location.origin + '/index.html';
    var lines = ['JJKhozatech kitchen staff login (' + k.name + ')', 'Sign in at: ' + signIn, 'Email: ' + staff.email, 'Password: ' + password, 'Please change your password after you sign in (My kitchen → Change password).'];
    $('[data-drawer-body]').replaceChildren(
      el('h2', { text: 'Login created', attrs: { id: 'drawer-title' } }),
      el('p', { text: staff.fullName + ' can now sign in and is on the ' + k.name + ' team.' }),
      el('dl', { className: 'ws-login' }, [
        el('dt', { text: 'Sign in at' }), el('dd', { text: signIn }),
        el('dt', { text: 'Email' }), el('dd', { text: staff.email }),
        el('dt', { text: 'Password' }), el('dd', { className: 'mono', text: password }),
      ]),
      el('p', { className: 'ui-note', text: 'Share these details with ' + staff.fullName.split(' ')[0] + ' in person or privately. The password is not shown again.' }),
      el('div', { className: 'ui-actions' }, [
        btn('Copy login details', function () {
          if (!navigator.clipboard) return toast('Copying is not available here. Write the details down instead.', true);
          return navigator.clipboard.writeText(lines.join('\n')).then(function () { toast('Login details copied.'); }, function () { toast('Could not copy. Write the details down instead.', true); });
        }, 'is-primary'),
        btn('Done', function () { closeDrawer(); }),
      ])
    );
  }

  // ------------------------------------------------------------------ fulfilment
  function viewDeliveries(main) {
    var board = el('div', { className: 'ws-board' }, [el('p', { className: 'ws-empty', text: 'Loading deliveries…' })]);
    main.replaceChildren(header('FULFILMENT', 'Deliveries & handovers', 'Claim deliveries, record pickup and handover.'), board);
    return reloadWith(main, load);
    function load(quiet) { return api('/api/orders?status=ACTIVE').then(function (d) {
      var available = d.orders.filter(function (o) { return o.canClaim; });
      var mine = d.orders.filter(function (o) { return o.fulfilment && o.fulfilment.assignedToMe; });
      var collections = d.orders.filter(function (o) { return o.status === 'READY_FOR_COLLECTION'; });
      board.replaceChildren(
        column('Available deliveries', available, function (o) {
          return [btn('Claim', function () { return api('/api/orders/' + o.id + '/assignment', { method: 'POST', body: {} }).then(function (r) { afterAction(r, 'Delivery claimed.'); }).catch(fail); }, 'is-primary')];
        }, 'No deliveries waiting.'),
        column('My deliveries', mine, function (o) {
          if (o.status === 'QUALITY_CHECKED') return [quickStatus(o, 'OUT_FOR_DELIVERY')];
          if (o.status === 'OUT_FOR_DELIVERY') return [btn('Hand over…', function () { openOrder(o.id); }, 'is-primary')];
          return [el('span', { className: 'ui-muted', text: 'Waiting for the kitchen' })];
        }, 'Claim a delivery to start.'),
        column('Collections ready', collections, function (o) { return [btn('Hand over…', function () { openOrder(o.id); }, 'is-primary')]; }, 'No collections waiting.')
      );
    }).catch(quiet ? function () {} : fail); }
  }

  // ------------------------------------------------------------------ operations
  function viewDashboard(main) {
    var stats = el('div', { className: 'ui-stats' });
    var attention = el('div');
    main.replaceChildren(header('OPERATIONS', 'Operations dashboard', 'Live view of every kitchen and order.'), stats, el('div', { className: 'ui-card' }, [el('h2', { text: 'Needs attention' }), attention]));
    return reloadWith(main, load);
    function load(quiet) { return Promise.all([api('/api/dashboard'), api('/api/orders?status=ACTIVE&sort=oldest')]).then(function (r) {
      var b = r[0].buckets;
      stats.replaceChildren.apply(stats, [
        ['Awaiting payment', b.awaitingPayment], ['Awaiting acceptance', b.awaitingAcceptance, b.awaitingAcceptance > 0], ['In preparation', b.inPreparation],
        ['Ready / out', b.ready], ['Completed', b.completed], ['Exceptions', b.exceptions, b.exceptions > 0],
      ].map(function (s) {
        return el('div', { className: 'ui-stat' + (s[2] ? ' is-attention' : '') }, [el('p', { className: 'ui-stat-label', text: s[0] }), el('p', { className: 'ui-stat-value', text: s[1] })]);
      }));
      var needs = r[1].orders.filter(function (o) { return ['PAYMENT_CONFIRMED', 'REJECTED', 'REFUND_PENDING', 'PAYMENT_FAILED'].indexOf(o.status) >= 0; });
      attention.replaceChildren(ordersTable(needs, 'Nothing needs attention right now.'));
    }).catch(quiet ? function () {} : fail); }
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
    return reloadWith(main, load);
  }

  function viewMenu(main) {
    var wrap = el('div', { className: 'ws-stack' });
    var canEdit = isOps();
    main.replaceChildren(header('MENU', 'Brand menu', 'One menu for every kitchen. New items start unpublished.', canEdit ? btn('Add menu item', function () { editItem(null); }, 'is-primary') : null), wrap);
    var mSearch = input({ type: 'search', placeholder: 'Search dishes, allergens or recipe', 'aria-label': 'Search menu items' });
    var mCat = select([['', 'All categories']], '', { 'aria-label': 'Category' });
    var mState = select([['', 'Any state'], ['published', 'Published'], ['draft', 'Not published'], ['off', 'Switched off']], '', { 'aria-label': 'Item state' });
    var mt;
    mSearch.addEventListener('input', function () { clearTimeout(mt); mt = setTimeout(function () { refreshView(); }, 250); });
    [mCat, mState].forEach(function (x) { x.addEventListener('change', function () { refreshView(); }); });
    return reloadWith(main, function () { return api('/api/menu').then(function (m) {
      state.menu = m;
      var catName = {};
      m.categories.forEach(function (c) { catName[c.id] = c.name; });
      var keep = mCat.value;
      mCat.replaceChildren.apply(mCat, [el('option', { text: 'All categories', attrs: { value: '' } })].concat(m.categories.map(function (c) { return el('option', { text: c.name, attrs: { value: c.id } }); })));
      mCat.value = catName[keep] ? keep : '';
      var term = mSearch.value.trim().toLowerCase();
      var items = m.items.filter(function (i) {
        if (mCat.value && i.categoryId !== mCat.value) return false;
        if (mState.value === 'published' && !i.isPublished) return false;
        if (mState.value === 'draft' && i.isPublished) return false;
        if (mState.value === 'off' && i.isAvailable) return false;
        return !term || [i.name, i.description, i.allergens, i.recipeRef, catName[i.categoryId]].join(' ').toLowerCase().indexOf(term) >= 0;
      });
      var newCat = input({ placeholder: 'New category name', maxlength: '60' });
      wrap.replaceChildren(
        el('div', { className: 'ui-card' }, [el('h2', { text: 'Categories' }), el('div', { className: 'ws-cats' }, m.categories.map(function (c) {
          var count = m.items.filter(function (i) { return i.categoryId === c.id; }).length;
          return el('div', { className: 'ws-cat' + (c.isActive ? '' : ' is-hidden') }, [
            el('span', { text: c.name }), el('span', { className: 'ui-muted', text: count + ' item' + (count === 1 ? '' : 's') + (c.isActive ? '' : ' · hidden') }),
            canEdit ? el('span', { className: 'ws-cat-actions' }, [
              btn('Rename', function () {
                var name = window.prompt('New name for ' + c.name, c.name);
                if (name === null || name.trim() === c.name) return;
                return api('/api/menu/categories/' + c.id, { method: 'PATCH', body: { name: name.trim() } }).then(function () { toast('Category renamed.'); refreshView(); }).catch(fail);
              }),
              btn(c.isActive ? 'Hide' : 'Show', function () {
                return api('/api/menu/categories/' + c.id, { method: 'PATCH', body: { isActive: !c.isActive } })
                  .then(function () { toast(c.isActive ? c.name + ' is hidden from customers.' : c.name + ' is shown to customers.'); refreshView(); }).catch(fail);
              }, c.isActive ? 'is-danger' : ''),
            ]) : null,
          ]);
        })), canEdit ? el('div', { className: 'ui-filters' }, [newCat, btn('Add category', function () {
          return api('/api/menu/categories', { method: 'POST', body: { name: newCat.value, sortOrder: m.categories.length + 1 } }).then(function () { toast('Category added.'); refreshView(); }).catch(fail);
        })]) : null].filter(Boolean)),
        el('div', { className: 'ui-filters' }, [mSearch, mCat, mState, el('span', { className: 'ui-muted', text: items.length + ' of ' + m.items.length + ' items' })]),
        table(['Item', 'Category', 'Price', 'Allergens', 'Published', 'Available', ''], items.map(function (i) {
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
        }), m.items.length ? 'No menu items match.' : 'No menu items yet.')
      );
    }).catch(fail); });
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
        return api(i ? '/api/menu/items/' + i.id : '/api/menu/items', { method: i ? 'PATCH' : 'POST', body: body })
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
    var out = el('div', { className: 'ws-stack' });
    main.replaceChildren(header('REPORTS', 'Sales & performance', 'Paid orders count as sales; refunded and unpaid orders do not.'), el('div', { className: 'ui-filters' }, [field('From', from), field('To', to)]), out);
    function load() {
      return api('/api/reports?' + new URLSearchParams({ from: from.value, to: to.value }).toString()).then(function (r) {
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
    return reloadWith(main, load);
  }

  function viewFeedback(main) {
    var out = el('div');
    main.replaceChildren(header('CUSTOMERS', 'Feedback & complaints'), out);
    return reloadWith(main, function () { return api('/api/feedback').then(function (d) {
      out.replaceChildren(table(['Order', 'Rating', 'Type', 'Comment', 'When'], d.feedback.map(function (f) {
        return el('tr', { className: 'is-clickable', on: { click: function () { openOrder(f.orderId); } } }, [
          td(el('strong', { text: f.orderNumber })), td('★'.repeat(f.rating) + '☆'.repeat(5 - f.rating)),
          td(el('span', { className: 'ui-pill' + (f.isComplaint ? ' pill-alert' : ''), text: f.isComplaint ? 'Complaint' : 'Feedback' })), td(f.comment), td(when(f.createdAt), 'muted'),
        ]);
      }), 'No feedback yet.'));
    }).catch(fail); });
  }

  // ------------------------------------------------------------------ management (operations)
  var DOC_LABELS = {
    owner_id: 'Owner ID', cipc_certificate: 'CIPC certificate', business_address: 'Proof of business address',
    bank_proof: 'Bank confirmation', coa_certificate: 'Certificate of acceptability', menu: 'Menu', kitchen_banner: 'Kitchen banner',
  };
  var PARTNER_ACTION = { UNDER_REVIEW: 'Start review', APPROVED: 'Approve', ACTIVE: 'Activate', SUSPENDED: 'Suspend', CLOSED: 'Close', DECLINED: 'Decline (documents)' };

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
    return reloadWith(main, load);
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
      var danger = next === 'CLOSED' || next === 'SUSPENDED' || next === 'DECLINED';
      var label = next === 'CLOSED' && p.status === 'APPLIED' ? 'Reject' : PARTNER_ACTION[next] || humanize(next);
      return btn(label, function () {
        var needsReason = next === 'DECLINED' || (next === 'CLOSED' && p.status === 'APPLIED');
        if (needsReason && notes.value.trim().length < 3) { notes.focus(); return toast('Write the reason in Review notes first. The applicant will see it.', true); }
        if (danger && !window.confirm(label + ' ' + p.businessName + '?')) return;
        return api('/api/management/partners/' + encodeURIComponent(p.id) + '/status', { method: 'PATCH', body: { status: next, notes: notes.value } })
          .then(function () { toast(p.businessName + ' is now ' + (STATUS[next] || humanize(next)).toLowerCase() + '.'); openPartner(p.id); })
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
      btn('Add user', openCreateUser, 'is-primary')), el('div', { className: 'ui-filters' }, [search, roleSel, statusSel]), out);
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
                .then(function (r) { toast(r.message); load(); }).catch(function (e) { roleCell.value = u.role; roleCell.disabled = false; fail(e); });
              roleCell.disabled = true;
            });
          }
          var toggle = btn(u.active ? 'Deactivate' : 'Activate', function () {
            if (u.active && !window.confirm('Deactivate ' + u.email + '? They will be signed out immediately.')) return;
            return api('/api/management/users/' + encodeURIComponent(u.id) + '/status', { method: 'PATCH', body: { active: !u.active } })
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
      reloadWith(main, load);
    }).catch(fail);

    function openCreateUser() {
      var name = input({ maxlength: '80' });
      var email = input({ type: 'email', maxlength: '254' });
      var phone = input({ maxlength: '25' });
      // Kitchen Staff logins are created by their kitchen (kitchen card → Staff), so they are not offered here.
      var role = select(meta.roles.filter(function (r) { return r !== 'CUSTOMER' && r !== 'KITCHEN_STAFF'; }).map(function (r) { return [r, humanize(r)]; }), 'KITCHEN_MANAGER');
      var pw = input({ type: 'password', minlength: '8', maxlength: '128', autocomplete: 'new-password' });
      state.drawerOrderId = null;
      $('[data-drawer-body]').replaceChildren(
        el('h2', { text: 'Add user', attrs: { id: 'drawer-title' } }),
        el('p', { className: 'ui-muted', text: 'Kitchen Staff logins are created by their kitchen manager on the kitchen page.' }),
        field('Full name', name), field('Email', email), field('Phone', phone), field('Role', role), field('Temporary password', pw),
        btn('Create user', function () {
          return api('/api/management/users', { method: 'POST', body: { fullName: name.value, email: email.value, phoneNumber: phone.value, role: role.value, password: pw.value } })
            .then(function (d) { toast('Created ' + d.user.email + ' as ' + humanize(d.user.role) + '.'); closeDrawer(); })
            .catch(function (e) { toast(e.message + (e.details && e.details.length ? ' ' + e.details.join(' ') : ''), true); });
        }, 'is-primary')
      );
      $('[data-drawer]').hidden = false;
    }
  }

  // Audit trail: who did what and when. Read-only for everyone; operations and auditors can filter and download it.
  function viewAudit(main) {
    var search = input({ type: 'search', placeholder: 'Search person, action or details', 'aria-label': 'Search the audit log' });
    var actionSel = select([['', 'All actions']], '', { 'aria-label': 'Action' });
    var from = input({ type: 'date', 'aria-label': 'From date' });
    var to = input({ type: 'date', 'aria-label': 'To date' });
    var count = el('p', { className: 'ui-muted' });
    var out = el('div');
    var logs = [];
    var csv = btn('Download CSV', function () {
      var rows = [['When', 'Person', 'Email', 'Role', 'Action', 'Details', 'Record']].concat(filtered().map(function (l) {
        return [l.createdAt, l.actor ? l.actor.name : l.actorId || 'System', l.actor ? l.actor.email : '', l.actor ? l.actor.role : '', l.action, l.details || '', l.targetId || ''];
      }));
      var blob = new Blob([rows.map(function (row) { return row.map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','); }).join('\n')], { type: 'text/csv' });
      var a = el('a', { attrs: { href: URL.createObjectURL(blob), download: 'jjk-audit-log.csv' } });
      document.body.appendChild(a); a.click(); a.remove();
    });
    main.replaceChildren(header('TRACEABILITY', 'Audit log', 'Who did what, and when: orders, payments, partners and admin actions. Nothing here can be changed.', csv),
      el('div', { className: 'ui-filters ws-audit-filters' }, [field('Search', search), field('Action', actionSel), field('From', from), field('To', to)]), count, out);
    function filtered() {
      var term = search.value.trim().toLowerCase();
      var f = from.value ? new Date(from.value + 'T00:00:00') : null, t = to.value ? new Date(to.value + 'T23:59:59.999') : null;
      return logs.filter(function (l) {
        var at = new Date(l.createdAt);
        if (actionSel.value && l.action !== actionSel.value) return false;
        if (f && at < f) return false;
        if (t && at > t) return false;
        if (!term) return true;
        return [l.action, l.details, l.actor && l.actor.name, l.actor && l.actor.email, l.actorId, l.targetId].join(' ').toLowerCase().indexOf(term) >= 0;
      });
    }
    function draw() {
      var list = filtered();
      count.textContent = list.length + ' of ' + logs.length + ' most recent events';
      out.replaceChildren(table(['When', 'Who', 'Action', 'Details', 'Record'], list.map(function (l) {
        var who = l.actor
          ? el('div', {}, [el('strong', { text: l.actor.name }), el('div', { className: 'muted', text: humanize(l.actor.role) })])
          : el('span', { className: 'muted', text: l.actorId ? 'Unknown user' : 'System' });
        return el('tr', {}, [td(when(l.createdAt), 'muted'), td(who), td(el('span', { className: 'mono', text: l.action })), td(l.details),
          td(l.targetId ? String(l.targetId).slice(0, 8) : '', 'mono muted')]);
      }), 'No audit events match.'));
    }
    var t;
    search.addEventListener('input', function () { clearTimeout(t); t = setTimeout(draw, 200); });
    [actionSel, from, to].forEach(function (x) { x.addEventListener('change', draw); });
    return reloadWith(main, function (quiet) {
      return api('/api/management/audit-logs?limit=500').then(function (d) {
        logs = d.logs;
        var keep = actionSel.value;
        var actions = Array.from(new Set(logs.map(function (l) { return l.action; }))).sort();
        actionSel.replaceChildren.apply(actionSel, [el('option', { text: 'All actions', attrs: { value: '' } })].concat(actions.map(function (a) { return el('option', { text: humanize(a), attrs: { value: a } }); })));
        actionSel.value = actions.indexOf(keep) >= 0 ? keep : '';
        draw();
      }).catch(quiet ? function () {} : fail);
    });
  }

  // ------------------------------------------------------------------ quality & complaints (operations, auditors)
  function viewQuality(main) {
    var mode = 'open';
    var stats = el('div', { className: 'ui-stats' });
    var checks = el('div'), complaints = el('div');
    var chips = el('div', { className: 'ui-actions', attrs: { role: 'group', 'aria-label': 'Show' } });
    main.replaceChildren(header('QUALITY', 'Quality & complaints', 'Failed quality checks from every kitchen, and what customers said about completed orders.'),
      stats, el('div', { className: 'ui-card' }, [el('div', { className: 'ui-header-row' }, [el('h2', { text: 'Failed quality checks' }), chips]), checks]),
      el('div', { className: 'ui-card' }, [el('h2', { text: 'Complaints & feedback' }), complaints]));
    var data = null;
    return reloadWith(main, function (quiet) {
      return Promise.all([api('/api/quality-exceptions'), api('/api/feedback')]).then(function (r) {
        data = { ex: r[0].exceptions, fb: r[1].feedback };
        draw();
      }).catch(quiet ? function () {} : fail);
    });
    function draw() {
      var open = data.ex.filter(function (x) { return !x.resolved; });
      var comp = data.fb.filter(function (f) { return f.isComplaint; });
      var avg = data.fb.length ? (data.fb.reduce(function (s, f) { return s + f.rating; }, 0) / data.fb.length).toFixed(1) : '—';
      stats.replaceChildren.apply(stats, [['Open quality problems', open.length, open.length > 0], ['Fixed after a failed check', data.ex.length - open.length], ['Complaints', comp.length, comp.length > 0], ['Average rating', avg]].map(function (s) {
        return el('div', { className: 'ui-stat' + (s[2] ? ' is-attention' : '') }, [el('p', { className: 'ui-stat-label', text: s[0] }), el('p', { className: 'ui-stat-value', text: String(s[1]) })]);
      }));
      chips.replaceChildren.apply(chips, [['open', 'Open (' + open.length + ')'], ['all', 'All (' + data.ex.length + ')']].map(function (c) {
        return btn(c[1], function () { mode = c[0]; draw(); }, mode === c[0] ? 'is-primary' : '');
      }));
      var list = mode === 'open' ? open : data.ex;
      checks.replaceChildren(table(['When', 'Order', 'Kitchen', 'What failed', 'Problem', 'Fix', 'Checked by', 'Now'], list.map(function (x) {
        var failed = [x.orderAccurate ? null : 'Order', x.packagingOk ? null : 'Packaging', x.foodQualityOk ? null : 'Food'].filter(Boolean).join(', ');
        return el('tr', { className: 'is-clickable', attrs: { tabindex: '0' }, on: { click: function () { openOrder(x.orderId); }, keydown: function (e) { if (e.key === 'Enter') openOrder(x.orderId); } } }, [
          td(when(x.createdAt), 'muted'), td(el('strong', { text: x.orderNumber })), td(x.kitchenName), td(failed), td(x.exceptionNotes), td(x.correctiveAction), td(x.checkedBy, 'muted'),
          td(el('span', { className: 'ui-pill', text: x.resolved ? 'Fixed' : x.orderStatus ? 'Open · ' + (STATUS[x.orderStatus] || humanize(x.orderStatus)) : 'Open', attrs: { 'data-s': x.resolved ? 'COMPLETED' : 'REJECTED' } })),
        ]);
      }), mode === 'open' ? 'No open quality problems.' : 'No failed quality checks yet.'));
      var fb = data.fb.slice().sort(function (a, b) { return (b.isComplaint ? 1 : 0) - (a.isComplaint ? 1 : 0) || String(b.createdAt).localeCompare(String(a.createdAt)); });
      complaints.replaceChildren(table(['Order', 'Rating', 'Type', 'Comment', 'When'], fb.map(function (f) {
        return el('tr', { className: 'is-clickable', attrs: { tabindex: '0' }, on: { click: function () { openOrder(f.orderId); }, keydown: function (e) { if (e.key === 'Enter') openOrder(f.orderId); } } }, [
          td(el('strong', { text: f.orderNumber })), td('★'.repeat(f.rating) + '☆'.repeat(5 - f.rating)),
          td(el('span', { className: 'ui-pill' + (f.isComplaint ? ' pill-alert' : ''), text: f.isComplaint ? 'Complaint' : 'Feedback' })), td(f.comment), td(when(f.createdAt), 'muted'),
        ]);
      }), 'No feedback yet.'));
    }
  }

  // ------------------------------------------------------------------ my account (password change for given logins)
  function passwordCard(intro) {
    var cur = input({ type: 'password', autocomplete: 'current-password', maxlength: '128' });
    var next = input({ type: 'password', autocomplete: 'new-password', minlength: '8', maxlength: '128' });
    var again = input({ type: 'password', autocomplete: 'new-password', minlength: '8', maxlength: '128' });
    return el('section', { className: 'ui-card ws-password' }, [
      el('h2', { text: 'Change password' }),
      el('p', { className: 'ui-muted', text: intro || 'You were given a starting password. Change it to one only you know.' }),
      el('div', { className: 'ws-password-grid' }, [field('Current password', cur), field('New password', next), field('New password again', again)]),
      el('p', { className: 'ws-fine', text: 'At least 8 characters with a letter and a number. Your other devices are signed out when you change it.' }),
      el('div', {}, [btn('Change password', function () {
        if (!cur.value) { cur.focus(); return toast('Enter your current password.', true); }
        if (next.value !== again.value) { again.focus(); return toast('The new passwords do not match.', true); }
        return api('/api/me/password', { method: 'PUT', body: { currentPassword: cur.value, newPassword: next.value } }).then(function () {
          cur.value = next.value = again.value = '';
          toast('Your password has been changed.');
        }).catch(function (e) {
          var fe = e.fieldErrors || {};
          (fe.newPassword && !fe.currentPassword ? next : cur).focus();
          toast(fe.currentPassword || fe.newPassword || e.message, true);
        });
      }, 'is-primary')]),
    ]);
  }

  function viewAccount(main) {
    var me = state.me;
    main.replaceChildren(header(ROLE_LABEL[me.role] || 'ACCOUNT', 'My account', 'Your sign-in details and password.'),
      el('section', { className: 'ui-card' }, [
        el('dl', { className: 'ui-dl' }, [el('dt', { text: 'Name' }), el('dd', { text: me.fullName }), el('dt', { text: 'Email (sign-in)' }), el('dd', { text: me.email }), el('dt', { text: 'Role' }), el('dd', { text: humanize(me.role) })]),
        el('p', { className: 'ws-fine', text: 'To change your name, email or role, ask an operations manager.' }),
      ]),
      passwordCard());
  }

  // ------------------------------------------------------------------ kitchen partner applicant
  // Partner applicants keep a CUSTOMER account until approved. Their page is Kitchen.html (kitchen.js).
  function isApplicant() { return Boolean(state.me && state.me.role === 'CUSTOMER' && state.me.partnerApplication); }

  // ------------------------------------------------------------------ shell
  var VIEWS = {
    // home, order, myorders and profile are added by customer.js; application and dishes by kitchen.js
    board: { label: 'Order board', render: viewKitchenBoard, poll: true },
    kitchen: { label: 'Kitchen', render: viewKitchens },
    deliveries: { label: 'Deliveries', render: viewDeliveries, poll: true },
    dashboard: { label: 'Dashboard', render: viewDashboard, poll: true },
    orders: { label: 'Orders', render: viewOrders },
    menu: { label: 'Menu', render: viewMenu },
    reports: { label: 'Reports', render: viewReports },
    feedback: { label: 'Feedback', render: viewFeedback },
    quality: { label: 'Quality & complaints', render: viewQuality, poll: true },
    account: { label: 'My account', render: viewAccount },
    partners: { label: 'Partner applications', render: viewPartners },
    users: { label: 'Users & roles', render: viewUsers },
    audit: { label: 'Audit log', render: viewAudit },
  };
  var ROLE_VIEWS = {
    CUSTOMER: ['home', 'order', 'myorders', 'profile'],
    KITCHEN_MANAGER: ['board', 'dishes', 'kitchen', 'reports'],
    KITCHEN_STAFF: ['shift', 'todaymenu', 'done', 'mykitchen'], // added by staff.js
    // Each role page adds its own screens: ops.js (control, fulfilment), driver.js (jobs, history), auditor.js (overview).
    FULFILMENT_OPERATOR: ['jobs', 'history', 'account'],
    CENTRAL_OPERATIONS_MANAGER: ['control', 'orders', 'fulfilment', 'quality', 'partners', 'kitchen', 'menu', 'users', 'reports', 'audit', 'account'],
    VIEWER_AUDITOR: ['overview', 'orders', 'quality', 'reports', 'menu', 'audit', 'account'],
  };

  // A screen registers how to reload its data; refreshes then keep the page, filters and scroll as they are.
  function reloadWith(main, load) {
    main._reload = load;
    return load();
  }


  var ROLE_PAGE = { KITCHEN_MANAGER: 'kitchen', KITCHEN_STAFF: 'staff', CENTRAL_OPERATIONS_MANAGER: 'ops', FULFILMENT_OPERATOR: 'driver', VIEWER_AUDITOR: 'auditor' };
  var PAGE_URL = { customer: '/Customer.html', kitchen: '/Kitchen.html', staff: '/Staff.html', ops: '/Operations.html', driver: '/Driver.html', auditor: '/Auditor.html' };

  function viewsFor(me) {
    if (me.role === 'CUSTOMER' && me.partnerApplication) return ['application'].concat(ROLE_VIEWS.CUSTOMER);
    return ROLE_VIEWS[me.role];
  }

  function show(view) {
    var allowed = viewsFor(state.me) || [];
    if (allowed.indexOf(view) < 0) view = allowed[0];
    state.view = view;
    state.seenNew = null;
    $('[data-main]')._reload = null;
    $all('[data-nav] button').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-view') === view); });
    if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
    VIEWS[view].render($('[data-main]'));
  }
  function refreshView(quiet) {
    if (!state.view) return;
    if (state.view === 'order') return; // keep the cart and menu as they are
    var main = $('[data-main]');
    if (main._reload) return main._reload(quiet === true);
    VIEWS[state.view].render(main);
  }

  function boot() {
    fetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.user) return gate('Please sign in to continue.');
        state.me = d.user;
        // Every role has its own page. Partner applicants are still CUSTOMER accounts and use Kitchen.html.
        var thisPage = document.body.getAttribute('data-page') || 'app';
        var myPage = d.user.role === 'CUSTOMER' ? (d.user.partnerApplication ? 'kitchen' : 'customer') : ROLE_PAGE[d.user.role] || 'app';
        if (thisPage !== myPage) {
          var route = PAGE_URL[myPage] || (d.user.dashboardRoute && !/^\/app/.test(d.user.dashboardRoute) ? d.user.dashboardRoute : '/index.html');
          gate('Opening your page…');
          $('[data-gate-link]').hidden = true;
          location.replace(route + location.hash);
          return;
        }
        var myViews = viewsFor(d.user);
        if (!myViews) return gate('Your account has no workspace yet.');
        if (myViews.some(function (v) { return !VIEWS[v]; })) return gate('This page could not load completely. Please refresh.');
        $('[data-role-caption]').textContent = isApplicant() ? 'KITCHEN' : ROLE_LABEL[d.user.role];
        $('[data-me-name]').textContent = d.user.fullName;
        $('[data-me-email]').textContent = d.user.email + ' · ' + (isApplicant() ? 'Kitchen partner applicant' : humanize(d.user.role));
        var nav = $('[data-nav]');
        myViews.forEach(function (v) {
          var label = v === 'kitchen' && d.user.role === 'CENTRAL_OPERATIONS_MANAGER' ? 'Kitchens' : VIEWS[v].label;
          nav.appendChild(el('button', { text: label, attrs: { type: 'button', 'data-view': v }, on: { click: function () { show(v); } } }));
        });
        $('[data-gate]').hidden = true;
        $('[data-app]').hidden = false;
        show((location.hash || '').slice(1));
        window.addEventListener('hashchange', function () {
          var v = (location.hash || '').slice(1);
          if (v && v !== state.view) show(v);
        });
        hooks.onStart.forEach(function (fn) { fn(); });
        setInterval(function () {
          if (document.visibilityState !== 'visible') return;
          if (VIEWS[state.view].poll && $('[data-drawer]').hidden) refreshView(true);
          hooks.onPoll.forEach(function (fn) { fn(); });
        }, 15000);
      })
      .catch(function () { gate('Unable to reach the server. Please try again.'); });

    $all('[data-close-drawer]').forEach(function (b) { b.addEventListener('click', closeDrawer); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('[data-drawer]').hidden) closeDrawer(); });
    $('[data-sign-out]').addEventListener('click', function () {
      fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } }).finally(function () { location.href = '/'; });
    });
  }

  // Shared with customer.js (Customer.html, Kitchen.html) and kitchen.js (Kitchen.html).
  var hooks = { onStart: [], onPoll: [] };
  window.JJK = {
    $: $, $all: $all, el: el, money: money, humanize: humanize, when: when, ago: ago, pill: pill, btn: btn,
    field: field, input: input, textarea: textarea, select: select, header: header, toast: toast, api: api, fail: fail,
    state: state, VIEWS: VIEWS, show: show, openOrder: openOrder, renderOrder: renderOrder, orderCard: orderCard,
    progressBar: progressBar, isCustomer: isCustomer, isActiveOrder: isActiveOrder, FINISHED: FINISHED, hooks: hooks,
    reloadWith: reloadWith, isApplicant: isApplicant, DOC_LABELS: DOC_LABELS,
    STATUS: STATUS, table: table, td: td, ordersTable: ordersTable, refreshView: refreshView, closeDrawer: closeDrawer,
    passwordCard: passwordCard, afterAction: afterAction, getLocation: getLocation, mapLink: mapLink, placeSearch: placeSearch,
  };

  document.addEventListener('DOMContentLoaded', boot);
})();
