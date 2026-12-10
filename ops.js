/* JJKhozatech Cloud Kitchen — Central Operations Manager page (Operations.html), loaded after app.js.
 * From the MVP brief: oversee kitchens, menus, orders, fulfilment, quality exceptions and operational performance.
 *   - Control room (here): orders by stage, what needs attention now, every kitchen's load, today's sales
 *   - Fulfilment (here): deliveries that need a driver (assign one), on the road, waiting for collection
 *   - Orders, Quality & complaints, Partner applications, Kitchens, Menu, Users & roles, Reports, Audit log,
 *     My account: shared screens in app.js
 * Uses the helpers app.js shares on window.JJK. All server data is rendered with textContent. */
(function () {
  'use strict';

  var A = window.JJK;
  if (!A) return;
  var el = A.el, btn = A.btn, toast = A.toast, fail = A.fail, api = A.api, header = A.header, money = A.money, pill = A.pill,
    state = A.state, reloadWith = A.reloadWith, openOrder = A.openOrder, STATUS = A.STATUS;

  function minutesSince(v) { return Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 60000)); }
  function todayIso() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function empty(text) { return el('p', { className: 'op-empty', text: text }); }
  // Opens the shared Orders screen with a status filter already chosen.
  function openOrders(status) { state.filterStatus = status; state.filterSearch = ''; A.show('orders'); }

  // ------------------------------------------------------------------ Control room
  var LATE_ACCEPT_MIN = 10; // a paid order nobody accepted for this long needs a nudge or a reassignment

  function viewControl(main) {
    var stages = el('div', { className: 'op-stages' });
    var attention = el('div', { className: 'op-attention' }, [empty('Loading…')]);
    var kitchens = el('div', { className: 'op-kitchens' });
    var today = el('div', { className: 'op-today' });
    main.replaceChildren(
      header('OPERATIONS', 'Control room', 'Every kitchen and order, live. This page updates by itself.'),
      stages,
      el('div', { className: 'op-grid' }, [
        el('section', { className: 'ui-card' }, [el('h2', { text: 'Needs attention now' }), attention]),
        el('section', { className: 'ui-card' }, [el('div', { className: 'ui-header-row' }, [el('h2', { text: 'Today' }), btn('Reports', function () { A.show('reports'); })]), today]),
      ]),
      el('section', { className: 'ui-card' }, [el('div', { className: 'ui-header-row' }, [el('h2', { text: 'Kitchens right now' }), btn('Manage kitchens', function () { A.show('kitchen'); })]), kitchens])
    );
    return reloadWith(main, function (quiet) {
      var day = todayIso();
      return Promise.all([
        api('/api/dashboard'), api('/api/orders?status=ACTIVE&sort=oldest'), api('/api/kitchens/mine'),
        api('/api/reports?from=' + day + '&to=' + day), api('/api/quality-exceptions'), api('/api/feedback'),
      ]).then(function (r) {
        drawStages(r[0].buckets);
        drawAttention(r[1].orders, r[4].exceptions, r[5].feedback);
        drawKitchens(r[2].kitchens);
        drawToday(r[3]);
      }).catch(quiet ? function () {} : fail);
    });

    function drawStages(b) {
      var list = [
        ['Awaiting payment', b.awaitingPayment, 'PLACED', 'pay'], ['Awaiting acceptance', b.awaitingAcceptance, 'PAYMENT_CONFIRMED', 'accept'],
        ['In preparation', b.inPreparation, 'PREPARING', 'prep'], ['Ready / out', b.ready, 'ACTIVE', 'ready'],
        ['Completed', b.completed, 'COMPLETED', 'done'], ['Exceptions', b.exceptions, 'EXCEPTIONS', 'exc'],
      ];
      stages.replaceChildren.apply(stages, list.map(function (s) {
        return el('button', { className: 'op-stage is-' + s[3] + (s[1] > 0 && (s[3] === 'accept' || s[3] === 'exc') ? ' is-hot' : ''), attrs: { type: 'button', 'aria-label': s[0] + ': ' + s[1] + '. Show these orders' },
          on: { click: function () { openOrders(s[2]); } } }, [el('b', { text: String(s[1]) }), el('span', { text: s[0] })]);
      }));
    }

    function drawAttention(orders, exceptions, feedback) {
      var items = [];
      orders.forEach(function (o) {
        var mins = minutesSince(o.createdAt);
        if (o.status === 'PAYMENT_CONFIRMED' && mins >= LATE_ACCEPT_MIN) items.push(['hot', o, 'Not accepted for ' + mins + ' min at ' + o.kitchen.name + '. Call the kitchen or reassign.']);
        else if (o.status === 'REJECTED') items.push(['hot', o, 'Rejected by ' + o.kitchen.name + '. Reassign it or start a refund.']);
        else if (o.status === 'REFUND_PENDING') items.push(['warn', o, 'Refund pending. Mark it refunded once paid back.']);
        else if (o.status === 'PAYMENT_FAILED') items.push(['info', o, 'Payment failed. The customer can try again or cancel.']);
        else if (o.fulfilmentMethod === 'DELIVERY' && o.status === 'QUALITY_CHECKED' && !(o.fulfilment && o.fulfilment.operatorUserId)) items.push(['warn', o, 'Packed at ' + o.kitchen.name + ' but no driver yet.']);
        else if (o.status === 'READY_FOR_COLLECTION' && minutesSince(o.updatedAt) >= 30) items.push(['info', o, 'Waiting for collection for ' + minutesSince(o.updatedAt) + ' min.']);
      });
      var open = exceptions.filter(function (x) { return !x.resolved; });
      var weekAgo = Date.now() - 7 * 864e5;
      var complaints = feedback.filter(function (f) { return f.isComplaint && new Date(f.createdAt).getTime() >= weekAgo; });
      var rows = items.map(function (it) {
        var o = it[1];
        return el('li', { className: 'is-' + it[0] }, [
          el('button', { className: 'op-link', text: o.orderNumber, attrs: { type: 'button' }, on: { click: function () { openOrder(o.id); } } }),
          pill(o.status), el('span', { text: it[2] }),
        ]);
      });
      if (open.length) rows.push(el('li', { className: 'is-warn' }, [el('button', { className: 'op-link', text: 'Quality', attrs: { type: 'button' }, on: { click: function () { A.show('quality'); } } }),
        el('span', { text: open.length + ' failed quality check' + (open.length > 1 ? 's' : '') + ' still open.' })]));
      if (complaints.length) rows.push(el('li', { className: 'is-warn' }, [el('button', { className: 'op-link', text: 'Complaints', attrs: { type: 'button' }, on: { click: function () { A.show('quality'); } } }),
        el('span', { text: complaints.length + ' customer complaint' + (complaints.length > 1 ? 's' : '') + ' in the last 7 days.' })]));
      attention.replaceChildren(rows.length ? el('ul', { className: 'op-list' }, rows) : empty('All good. Nothing needs you right now.'));
    }

    function drawKitchens(list) {
      if (!list.length) { kitchens.replaceChildren(empty('No kitchens yet. Approve partner applications to add kitchens.')); return; }
      var order = { ACTIVE: 0, APPROVED: 1, SUSPENDED: 2, CLOSED: 3 };
      kitchens.replaceChildren.apply(kitchens, list.slice().sort(function (a, b) { return (order[a.status] || 9) - (order[b.status] || 9) || a.name.localeCompare(b.name); }).map(function (k) {
        var load = k.capacity ? Math.min(100, Math.round(k.activeOrders / k.capacity * 100)) : 0;
        var fill = el('span', {});
        fill.style.width = load + '%';
        return el('article', { className: 'op-kitchen' + (k.status !== 'ACTIVE' ? ' is-off' : '') }, [
          el('div', { className: 'op-kitchen-top' }, [el('strong', { text: k.name }), pill(k.status)]),
          el('p', { className: 'ui-muted', text: k.serviceArea + ' · ' + (k.operatingHours ? k.operatingHours : 'Open all day') + ' · ' + k.staff.length + ' staff' }),
          el('div', { className: 'op-load' + (load >= 80 ? ' is-high' : load >= 50 ? ' is-mid' : '') }, [fill]),
          el('p', { className: 'op-kitchen-meta', text: k.activeOrders + ' of ' + k.capacity + ' orders in the kitchen' + (k.unavailableItemIds.length ? ' · ' + k.unavailableItemIds.length + ' dish' + (k.unavailableItemIds.length > 1 ? 'es' : '') + ' off' : '') }),
        ]);
      }));
    }

    function drawToday(r) {
      var t = r.sales.totals;
      var all = r.performance.byStatus || {}, by = {};
      Object.keys(all).forEach(function (s) { if (all[s]) by[s] = all[s]; });
      today.replaceChildren(
        el('div', { className: 'op-today-figs' }, [
          el('div', {}, [el('b', { text: money(t.revenueCents) }), el('span', { text: 'Sales today' })]),
          el('div', {}, [el('b', { text: String(t.orders) }), el('span', { text: 'Paid orders' })]),
          el('div', {}, [el('b', { text: t.orders ? money(Math.round(t.revenueCents / t.orders)) : '—' }), el('span', { text: 'Average order' })]),
        ]),
        el('ul', { className: 'op-mini' }, Object.keys(by).length ? Object.keys(by).map(function (s) {
          return el('li', {}, [el('span', { text: STATUS[s] || s }), el('b', { text: String(by[s]) })]);
        }) : [el('li', { className: 'ui-muted', text: 'No orders yet today.' })])
      );
    }
  }

  // ------------------------------------------------------------------ Fulfilment
  function viewFulfilment(main) {
    var drivers = el('div', { className: 'op-drivers' });
    var lanes = el('div', { className: 'op-lanes' }, [empty('Loading…')]);
    main.replaceChildren(header('FULFILMENT', 'Fulfilment', 'Give deliveries to drivers and watch collections and deliveries until they are handed over.'), drivers, lanes);
    var picking = null; // keep an open driver choice while the page refreshes
    return reloadWith(main, function (quiet) {
      if (quiet && picking) return Promise.resolve();
      return Promise.all([api('/api/orders?status=ACTIVE&sort=oldest'), api('/api/operators')]).then(function (r) {
        var ops = r[1].operators;
        var names = {};
        ops.forEach(function (o) { names[o.id] = o.fullName; });
        var orders = r[0].orders;
        var driverOf = function (o) { return o.fulfilment && o.fulfilment.operatorUserId; };
        var need = orders.filter(function (o) { return o.fulfilmentMethod === 'DELIVERY' && ['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED'].indexOf(o.status) >= 0 && !driverOf(o); });
        var assigned = orders.filter(function (o) { return o.fulfilmentMethod === 'DELIVERY' && driverOf(o) && ['ACCEPTED', 'PREPARING', 'QUALITY_CHECKED', 'OUT_FOR_DELIVERY'].indexOf(o.status) >= 0; });
        var collect = orders.filter(function (o) { return o.status === 'READY_FOR_COLLECTION'; });

        var load = {};
        assigned.forEach(function (o) { load[driverOf(o)] = (load[driverOf(o)] || 0) + 1; });
        drivers.replaceChildren(el('strong', { text: 'Drivers on duty' }), ops.length
          ? el('ul', {}, ops.map(function (d) { return el('li', { className: load[d.id] ? 'is-busy' : '' }, [el('span', { text: d.fullName }), el('b', { text: load[d.id] ? load[d.id] + ' job' + (load[d.id] > 1 ? 's' : '') : 'Free' })]); }))
          : el('span', { className: 'ui-muted', text: 'No active fulfilment operators. Add one in Users & roles.' }));

        lanes.replaceChildren(
          lane('Needs a driver', 'need', need, 'Every delivery has a driver.', function (o) { return assignControl(o, ops); }),
          lane('Driver assigned / on the road', 'road', assigned, 'No deliveries on the road.', function (o) {
            return el('p', { className: 'op-hint', text: (names[driverOf(o)] || 'Driver') + ' · ' + (o.status === 'OUT_FOR_DELIVERY' ? 'on the way' : 'waiting at the kitchen') });
          }),
          lane('Waiting for collection', 'collect', collect, 'No one is waiting to collect.', function (o) {
            return el('p', { className: 'op-hint', text: 'Ready for ' + minutesSince(o.updatedAt) + ' min · kitchen or a driver hands it over' });
          })
        );
      }).catch(quiet ? function () {} : fail);
    });

    function lane(title, kind, orders, none, extra) {
      return el('section', { className: 'op-lane is-' + kind }, [el('h2', {}, [el('span', { text: title }), el('span', { className: 'op-count', text: String(orders.length) })])]
        .concat(orders.length ? orders.map(function (o) { return card(o, extra(o)); }) : [empty(none)]));
    }

    function card(o, extra) {
      return el('article', { className: 'op-card' }, [
        el('div', { className: 'op-card-top' }, [
          el('button', { className: 'op-link', text: o.orderNumber, attrs: { type: 'button' }, on: { click: function () { openOrder(o.id); } } }), pill(o.status),
        ]),
        el('p', { className: 'op-card-meta', text: o.kitchen.name + ' → ' + o.serviceArea + ' · ' + o.customerName + ' · ' + minutesSince(o.createdAt) + ' min since order' }),
        extra,
      ]);
    }

    function assignControl(o, ops) {
      if (!ops.length) return el('p', { className: 'op-hint', text: 'No drivers available.' });
      var sel = el('select', { attrs: { 'aria-label': 'Driver for ' + o.orderNumber } }, [el('option', { text: 'Choose a driver…', attrs: { value: '' } })].concat(ops.map(function (d) { return el('option', { text: d.fullName, attrs: { value: d.id } }); })));
      sel.addEventListener('focus', function () { picking = o.id; });
      sel.addEventListener('blur', function () { if (!sel.value) picking = null; });
      return el('div', { className: 'op-assign' }, [sel, btn('Assign', function () {
        if (!sel.value) { sel.focus(); return toast('Choose a driver first.', true); }
        var name = sel.options[sel.selectedIndex].text;
        return api('/api/orders/' + o.id + '/assignment', { method: 'POST', body: { operatorUserId: sel.value } }).then(function () {
          picking = null;
          toast(o.orderNumber + ' assigned to ' + name + '.');
          A.refreshView();
        }).catch(fail);
      }, 'is-primary')]);
    }
  }

  A.VIEWS.control = { label: 'Control room', render: viewControl, poll: true };
  A.VIEWS.fulfilment = { label: 'Fulfilment', render: viewFulfilment, poll: true };
})();
