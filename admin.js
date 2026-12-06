/* JJKhozatech Cloud Kitchen — administrator dashboard (plain JS, no framework).
 * All data is rendered with textContent (never innerHTML) to avoid script injection. */
(function () {
  'use strict';

  var STATUS_LABELS = {
    APPLIED: 'Applied', UNDER_REVIEW: 'Under review', APPROVED: 'Approved',
    ACTIVE: 'Active', SUSPENDED: 'Suspended', CLOSED: 'Closed',
  };
  var ACTION_LABELS = {
    UNDER_REVIEW: 'Start review', APPROVED: 'Approve', ACTIVE: 'Activate',
    SUSPENDED: 'Suspend', CLOSED: 'Close',
  };
  var DOC_LABELS = {
    owner_id: 'Owner ID', cipc_certificate: 'CIPC certificate', business_address: 'Proof of business address',
    bank_proof: 'Bank confirmation', coa_certificate: 'Certificate of acceptability', menu: 'Menu', kitchen_banner: 'Kitchen banner',
  };

  var state = { me: null, roles: [], partnerStatuses: [], tab: 'overview' };

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function el(tag, opts, children) {
    var node = document.createElement(tag);
    opts = opts || {};
    if (opts.className) node.className = opts.className;
    if (opts.text !== undefined && opts.text !== null) node.textContent = String(opts.text);
    if (opts.attrs) Object.keys(opts.attrs).forEach(function (k) { node.setAttribute(k, opts.attrs[k]); });
    if (opts.on) Object.keys(opts.on).forEach(function (k) { node.addEventListener(k, opts.on[k]); });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function humanize(value) {
    return String(value || '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, function (c) { return c.toUpperCase(); });
  }

  function formatDate(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function pill(status, label) {
    return el('span', { className: 'admin-pill', text: label || STATUS_LABELS[status] || humanize(status), attrs: { 'data-s': status } });
  }

  var toastTimer = null;
  function toast(message, isError) {
    var t = $('[data-toast]');
    t.textContent = message;
    t.classList.toggle('is-error', Boolean(isError));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 4200);
  }

  function api(path, options) {
    options = options || {};
    var headers = { Accept: 'application/json', 'X-Requested-With': 'fetch' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, {
      method: options.method || 'GET',
      credentials: 'same-origin',
      headers: headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401) {
          showGate('Your session has ended. Please sign in again.');
          throw new Error(data.error || 'Authentication required.');
        }
        if (!res.ok) {
          var err = new Error(data.error || 'Request failed.');
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  function showGate(message) {
    $('[data-app]').hidden = true;
    $('[data-gate]').hidden = false;
    $('[data-gate-text]').textContent = message;
    $('[data-gate-link]').hidden = false;
  }

  function renderTable(table, headers, rows, emptyText) {
    table.replaceChildren();
    var thead = el('thead', {}, [el('tr', {}, headers.map(function (h) { return el('th', { text: h }); }))]);
    var tbody = el('tbody');
    if (!rows.length) {
      tbody.appendChild(el('tr', {}, [el('td', { className: 'empty', text: emptyText, attrs: { colspan: String(headers.length) } })]));
    } else {
      rows.forEach(function (r) { tbody.appendChild(r); });
    }
    table.appendChild(thead);
    table.appendChild(tbody);
  }

  function cell(content, className) {
    var td = el('td', { className: className });
    if (content instanceof Node) td.appendChild(content); else td.textContent = content == null || content === '' ? '—' : String(content);
    return td;
  }

  function debounce(fn, ms) {
    var t;
    return function () { var args = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, args); }, ms); };
  }

  // ---------------------------------------------------------------- Tabs
  function switchTab(tab) {
    state.tab = tab;
    $all('[data-tab]').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-tab') === tab); });
    $all('[data-panel]').forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== tab; });
    if (window.location.hash !== '#' + tab) history.replaceState(null, '', '#' + tab);
    ({ overview: loadOverview, partners: loadPartners, users: loadUsers, audit: loadAudit })[tab]();
  }

  // ---------------------------------------------------------------- Overview
  function auditRows(logs) {
    return logs.map(function (l) {
      return el('tr', {}, [
        cell(formatDate(l.createdAt), 'muted'),
        cell(el('span', { className: 'mono', text: l.action })),
        cell(l.details),
        cell(l.actorId, 'mono muted'),
      ]);
    });
  }

  function loadOverview() {
    api('/api/admin/overview').then(function (d) {
      var pending = (d.partnersByStatus.APPLIED || 0) + (d.partnersByStatus.UNDER_REVIEW || 0);
      updatePendingBadge(pending);
      var stats = [
        ['Total users', d.totalUsers],
        ['Active users', d.activeUsers],
        ['Kitchen partners', d.totalPartners],
        ['Awaiting review', pending, pending > 0],
        ['Active kitchens', d.partnersByStatus.ACTIVE || 0],
      ];
      $('[data-stats]').replaceChildren.apply($('[data-stats]'), stats.map(function (s) {
        return el('div', { className: 'admin-stat' + (s[2] ? ' is-attention' : '') }, [
          el('p', { className: 'admin-stat-label', text: s[0] }),
          el('p', { className: 'admin-stat-value', text: s[1] }),
        ]);
      }));
      renderBreakdown($('[data-users-by-role]'), state.roles, d.usersByRole);
      renderBreakdown($('[data-partners-by-status]'), state.partnerStatuses, d.partnersByStatus, STATUS_LABELS);
      renderTable($('[data-recent-audit]'), ['When', 'Action', 'Details', 'Actor'], auditRows(d.recentAuditEvents || []), 'No activity yet.');
    }).catch(function (e) { toast(e.message, true); });
  }

  function renderBreakdown(list, keys, counts, labels) {
    list.replaceChildren.apply(list, keys.map(function (k) {
      return el('li', {}, [el('span', { text: (labels && labels[k]) || humanize(k) }), el('b', { text: counts[k] || 0 })]);
    }));
  }

  function updatePendingBadge(n) {
    var b = $('[data-pending-count]');
    b.textContent = n;
    b.hidden = !n;
  }

  // ---------------------------------------------------------------- Partners
  function loadPartners() {
    var params = new URLSearchParams();
    var q = $('[data-partner-search]').value.trim();
    var s = $('[data-partner-status]').value;
    if (q) params.set('search', q);
    if (s) params.set('status', s);
    api('/api/admin/partners?' + params.toString()).then(function (d) {
      var rows = d.partners.map(function (p) {
        return el('tr', { className: 'is-clickable', attrs: { tabindex: '0' }, on: {
          click: function () { openPartner(p.id); },
          keydown: function (e) { if (e.key === 'Enter') openPartner(p.id); },
        } }, [
          cell(el('strong', { text: p.businessName })),
          cell(p.ownerName || p.contactEmail),
          cell(p.serviceArea),
          cell(pill(p.status)),
          cell(p.documentCount + ' / 7', 'muted'),
          cell(formatDate(p.appliedAt), 'muted'),
        ]);
      });
      renderTable($('[data-partner-table]'), ['Business', 'Applicant', 'Service area', 'Status', 'Documents', 'Applied'], rows, 'No kitchen partner applications match.');
    }).catch(function (e) { toast(e.message, true); });
  }

  function openPartner(id) {
    var drawer = $('[data-drawer]');
    var body = $('[data-drawer-body]');
    body.replaceChildren(el('p', { className: 'admin-muted', text: 'Loading…' }));
    drawer.hidden = false;
    api('/api/admin/partners/' + encodeURIComponent(id)).then(function (d) { renderPartner(d.partner); })
      .catch(function (e) { body.replaceChildren(el('p', { className: 'admin-form-error', text: e.message })); });
  }

  function renderPartner(p) {
    var body = $('[data-drawer-body]');
    var dl = el('dl', { className: 'admin-dl' });
    [
      ['Status', pill(p.status)],
      ['Applicant', p.ownerName],
      ['Email', p.contactEmail],
      ['Phone', p.contactPhone],
      ['Service area', p.serviceArea],
      ['Applied', formatDate(p.appliedAt)],
      ['Last updated', formatDate(p.updatedAt)],
      ['Review notes', p.reviewNotes],
    ].forEach(function (row) {
      dl.appendChild(el('dt', { text: row[0] }));
      var dd = el('dd');
      if (row[1] instanceof Node) dd.appendChild(row[1]); else dd.textContent = row[1] || '—';
      dl.appendChild(dd);
    });

    var docs = el('ul', { className: 'admin-docs' });
    (p.documents || []).forEach(function (doc) {
      docs.appendChild(el('li', {}, [el('a', {
        attrs: { href: '/api/admin/partners/' + encodeURIComponent(p.id) + '/documents/' + encodeURIComponent(doc.id), target: '_blank', rel: 'noopener' },
      }, [el('span', { text: DOC_LABELS[doc.documentType] || humanize(doc.documentType) }), el('span', { className: 'admin-muted', text: doc.originalFileName })])]));
    });
    if (!p.documents || !p.documents.length) docs.appendChild(el('li', { className: 'admin-muted', text: 'No documents on file.' }));

    var notes = el('textarea', { attrs: { placeholder: 'Review notes (required when rejecting an application)', maxlength: '500', 'aria-label': 'Review notes' } });
    var actions = el('div', { className: 'admin-actions' });
    (p.allowedTransitions || []).forEach(function (next) {
      var isDanger = next === 'CLOSED' || next === 'SUSPENDED';
      var label = next === 'CLOSED' && p.status === 'APPLIED' ? 'Reject' : ACTION_LABELS[next] || humanize(next);
      var btn = el('button', {
        className: 'admin-btn' + (isDanger ? ' is-danger' : ' is-primary'),
        text: label,
        attrs: { type: 'button' },
        on: { click: function () {
          if (isDanger && !window.confirm(label + ' ' + p.businessName + '?')) return;
          $all('button', actions).forEach(function (b) { b.disabled = true; });
          api('/api/admin/partners/' + encodeURIComponent(p.id) + '/status', { method: 'PATCH', body: { status: next, notes: notes.value } })
            .then(function (d) {
              toast(p.businessName + ': ' + d.message);
              openPartner(p.id);
              loadPartners();
            })
            .catch(function (e) {
              toast(e.message, true);
              $all('button', actions).forEach(function (b) { b.disabled = false; });
            });
        } },
      });
      actions.appendChild(btn);
    });

    var children = [
      el('h2', { text: p.businessName, attrs: { id: 'drawer-title' } }),
      dl,
      el('h3', { text: 'Compliance documents' }),
      el('p', { className: 'admin-note', text: 'An uploaded document is not proof of validity. Check each document before approving.' }),
      docs,
    ];
    if (p.allowedTransitions && p.allowedTransitions.length) {
      children.push(el('h3', { text: 'Decision' }), notes, actions);
    } else {
      children.push(el('p', { className: 'admin-muted', text: 'This partner is closed. No further changes are possible.' }));
    }
    body.replaceChildren.apply(body, children);
  }

  // ---------------------------------------------------------------- Users
  function loadUsers() {
    var params = new URLSearchParams();
    var q = $('[data-user-search]').value.trim();
    var r = $('[data-user-role]').value;
    var s = $('[data-user-status]').value;
    if (q) params.set('search', q);
    if (r) params.set('role', r);
    if (s) params.set('status', s);
    api('/api/admin/users?' + params.toString()).then(function (d) {
      var rows = d.users.map(function (u) {
        var isMe = state.me && u.id === state.me.id;
        var select = el('select', { attrs: { 'aria-label': 'Role for ' + u.email } });
        state.roles.forEach(function (role) {
          var opt = el('option', { text: humanize(role), attrs: { value: role } });
          if (role === u.role) opt.selected = true;
          select.appendChild(opt);
        });
        select.disabled = isMe;
        select.addEventListener('change', function () {
          var next = select.value;
          if (!window.confirm('Change ' + u.email + ' to ' + humanize(next) + '? They will need to sign in again.')) {
            select.value = u.role;
            return;
          }
          api('/api/admin/users/' + encodeURIComponent(u.id) + '/role', { method: 'PATCH', body: { role: next } })
            .then(function (res) { toast(res.message); loadUsers(); })
            .catch(function (e) { toast(e.message, true); select.value = u.role; });
        });

        var toggle = el('button', {
          className: 'admin-btn' + (u.active ? ' is-danger' : ''),
          text: u.active ? 'Deactivate' : 'Activate',
          attrs: { type: 'button' },
          on: { click: function () {
            if (u.active && !window.confirm('Deactivate ' + u.email + '? They will be signed out immediately.')) return;
            toggle.disabled = true;
            api('/api/admin/users/' + encodeURIComponent(u.id) + '/status', { method: 'PATCH', body: { active: !u.active } })
              .then(function (res) { toast(res.message); loadUsers(); })
              .catch(function (e) { toast(e.message, true); toggle.disabled = false; });
          } },
        });
        toggle.disabled = isMe;

        return el('tr', {}, [
          cell(el('div', {}, [el('strong', { text: u.fullName + (isMe ? ' (you)' : '') }), el('div', { className: 'muted', text: u.email })])),
          cell(u.phoneNumber, 'muted'),
          cell(select),
          cell(pill(u.active ? 'active' : 'inactive', u.active ? 'Active' : 'Inactive')),
          cell(formatDate(u.createdAt), 'muted'),
          cell(toggle),
        ]);
      });
      renderTable($('[data-user-table]'), ['User', 'Phone', 'Role', 'Status', 'Joined', ''], rows, 'No users match.');
    }).catch(function (e) { toast(e.message, true); });
  }

  function openCreateUser() {
    var form = $('[data-create-form]');
    form.reset();
    $('[data-create-error]').hidden = true;
    $('[data-create-user]').hidden = false;
    form.elements.fullName.focus();
  }

  function submitCreateUser(e) {
    e.preventDefault();
    var form = e.target;
    var err = $('[data-create-error]');
    var payload = {
      fullName: form.elements.fullName.value,
      email: form.elements.email.value,
      phoneNumber: form.elements.phoneNumber.value,
      role: form.elements.role.value,
      password: form.elements.password.value,
    };
    var submit = $('button[type="submit"]', form);
    submit.disabled = true;
    api('/api/admin/users', { method: 'POST', body: payload })
      .then(function (d) {
        $('[data-create-user]').hidden = true;
        toast('Created ' + d.user.email + ' as ' + humanize(d.user.role) + '.');
        loadUsers();
      })
      .catch(function (e2) {
        var fe = e2.data && e2.data.fieldErrors;
        err.textContent = fe ? Object.keys(fe).map(function (k) { return fe[k]; }).join(' ') : e2.message;
        err.hidden = false;
      })
      .finally(function () { submit.disabled = false; });
  }

  // ---------------------------------------------------------------- Audit
  function loadAudit() {
    var action = $('[data-audit-action]').value.trim();
    api('/api/admin/audit-logs?limit=200' + (action ? '&action=' + encodeURIComponent(action) : ''))
      .then(function (d) {
        renderTable($('[data-audit-table]'), ['When', 'Action', 'Details', 'Actor', 'Target'],
          d.logs.map(function (l) {
            var row = auditRows([l])[0];
            row.appendChild(cell(l.targetId, 'mono muted'));
            return row;
          }), 'No audit events match.');
      })
      .catch(function (e) { toast(e.message, true); });
  }

  // ---------------------------------------------------------------- Boot
  function signOut() {
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } })
      .finally(function () { window.location.href = '/'; });
  }

  function fillSelect(select, values, labels) {
    values.forEach(function (v) { select.appendChild(el('option', { text: (labels && labels[v]) || humanize(v), attrs: { value: v } })); });
  }

  function boot() {
    fetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (d) {
        if (!d || !d.user) return showGate('Please sign in with an administrator account.');
        if (d.user.role !== 'ADMIN') return showGate('This area is for administrators only. You are signed in as ' + humanize(d.user.role) + '.');
        state.me = d.user;
        return api('/api/admin/roles').then(function (meta) {
          state.roles = meta.roles;
          state.partnerStatuses = meta.partnerStatuses;
          fillSelect($('[data-partner-status]'), meta.partnerStatuses, STATUS_LABELS);
          fillSelect($('[data-user-role]'), meta.roles);
          fillSelect($('[data-create-role]'), meta.roles.filter(function (r) { return r !== 'CUSTOMER'; }));

          $('[data-me-name]').textContent = d.user.fullName;
          $('[data-me-email]').textContent = d.user.email;
          $('[data-gate]').hidden = true;
          $('[data-app]').hidden = false;

          var initial = (window.location.hash || '').replace('#', '');
          switchTab(['overview', 'partners', 'users', 'audit'].indexOf(initial) >= 0 ? initial : 'overview');
        });
      })
      .catch(function () { showGate('Unable to reach the server. Please try again.'); });

    $all('[data-tab]').forEach(function (b) { b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); }); });
    $('[data-sign-out]').addEventListener('click', signOut);
    $('[data-partner-search]').addEventListener('input', debounce(loadPartners, 250));
    $('[data-partner-status]').addEventListener('change', loadPartners);
    $('[data-user-search]').addEventListener('input', debounce(loadUsers, 250));
    $('[data-user-role]').addEventListener('change', loadUsers);
    $('[data-user-status]').addEventListener('change', loadUsers);
    $('[data-audit-action]').addEventListener('input', debounce(loadAudit, 300));
    $('[data-open-create-user]').addEventListener('click', openCreateUser);
    $('[data-create-form]').addEventListener('submit', submitCreateUser);
    $all('[data-close-drawer]').forEach(function (b) { b.addEventListener('click', function () { $('[data-drawer]').hidden = true; }); });
    $all('[data-close-create]').forEach(function (b) { b.addEventListener('click', function () { $('[data-create-user]').hidden = true; }); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { $('[data-drawer]').hidden = true; $('[data-create-user]').hidden = true; }
    });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
