/* JJKhozatech Cloud Kitchen — Viewer / Auditor page (Auditor.html), loaded after app.js.
 * From the MVP brief: view authorised dashboards, reports and audit records without changing operational data.
 *   - Overview (here): orders by stage, kitchens, today's sales, quality and complaints, latest audit events
 *   - Orders, Quality & complaints, Reports, Menu, Audit log, My account: shared screens in app.js, all read-only
 *     for this role (the server refuses any change an auditor tries to make).
 * Uses the helpers app.js shares on window.JJK. All server data is rendered with textContent. */
(function () {
  'use strict';

  var A = window.JJK;
  if (!A) return;
  var el = A.el, btn = A.btn, fail = A.fail, api = A.api, header = A.header, money = A.money, pill = A.pill,
    when = A.when, humanize = A.humanize, state = A.state, reloadWith = A.reloadWith;

  function todayIso() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function figure(value, label, cls) { return el('div', { className: 'au-fig' + (cls ? ' ' + cls : '') }, [el('b', { text: String(value) }), el('span', { text: label })]); }
  function card(title, link, body) {
    return el('section', { className: 'ui-card' }, [el('div', { className: 'ui-header-row' }, [el('h2', { text: title }), link ? btn(link[0], function () { A.show(link[1]); }) : null]), body]);
  }

  function viewOverview(main) {
    var stages = el('div', { className: 'au-stages' });
    var sales = el('div'), quality = el('div'), kitchens = el('div'), events = el('div');
    main.replaceChildren(
      header('AUDITOR', 'Overview', 'What is happening across the platform. Everything on this page is read-only.'),
      el('p', { className: 'au-banner', text: 'Read-only access: you can view every dashboard, order, report and audit record, but you cannot change anything.' }),
      stages,
      el('div', { className: 'au-grid' }, [
        card('Sales today', ['Reports', 'reports'], sales),
        card('Quality & complaints', ['Open', 'quality'], quality),
      ]),
      card('Kitchens', null, kitchens),
      card('Latest audit events', ['Audit log', 'audit'], events)
    );
    return reloadWith(main, function (quiet) {
      var day = todayIso();
      return Promise.all([
        api('/api/dashboard'), api('/api/reports?from=' + day + '&to=' + day), api('/api/quality-exceptions'), api('/api/feedback'),
        api('/api/kitchens/mine'), api('/api/management/audit-logs?limit=8'),
      ]).then(function (r) {
        var b = r[0].buckets;
        stages.replaceChildren(
          figure(b.awaitingPayment, 'Awaiting payment'), figure(b.awaitingAcceptance, 'Awaiting acceptance', 'is-accept'), figure(b.inPreparation, 'In preparation', 'is-prep'),
          figure(b.ready, 'Ready / out', 'is-ready'), figure(b.completed, 'Completed', 'is-done'), figure(b.exceptions, 'Exceptions', 'is-exc')
        );
        var t = r[1].sales.totals;
        sales.replaceChildren(el('div', { className: 'au-row' }, [figure(money(t.revenueCents), 'Sales'), figure(t.orders, 'Paid orders'), figure(t.orders ? money(Math.round(t.revenueCents / t.orders)) : '—', 'Average order')]));
        var open = r[2].exceptions.filter(function (x) { return !x.resolved; }).length;
        var fb = r[3].feedback;
        var complaints = fb.filter(function (f) { return f.isComplaint; }).length;
        var avg = fb.length ? (fb.reduce(function (s, f) { return s + f.rating; }, 0) / fb.length).toFixed(1) + ' ★' : '—';
        quality.replaceChildren(el('div', { className: 'au-row' }, [figure(open, 'Open quality problems', open ? 'is-exc' : ''), figure(r[2].exceptions.length, 'Failed checks in total'), figure(complaints, 'Complaints', complaints ? 'is-exc' : ''), figure(avg, 'Average rating')]));
        kitchens.replaceChildren(A.table(['Kitchen', 'Area', 'Status', 'Hours', 'Orders now', 'Staff', 'Dishes off'], r[4].kitchens.map(function (k) {
          return el('tr', {}, [A.td(el('strong', { text: k.name })), A.td(k.serviceArea), A.td(pill(k.status)), A.td(k.operatingHours || 'All day'),
            A.td(k.activeOrders + ' / ' + k.capacity), A.td(k.staff.length), A.td(k.unavailableItemIds.length)]);
        }), 'No kitchens yet.'));
        events.replaceChildren(A.table(['When', 'Who', 'Action', 'Details'], r[5].logs.map(function (l) {
          return el('tr', {}, [A.td(when(l.createdAt), 'muted'), A.td(l.actor ? l.actor.name + ' · ' + humanize(l.actor.role) : 'System'), A.td(el('span', { className: 'mono', text: l.action })), A.td(l.details)]);
        }), 'No audit events yet.'));
      }).catch(quiet ? function () {} : fail);
    });
  }

  A.VIEWS.overview = { label: 'Overview', render: viewOverview, poll: true };
  // Auditors see the shared screens, but the labels make it clear nothing can be changed there.
  A.hooks.onStart.push(function () {
    if (state.me.role !== 'VIEWER_AUDITOR') return;
    document.body.classList.add('is-read-only');
  });
})();
