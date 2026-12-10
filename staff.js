/* JJKhozatech Cloud Kitchen — kitchen staff page (Staff.html), loaded after app.js.
 * What kitchen staff do, as the server allows it:
 *   - start cooking orders the manager accepted (Accepted → Preparing)
 *   - quality-check finished food (Preparing → Quality checked, or record a failed check with the fix)
 *   - mark collection orders ready (Quality checked → Ready for collection)
 *   - hand collection orders to the customer (Ready for collection → Completed)
 *   - see today's menu, the orders finished today and their kitchen (read-only)
 * Uses the helpers app.js shares on window.JJK. All server data is rendered with textContent. */
(function () {
  'use strict';

  var A = window.JJK;
  if (!A) return;
  var el = A.el, btn = A.btn, toast = A.toast, fail = A.fail, api = A.api, header = A.header,
    state = A.state, reloadWith = A.reloadWith, openOrder = A.openOrder, pill = A.pill;

  function minutesSince(v) { return Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 60000)); }
  function timeOf(v) { var d = new Date(v); return isNaN(d) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
  function sameDay(v) { var d = new Date(v), n = new Date(); return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate(); }
  function empty(text) { return el('p', { className: 'st-empty', text: text }); }
  function checkbox(label) {
    var cb = el('input', { attrs: { type: 'checkbox' } });
    return { input: cb, row: el('label', { className: 'st-check' }, [cb, el('span', { text: label })]) };
  }
  function area(label, attrs) {
    var t = el('textarea', { attrs: attrs || {} });
    return { input: t, row: el('label', { className: 'ws-field' }, [el('span', { text: label }), t]) };
  }

  // ------------------------------------------------------------------ My shift: the order tickets
  function viewShift(main) {
    var stats = el('div', { className: 'st-stats' });
    var lanes = el('div', { className: 'st-lanes' }, [empty('Loading orders…')]);
    var waiting = el('p', { className: 'st-waiting', attrs: { hidden: '' } });
    main.replaceChildren(header('KITCHEN STAFF', 'My shift', 'Cook, check, pack and hand over. This page updates by itself.'), stats, waiting, lanes);
    var openForm = null; // { id, kind } while a quality check or handover form is open, so refreshes don't wipe it
    var seen = null;

    return reloadWith(main, load);

    function load(quiet) {
      if (quiet && openForm) return Promise.resolve();
      if (!quiet) openForm = null; // a full reload redraws the tickets, closing any open form
      return api('/api/orders?status=ACTIVE').then(function (d) {
        var oldest = function (a, b) { return String(a.acceptedAt || a.createdAt).localeCompare(String(b.acceptedAt || b.createdAt)); };
        var by = function (list) { return d.orders.filter(function (o) { return list.indexOf(o.status) >= 0; }).sort(oldest); };
        var cook = by(['ACCEPTED', 'PREPARING']), pack = by(['QUALITY_CHECKED']), collect = by(['READY_FOR_COLLECTION']);
        var news = by(['PAYMENT_CONFIRMED']).length;

        // A toast when the manager accepts a new order for the kitchen to cook.
        var ids = cook.filter(function (o) { return o.status === 'ACCEPTED'; }).map(function (o) { return o.id; });
        if (seen) {
          var added = ids.filter(function (id) { return seen.indexOf(id) < 0; }).length;
          if (added) toast(added === 1 ? 'New order to cook.' : added + ' new orders to cook.');
        }
        seen = ids;

        stats.replaceChildren(stat('To cook', cook.length, 'cook'), stat('Packed / ready', pack.length, 'pack'), stat('Waiting for collection', collect.length, 'collect'));
        waiting.hidden = !news;
        waiting.textContent = news ? news + (news === 1 ? ' new order is' : ' new orders are') + ' waiting for the kitchen manager to accept.' : '';
        lanes.replaceChildren(
          lane('To cook', 'cook', cook, 'Nothing to cook right now.'),
          lane('Packed / ready', 'pack', pack, 'Nothing packed yet.'),
          lane('Waiting for collection', 'collect', collect, 'No one is waiting to collect.')
        );
      }).catch(quiet ? function () {} : function (e) { lanes.replaceChildren(empty(e.message)); });
    }

    function stat(label, n, kind) {
      return el('div', { className: 'st-stat is-' + kind }, [el('b', { text: String(n) }), el('span', { text: label })]);
    }

    function lane(title, kind, orders, none) {
      return el('section', { className: 'st-lane is-' + kind, attrs: { 'aria-label': title } }, [
        el('h2', {}, [el('span', { text: title }), el('span', { className: 'st-count', text: String(orders.length) })]),
      ].concat(orders.length ? orders.map(ticket) : [empty(none)]));
    }

    function ticket(o) {
      var mins = minutesSince(o.acceptedAt || o.createdAt);
      var t = el('article', { className: 'st-ticket' + (mins >= 30 ? ' is-late' : mins >= 15 ? ' is-warn' : '') }, [
        el('div', { className: 'st-ticket-top' }, [
          el('strong', { className: 'st-num', text: o.orderNumber }),
          el('span', { className: 'st-method is-' + String(o.fulfilmentMethod).toLowerCase(), text: o.fulfilmentMethod === 'DELIVERY' ? 'Delivery' : 'Collect' }),
          el('span', { className: 'st-age', text: mins < 1 ? 'Just now' : mins + ' min', attrs: { title: 'Since ' + (o.acceptedAt ? 'accepted' : 'ordered') } }),
        ]),
        el('ul', { className: 'st-items' }, o.items.map(function (i) {
          return el('li', {}, [el('b', { text: i.quantity + '×' }), el('span', { text: i.name }), i.notes ? el('em', { text: i.notes }) : null]);
        })),
        o.notes ? el('p', { className: 'st-notes', text: 'Note: ' + o.notes }) : null,
        el('p', { className: 'st-meta', text: 'For ' + o.customerName + ' · ' + statusText(o) }),
      ]);
      var actions = el('div', { className: 'st-actions' });
      t.appendChild(actions);
      fillActions(o, t, actions);
      return t;
    }

    function statusText(o) {
      if (o.status === 'ACCEPTED') return 'Not started';
      if (o.status === 'PREPARING') return 'Cooking';
      if (o.status === 'QUALITY_CHECKED') return o.fulfilmentMethod === 'DELIVERY' ? (o.fulfilment && o.fulfilment.operatorUserId ? 'Driver on the way' : 'Waiting for a driver') : 'Checked and packed';
      if (o.status === 'READY_FOR_COLLECTION') return 'Ready since ' + timeOf(o.updatedAt);
      return A.humanize(o.status);
    }

    function fillActions(o, t, actions) {
      var details = btn('Details', function () { openOrder(o.id); }, 'is-ghost');
      var main = null;
      if (o.status === 'ACCEPTED') main = btn('Start cooking', function () { return move(o, 'PREPARING', 'Cooking ' + o.orderNumber + '.'); }, 'is-primary');
      else if (o.status === 'PREPARING') main = btn('Quality check', function () { qualityForm(o, t, actions); }, 'is-primary');
      else if (o.status === 'QUALITY_CHECKED' && o.fulfilmentMethod === 'COLLECTION') main = btn('Ready for collection', function () { return move(o, 'READY_FOR_COLLECTION', o.orderNumber + ' is ready for collection.'); }, 'is-primary');
      else if (o.status === 'QUALITY_CHECKED') main = el('span', { className: 'st-hint', text: 'The driver collects it from you.' });
      else if (o.status === 'READY_FOR_COLLECTION') main = btn('Hand over', function () { handoverForm(o, t, actions); }, 'is-primary');
      actions.replaceChildren.apply(actions, [main, details].filter(Boolean));
    }

    function move(o, to, done, extra) {
      var body = { status: to };
      Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });
      return api('/api/orders/' + o.id + '/status', { method: 'POST', body: body })
        .then(function () { openForm = null; toast(done); return load(); })
        .catch(function (e) { fail(e); if (e.status === 409) { openForm = null; load(); } });
    }

    function closeForm(o, t, actions, form) {
      openForm = null;
      form.remove();
      fillActions(o, t, actions);
    }

    // The three checks the server records. All ticked = passed; otherwise the problem and the fix are required.
    function qualityForm(o, t, actions) {
      openForm = { id: o.id, kind: 'qc' };
      var accurate = checkbox('Order is complete and correct'), packed = checkbox('Packaging is clean and sealed'), food = checkbox('Food looks, smells and tastes right');
      var problem = area('What is wrong?', { maxlength: '300', rows: '2' }), fix = area('What are you doing to fix it?', { maxlength: '300', rows: '2' });
      var failBox = el('div', { className: 'st-fail', attrs: { hidden: '' } }, [problem.row, fix.row]);
      var submit = btn('Pass check', send, 'is-primary');
      var form = el('div', { className: 'st-form', attrs: { role: 'group', 'aria-label': 'Quality check for ' + o.orderNumber } }, [
        el('strong', { text: 'Quality check' }), accurate.row, packed.row, food.row, failBox,
      ]);
      var reported = false; // the problem fields show once a check is left unticked and submitted, or every box was touched
      var touched = 0;
      function sync() {
        var ok = accurate.input.checked && packed.input.checked && food.input.checked;
        var failing = !ok && (reported || touched >= 3);
        failBox.hidden = !failing;
        if (!failing) { submit.textContent = 'Pass check'; submit.className = 'ui-btn is-primary'; return; }
        submit.textContent = ok ? 'Pass check' : 'Record failed check';
        submit.className = 'ui-btn ' + (ok ? 'is-primary' : 'is-danger');
      }
      [accurate, packed, food].forEach(function (c) { c.input.addEventListener('change', function () { if (!c.seen) { c.seen = true; touched++; } sync(); }); });
      function send() {
        var ok = accurate.input.checked && packed.input.checked && food.input.checked;
        if (!ok && !reported) {
          reported = true;
          sync();
          problem.input.focus();
          return toast('Not every check is ticked. Write what is wrong and how you are fixing it, or tick all three.', true);
        }
        if (!ok && (problem.input.value.trim().length < 3 || fix.input.value.trim().length < 3)) {
          (problem.input.value.trim().length < 3 ? problem.input : fix.input).focus();
          return toast('Write what is wrong and how you are fixing it.', true);
        }
        return api('/api/orders/' + o.id + '/quality-checks', { method: 'POST', body: {
          orderAccurate: accurate.input.checked, packagingOk: packed.input.checked, foodQualityOk: food.input.checked,
          exceptionNotes: ok ? '' : problem.input.value.trim(), correctiveAction: ok ? '' : fix.input.value.trim(),
        } }).then(function () {
          openForm = null;
          toast(ok ? o.orderNumber + ' passed the quality check.' : 'Failed check recorded. Fix it, then check again.', !ok);
          return load();
        }).catch(function (e) { fail(e); if (e.status === 409) { openForm = null; load(); } });
      }
      sync();
      form.appendChild(el('div', { className: 'st-actions' }, [submit, btn('Cancel', function () { closeForm(o, t, actions, form); }, 'is-ghost')]));
      actions.replaceChildren();
      t.insertBefore(form, actions);
      accurate.input.focus();
    }

    function handoverForm(o, t, actions) {
      openForm = { id: o.id, kind: 'handover' };
      var name = el('input', { attrs: { type: 'text', maxlength: '80', value: o.customerName || '', autocomplete: 'off' } });
      var notes = el('input', { attrs: { type: 'text', maxlength: '300', placeholder: 'Optional' } });
      var form = el('div', { className: 'st-form', attrs: { role: 'group', 'aria-label': 'Hand over ' + o.orderNumber } }, [
        el('strong', { text: 'Hand over' }),
        el('p', { className: 'ui-muted', text: 'Check the order number with the customer before you hand it over.' }),
        el('label', { className: 'ws-field' }, [el('span', { text: 'Collected by' }), name]),
        el('label', { className: 'ws-field' }, [el('span', { text: 'Notes' }), notes]),
      ]);
      form.appendChild(el('div', { className: 'st-actions' }, [
        btn('Confirm handover', function () {
          var who = name.value.trim();
          if (who.length < 2) { name.focus(); return toast('Write the name of the person who collected the order.', true); }
          return move(o, 'COMPLETED', o.orderNumber + ' handed over to ' + who + '.', { handoverTo: who, handoverNotes: notes.value.trim() });
        }, 'is-primary'),
        btn('Cancel', function () { closeForm(o, t, actions, form); }, 'is-ghost'),
      ]));
      actions.replaceChildren();
      t.insertBefore(form, actions);
      name.select();
    }
  }

  // ------------------------------------------------------------------ Today's menu (read-only)
  function viewMenu(main) {
    var body = el('div', { className: 'st-menu' }, [empty('Loading the menu…')]);
    var search = el('input', { attrs: { type: 'search', placeholder: 'Search dishes', 'aria-label': 'Search dishes' } });
    main.replaceChildren(header('KITCHEN STAFF', "Today's menu", 'What your kitchen is cooking today. Ask your kitchen manager to switch a dish on or off.'), body);
    var data = null;
    search.addEventListener('input', draw);
    return reloadWith(main, function (quiet) {
      return Promise.all([api('/api/kitchens/mine'), api('/api/menu')]).then(function (r) {
        data = { kitchen: r[0].kitchens[0], menu: r[1] };
        if (!data.kitchen) { body.replaceChildren(empty('You are not linked to a kitchen yet. Ask your kitchen manager to add you.')); return; }
        if (!body.contains(search)) body.replaceChildren(el('div', { className: 'st-toolbar' }, [search]), el('div', { className: 'st-menu-list' }));
        draw();
      }).catch(quiet ? function () {} : function (e) { body.replaceChildren(empty(e.message)); });
    });

    function draw() {
      if (!data || !data.kitchen) return;
      var k = data.kitchen, term = search.value.trim().toLowerCase();
      var list = body.querySelector('.st-menu-list');
      var dishes = data.menu.items.filter(function (i) { return i.isPublished; });
      var offCount = dishes.filter(function (i) { return k.unavailableItemIds.indexOf(i.id) >= 0 || i.isAvailable === false; }).length;
      var kids = [el('p', { className: 'st-menu-sum', text: (dishes.length - offCount) + ' dishes on today' + (offCount ? ' · ' + offCount + ' switched off' : '') + ' · ' + k.name })];
      data.menu.categories.forEach(function (c) {
        var items = dishes.filter(function (i) { return i.categoryId === c.id && (!term || (i.name + ' ' + (i.description || '') + ' ' + c.name).toLowerCase().indexOf(term) >= 0); });
        if (!items.length) return;
        kids.push(el('section', { className: 'st-cat' }, [el('h2', { text: c.name }), el('ul', {}, items.map(function (i) {
          var off = k.unavailableItemIds.indexOf(i.id) >= 0 || i.isAvailable === false;
          var photo = k.itemPhotos[i.id];
          return el('li', { className: off ? 'is-off' : '' }, [
            photo ? el('img', { attrs: { src: photo, alt: '', loading: 'lazy' } }) : el('span', { className: 'st-noimg', attrs: { 'aria-hidden': 'true' }, text: i.name.charAt(0) }),
            el('div', {}, [el('strong', { text: i.name }), el('span', { text: [i.description, i.allergens ? 'Allergens: ' + i.allergens : ''].filter(Boolean).join(' · ') })]),
            el('span', { className: 'st-onoff', text: off ? 'Off today' : 'On' }),
          ]);
        }))]));
      });
      if (kids.length === 1) kids.push(empty(term ? 'No dishes match "' + search.value.trim() + '".' : 'The menu has no dishes yet.'));
      list.replaceChildren.apply(list, kids);
    }
  }

  // ------------------------------------------------------------------ Done today
  function viewDone(main) {
    var body = el('div', { className: 'st-done' }, [empty('Loading…')]);
    main.replaceChildren(header('KITCHEN STAFF', 'Done today', 'Orders your kitchen finished today.'), body);
    return reloadWith(main, function (quiet) {
      return api('/api/orders?status=COMPLETED').then(function (d) {
        var today = d.orders.filter(function (o) { return sameDay(o.completedAt || o.updatedAt); });
        var collected = today.filter(function (o) { return o.fulfilmentMethod === 'COLLECTION'; }).length;
        var dishes = today.reduce(function (s, o) { return s + o.items.reduce(function (n, i) { return n + i.quantity; }, 0); }, 0);
        body.replaceChildren(
          el('div', { className: 'st-stats' }, [
            el('div', { className: 'st-stat is-pack' }, [el('b', { text: String(today.length) }), el('span', { text: 'Orders finished' })]),
            el('div', { className: 'st-stat is-cook' }, [el('b', { text: String(dishes) }), el('span', { text: 'Dishes made' })]),
            el('div', { className: 'st-stat is-collect' }, [el('b', { text: collected + ' / ' + (today.length - collected) }), el('span', { text: 'Collected / delivered' })]),
          ]),
          today.length ? el('ul', { className: 'st-done-list' }, today.map(function (o) {
            return el('li', {}, [
              el('button', { className: 'st-done-num', text: o.orderNumber, attrs: { type: 'button', 'aria-label': 'Open order ' + o.orderNumber }, on: { click: function () { openOrder(o.id); } } }),
              el('span', { text: o.items.map(function (i) { return i.quantity + '× ' + i.name; }).join(', ') }),
              el('span', { className: 'ui-muted', text: (o.fulfilmentMethod === 'DELIVERY' ? 'Delivered' : 'Collected' + (o.fulfilment && o.fulfilment.handoverTo ? ' by ' + o.fulfilment.handoverTo : '')) + ' · ' + timeOf(o.completedAt || o.updatedAt) }),
            ]);
          })) : empty('Nothing finished yet today.')
        );
      }).catch(quiet ? function () {} : function (e) { body.replaceChildren(empty(e.message)); });
    });
  }

  // ------------------------------------------------------------------ My kitchen (read-only)
  function viewKitchen(main) {
    var body = el('div', { className: 'ws-stack' }, [empty('Loading your kitchen…')]);
    main.replaceChildren(header('KITCHEN STAFF', 'My kitchen', 'Where you work, opening hours, your team and your password.'), body, passwordCard());
    return reloadWith(main, function (quiet) {
      return api('/api/kitchens/mine').then(function (d) {
        if (!d.kitchens.length) { body.replaceChildren(empty('You are not linked to a kitchen yet. Ask your kitchen manager to add you.')); return; }
        body.replaceChildren.apply(body, d.kitchens.map(function (k) {
          var load = k.capacity ? Math.min(100, Math.round(k.activeOrders / k.capacity * 100)) : 0;
          var fill = el('span', {});
          fill.style.width = load + '%';
          return el('section', { className: 'ui-card st-kitchen' }, [
            el('div', { className: 'ui-actions' }, [el('h2', { text: k.name }), pill(k.status)]),
            el('dl', { className: 'st-facts' }, [
              el('dt', { text: 'Area' }), el('dd', { text: k.serviceArea }),
              el('dt', { text: 'Opening hours' }), el('dd', { text: k.operatingHours ? k.operatingHours + ' (SAST)' : 'Open all day' }),
              el('dt', { text: 'Busy' }), el('dd', {}, [
                el('span', { text: k.activeOrders + ' of ' + k.capacity + ' orders in the kitchen' }),
                el('span', { className: 'st-load' + (load >= 80 ? ' is-high' : ''), attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(load), 'aria-label': 'Kitchen load' } }, [fill]),
              ]),
            ]),
            el('h3', { text: 'Team' }),
            k.staff.length ? el('ul', { className: 'st-team' }, k.staff.map(function (s) {
              return el('li', { className: s.id === state.me.id ? 'is-me' : '' }, [el('span', { className: 'st-avatar', attrs: { 'aria-hidden': 'true' }, text: s.fullName.charAt(0) }), el('span', { text: s.fullName + (s.id === state.me.id ? ' (you)' : '') })]);
            })) : el('p', { className: 'ui-muted', text: 'No staff listed.' }),
            el('p', { className: 'ws-fine', text: 'Only the kitchen manager can change hours, capacity, the team or the menu.' }),
          ]);
        }));
      }).catch(quiet ? function () {} : function (e) { body.replaceChildren(empty(e.message)); });
    });
  }

  // Staff logins are created by the kitchen manager with a starting password; staff change it here.
  function passwordCard() {
    var cur = el('input', { attrs: { type: 'password', autocomplete: 'current-password', maxlength: '128' } });
    var next = el('input', { attrs: { type: 'password', autocomplete: 'new-password', minlength: '8', maxlength: '128' } });
    var again = el('input', { attrs: { type: 'password', autocomplete: 'new-password', minlength: '8', maxlength: '128' } });
    var f = function (label, i) { return el('label', { className: 'ws-field' }, [el('span', { text: label }), i]); };
    return el('section', { className: 'ui-card st-password' }, [
      el('h2', { text: 'Change password' }),
      el('p', { className: 'ui-muted', text: 'Your kitchen manager gave you a starting password. Change it to one only you know.' }),
      el('div', { className: 'st-password-grid' }, [f('Current password', cur), f('New password', next), f('New password again', again)]),
      el('p', { className: 'ws-fine', text: 'At least 8 characters with a letter and a number.' }),
      el('div', {}, [btn('Change password', function () {
        if (!cur.value) { cur.focus(); return toast('Enter your current password.', true); }
        if (next.value !== again.value) { again.focus(); return toast('The new passwords do not match.', true); }
        return api('/api/me/password', { method: 'PUT', body: { currentPassword: cur.value, newPassword: next.value } }).then(function () {
          cur.value = next.value = again.value = '';
          toast('Your password has been changed.');
        }).catch(function (e) {
          var fe = e.fieldErrors || {};
          (fe.currentPassword ? cur : fe.newPassword ? next : cur).focus();
          toast(fe.currentPassword || fe.newPassword || e.message, true);
        });
      }, 'is-primary')]),
    ]);
  }

  A.VIEWS.shift = { label: 'My shift', render: viewShift, poll: true };
  A.VIEWS.todaymenu = { label: "Today's menu", render: viewMenu, poll: true };
  A.VIEWS.done = { label: 'Done today', render: viewDone, poll: true };
  A.VIEWS.mykitchen = { label: 'My kitchen', render: viewKitchen };
})();
