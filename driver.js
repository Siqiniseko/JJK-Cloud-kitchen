/* JJKhozatech Cloud Kitchen — Fulfilment Operator page (Driver.html), loaded after app.js.
 * From the MVP brief: manage collection or delivery assignments and record handover/completion.
 *   - My jobs: claim a delivery, pick it up from the kitchen (Out for delivery), hand it over (Completed),
 *     and hand over collection orders at the counter
 *   - Done today: handovers recorded today
 *   - My account (shared in app.js): change the starting password
 * The server only shows a customer's address and phone once the driver has claimed the delivery.
 * Uses the helpers app.js shares on window.JJK. All server data is rendered with textContent. */
(function () {
  'use strict';

  var A = window.JJK;
  if (!A) return;
  var el = A.el, btn = A.btn, toast = A.toast, fail = A.fail, api = A.api, header = A.header, money = A.money,
    reloadWith = A.reloadWith, openOrder = A.openOrder;

  function minutesSince(v) { return Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 60000)); }
  function timeOf(v) { var d = new Date(v); return isNaN(d) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
  function sameDay(v) { var d = new Date(v), n = new Date(); return d.toDateString() === n.toDateString(); }
  function empty(text) { return el('p', { className: 'dr-empty', text: text }); }
  function itemsText(o) { return o.items.map(function (i) { return i.quantity + '× ' + i.name; }).join(', '); }
  function count(o) { return o.items.reduce(function (n, i) { return n + i.quantity; }, 0); }

  // ------------------------------------------------------------------ My jobs
  function viewJobs(main) {
    var summary = el('div', { className: 'dr-summary' });
    var mine = el('section', { className: 'dr-section' });
    var open = el('section', { className: 'dr-section' });
    var counter = el('section', { className: 'dr-section' });
    main.replaceChildren(header('FULFILMENT', 'My jobs', 'Claim deliveries, collect from the kitchen and record every handover. Updates by itself.'), summary, mine, open, counter);
    var openForm = null; // a handover form is open: don't refresh under the driver's fingers
    var seen = null;

    return reloadWith(main, load);

    function load(quiet) {
      if (quiet && openForm) return Promise.resolve();
      if (!quiet) openForm = null;
      return api('/api/orders?status=ACTIVE&sort=oldest').then(function (d) {
        var myJobs = d.orders.filter(function (o) { return o.fulfilment && o.fulfilment.assignedToMe && ['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED', 'OUT_FOR_DELIVERY'].indexOf(o.status) >= 0; });
        var available = d.orders.filter(function (o) { return o.canClaim; });
        var collections = d.orders.filter(function (o) { return o.status === 'READY_FOR_COLLECTION'; });

        var ids = available.map(function (o) { return o.id; });
        if (seen) {
          var added = ids.filter(function (id) { return seen.indexOf(id) < 0; }).length;
          if (added) toast(added === 1 ? 'A new delivery is available.' : added + ' new deliveries are available.');
        }
        seen = ids;

        var onRoad = myJobs.filter(function (o) { return o.status === 'OUT_FOR_DELIVERY'; }).length;
        summary.replaceChildren(
          stat(myJobs.length, 'My deliveries', 'mine'), stat(onRoad, 'On the road', 'road'),
          stat(available.length, 'Up for grabs', 'open'), stat(collections.length, 'Collections ready', 'counter')
        );
        mine.replaceChildren.apply(mine, [title('My deliveries', myJobs.length)].concat(myJobs.length ? myJobs.map(myJob) : [empty('No deliveries yet. Claim one below.')]));
        open.replaceChildren.apply(open, [title('Deliveries to claim', available.length)].concat(available.length ? available.map(claimable) : [empty('No deliveries waiting for a driver.')]));
        counter.replaceChildren.apply(counter, [title('Collections ready to hand over', collections.length)].concat(collections.length ? collections.map(collection) : [empty('No collection orders are waiting.')]));
      }).catch(quiet ? function () {} : function (e) { mine.replaceChildren(empty(e.message)); });
    }

    function stat(n, label, kind) { return el('div', { className: 'dr-stat is-' + kind }, [el('b', { text: String(n) }), el('span', { text: label })]); }
    function title(text, n) { return el('h2', { className: 'dr-title' }, [el('span', { text: text }), el('span', { className: 'dr-count', text: String(n) })]); }

    function job(o, kind, body, actions) {
      return el('article', { className: 'dr-job is-' + kind }, [
        el('div', { className: 'dr-job-top' }, [
          el('strong', { className: 'dr-num', text: o.orderNumber }),
          A.pill(o.status),
          el('span', { className: 'dr-age', text: minutesSince(o.createdAt) + ' min' }),
        ]),
      ].concat(body).concat([actions]));
    }
    function row(label, value, link, newTab) {
      if (!value) return null;
      var a = link ? el('a', { text: value, attrs: newTab ? { href: link, target: '_blank', rel: 'noopener' } : { href: link } }) : el('b', { text: value });
      return el('div', { className: 'dr-row' }, [el('span', { text: label }), a]);
    }
    // Opens the phone's map app with directions: to the spot the customer shared, or else to the address.
    function directions(o) {
      var to = o.deliveryPosition ? o.deliveryPosition.lat + ',' + o.deliveryPosition.lng : o.deliveryAddress;
      return to ? 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(to) : null;
    }
    function details(o) {
      return btn('Details', function () { openOrder(o.id); }, 'is-ghost');
    }

    function myJob(o) {
      var actions = el('div', { className: 'dr-actions' });
      var card = job(o, o.status === 'OUT_FOR_DELIVERY' ? 'road' : 'mine', [
        row('Pick up at', o.kitchen.name),
        row('Deliver to', o.deliveryAddress),
        row('Map', o.deliveryPosition ? 'Directions to the customer\'s pin' : 'Directions to the address', directions(o), true),
        row('Customer', o.customerName),
        row('Phone', o.customerPhone, o.customerPhone ? 'tel:' + o.customerPhone.replace(/[^\d+]/g, '') : null),
        row('Items', count(o) + ' · ' + itemsText(o)),
        o.notes ? el('p', { className: 'dr-note', text: 'Note: ' + o.notes }) : null,
      ].filter(Boolean), actions);
      if (o.status === 'QUALITY_CHECKED') {
        actions.replaceChildren(btn('Picked up · on my way', function () { return move(o, 'OUT_FOR_DELIVERY', 'On the way with ' + o.orderNumber + '.'); }, 'is-primary'), details(o));
      } else if (o.status === 'OUT_FOR_DELIVERY') {
        actions.replaceChildren(btn('Hand over', function () { handover(o, card, actions, 'Delivered to'); }, 'is-primary'), details(o));
      } else {
        actions.replaceChildren(el('span', { className: 'dr-wait', text: o.status === 'PREPARING' ? 'The kitchen is cooking. Pick up once it is checked and packed.' : 'Accepted by the kitchen. Not cooking yet.' }), details(o));
      }
      return card;
    }

    function claimable(o) {
      var actions = el('div', { className: 'dr-actions' }, [
        btn('Claim this delivery', function () {
          return api('/api/orders/' + o.id + '/assignment', { method: 'POST', body: {} }).then(function () {
            toast(o.orderNumber + ' is yours. The address is now on the job.');
            return load();
          }).catch(function (e) { fail(e); if (e.status === 409) load(); });
        }, 'is-primary'),
        details(o),
      ]);
      return job(o, 'open', [
        row('Pick up at', o.kitchen.name),
        row('Area', o.serviceArea),
        row('Items', count(o) + ' · ' + itemsText(o)),
        row('Kitchen status', A.STATUS[o.status] || o.status),
      ].filter(Boolean), actions);
    }

    function collection(o) {
      var actions = el('div', { className: 'dr-actions' });
      var card = job(o, 'counter', [
        row('At', o.kitchen.name),
        row('Customer', o.customerName),
        row('Items', count(o) + ' · ' + itemsText(o)),
        row('Ready for', minutesSince(o.updatedAt) + ' min'),
      ].filter(Boolean), actions);
      actions.replaceChildren(btn('Hand over', function () { handover(o, card, actions, 'Collected by'); }, 'is-primary'), details(o));
      return card;
    }

    function move(o, to, done, extra) {
      var body = { status: to };
      Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });
      return api('/api/orders/' + o.id + '/status', { method: 'POST', body: body })
        .then(function () { openForm = null; toast(done); return load(); })
        .catch(function (e) { fail(e); if (e.status === 409) { openForm = null; load(); } });
    }

    // Records who received the order. The server refuses to complete an order without this.
    function handover(o, card, actions, label) {
      openForm = o.id;
      var name = el('input', { attrs: { type: 'text', maxlength: '80', value: o.customerName || '', autocomplete: 'off' } });
      var notes = el('input', { attrs: { type: 'text', maxlength: '300', placeholder: 'Optional, e.g. left with security' } });
      var check = el('input', { attrs: { type: 'checkbox' } });
      var form = el('div', { className: 'dr-form', attrs: { role: 'group', 'aria-label': 'Hand over ' + o.orderNumber } }, [
        el('strong', { text: 'Hand over ' + o.orderNumber }),
        el('label', { className: 'dr-check' }, [check, el('span', { text: 'I checked the order number with the customer' })]),
        el('label', { className: 'ws-field' }, [el('span', { text: label }), name]),
        el('label', { className: 'ws-field' }, [el('span', { text: 'Notes' }), notes]),
      ]);
      form.appendChild(el('div', { className: 'dr-actions' }, [
        btn('Confirm handover', function () {
          if (!check.checked) { check.focus(); return toast('Check the order number with the customer first.', true); }
          var who = name.value.trim();
          if (who.length < 2) { name.focus(); return toast('Write the name of the person who received the order.', true); }
          return move(o, 'COMPLETED', o.orderNumber + ' handed over to ' + who + '.', { handoverTo: who, handoverNotes: notes.value.trim() });
        }, 'is-primary'),
        btn('Cancel', function () { openForm = null; form.remove(); card.appendChild(actions); }, 'is-ghost'),
      ]));
      actions.remove();
      card.appendChild(form);
      check.focus();
    }
  }

  // ------------------------------------------------------------------ Done today
  function viewHistory(main) {
    var body = el('div', { className: 'dr-history' }, [empty('Loading…')]);
    main.replaceChildren(header('FULFILMENT', 'Done today', 'Every handover you recorded today.'), body);
    return reloadWith(main, function (quiet) {
      return api('/api/orders?status=COMPLETED').then(function (d) {
        var today = d.orders.filter(function (o) { return sameDay(o.completedAt || o.updatedAt); });
        var delivered = today.filter(function (o) { return o.fulfilmentMethod === 'DELIVERY'; }).length;
        body.replaceChildren(
          el('div', { className: 'dr-summary' }, [
            el('div', { className: 'dr-stat is-mine' }, [el('b', { text: String(today.length) }), el('span', { text: 'Handovers' })]),
            el('div', { className: 'dr-stat is-road' }, [el('b', { text: String(delivered) }), el('span', { text: 'Delivered' })]),
            el('div', { className: 'dr-stat is-counter' }, [el('b', { text: String(today.length - delivered) }), el('span', { text: 'Collected' })]),
          ]),
          today.length ? el('ul', { className: 'dr-done' }, today.map(function (o) {
            return el('li', {}, [
              el('button', { className: 'dr-link', text: o.orderNumber, attrs: { type: 'button' }, on: { click: function () { openOrder(o.id); } } }),
              el('span', { text: (o.fulfilmentMethod === 'DELIVERY' ? 'Delivered' : 'Collected') + (o.fulfilment && o.fulfilment.handoverTo ? ' · ' + o.fulfilment.handoverTo : '') }),
              el('span', { className: 'ui-muted', text: timeOf(o.completedAt || o.updatedAt) + ' · ' + money(o.totalCents) }),
            ]);
          })) : empty('No handovers yet today.')
        );
      }).catch(quiet ? function () {} : function (e) { body.replaceChildren(empty(e.message)); });
    });
  }

  A.VIEWS.jobs = { label: 'My jobs', render: viewJobs, poll: true };
  A.VIEWS.history = { label: 'Done today', render: viewHistory, poll: true };
})();
