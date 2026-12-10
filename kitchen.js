/* JJKhozatech Cloud Kitchen — kitchen page (Kitchen.html), loaded after app.js and customer.js.
 * Kitchen managers: the order board and kitchen settings (app.js) plus "Menu & photos" (here). Kitchen staff use Staff.html.
 * Partner applicants (CUSTOMER accounts until approved): "My application" (here) and ordering food (customer.js).
 * Uses the helpers app.js shares on window.JJK. All server data is rendered with textContent. */
(function () {
  'use strict';

  var A = window.JJK;
  if (!A) return;
  var el = A.el, btn = A.btn, toast = A.toast, fail = A.fail, pill = A.pill, when = A.when, humanize = A.humanize, header = A.header,
    api = A.api, state = A.state, reloadWith = A.reloadWith, DOC_LABELS = A.DOC_LABELS;

  var DOC_REVIEW = { PENDING: 'Waiting for review', ACCEPTED: 'Accepted', DECLINED: 'Declined' };
  var APPLICATION_STEPS = [['APPLIED', 'Applied'], ['UNDER_REVIEW', 'Under review'], ['APPROVED', 'Approved'], ['ACTIVE', 'Live']];
  var APPLICATION_TEXT = {
    APPLIED: 'We have your application and documents. Our team will start reviewing them soon.',
    UNDER_REVIEW: 'Our team is checking your documents. This page updates by itself.',
    APPROVED: 'Approved! Sign in again to open your kitchen workspace.',
    ACTIVE: 'Your kitchen is live. Sign in again to open your kitchen workspace.',
    SUSPENDED: 'Your kitchen is suspended. Please contact the JJKhozatech team.',
    CLOSED: 'This application has been closed. Please contact the JJKhozatech team if you have questions.',
    DECLINED: 'Your application was not approved because one or more documents were declined. See the reasons below.',
  };

  function viewApplication(main) {
    var body = el('div', { className: 'ws-stack' }, [el('p', { className: 'ws-empty', text: 'Loading your application…' })]);
    main.replaceChildren(header('KITCHEN', 'My application', 'Follow your kitchen partner application from review to going live.'), body);
    return reloadWith(main, function (quiet) {
      return api('/api/me/application').then(function (d) {
        var a = d.application;
        state.me.partnerApplication.status = a.status;
        var rank = APPLICATION_STEPS.map(function (st) { return st[0]; }).indexOf(a.status);
        var ended = rank < 0;
        var steps = el('div', { className: 'ws-app-steps', attrs: { 'aria-label': 'Application progress' } }, APPLICATION_STEPS.map(function (st, i) {
          return el('div', { className: 'ws-app-step' + (!ended && i <= rank ? ' is-done' : '') + (!ended && i === rank ? ' is-current' : '') }, [
            el('span', { className: 'ws-app-dot', text: String(i + 1) }), el('span', { text: st[1] }),
          ]);
        }));
        var docs = el('ul', { className: 'ws-app-docs' }, a.documents.map(function (doc) {
          return el('li', { className: 'is-' + String(doc.reviewStatus).toLowerCase() }, [
            el('div', {}, [el('strong', { text: DOC_LABELS[doc.documentType] || humanize(doc.documentType) }), el('span', { className: 'ui-muted', text: doc.fileName })]),
            el('span', { className: 'ui-pill', text: DOC_REVIEW[doc.reviewStatus] || humanize(doc.reviewStatus), attrs: { 'data-s': doc.reviewStatus === 'ACCEPTED' ? 'ACTIVE' : doc.reviewStatus === 'DECLINED' ? 'SUSPENDED' : 'APPLIED' } }),
            doc.reviewNote ? el('p', { className: 'ws-app-note', text: 'Reason: ' + doc.reviewNote }) : null,
          ]);
        }));
        body.replaceChildren(
          el('div', { className: 'ui-card' }, [
            el('div', { className: 'ui-actions' }, [el('h2', { text: a.businessName }), pill(a.status)]),
            el('p', { className: 'ui-muted', text: (a.serviceArea ? a.serviceArea + ' · ' : '') + 'Applied ' + when(a.appliedAt) }),
            ended ? null : steps,
            el('p', { className: 'ws-app-message', text: APPLICATION_TEXT[a.status] || 'Your application is being processed.' }),
            a.reviewNotes ? el('p', { className: 'ui-note', text: 'Note from our team: ' + a.reviewNotes }) : null,
            a.status === 'APPROVED' || a.status === 'ACTIVE' ? btn('Sign in again', function () {
              return fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } }).finally(function () { location.href = '/'; });
            }, 'is-primary') : null,
          ].filter(Boolean)),
          el('div', { className: 'ui-card' }, [
            el('h2', { text: 'Your documents' }),
            el('p', { className: 'ui-muted', text: 'Each document is checked by our team. Declined documents show the reason.' }),
            a.documents.length ? docs : el('p', { className: 'ui-muted', text: 'No documents on file.' }),
          ]),
          a.status === 'APPLIED' || a.status === 'UNDER_REVIEW' ? el('p', { className: 'ws-fine', text: 'While you wait, you can still order food as a customer from the menu.' }) : ''
        );
      }).catch(quiet ? function () {} : function (e) { body.replaceChildren(el('p', { className: 'ws-empty', text: e.message })); });
    });
  }

  // ------------------------------------------------------------------ Menu & photos (kitchen managers and staff)
  // Managers turn dishes on or off for their kitchen and add a food photo for each dish. Customers see the photos
  // on the menu. Staff see the same page read-only.
  var PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  var MAX_PHOTO = 3 * 1024 * 1024;

  function viewDishes(main) {
    var body = el('div', { className: 'kd-wrap' }, [el('p', { className: 'ws-empty', text: 'Loading your menu…' })]);
    main.replaceChildren(header('KITCHEN', 'Menu & photos', 'Add the products your kitchen sells, each with a photo. Switch off anything you cannot make today.'), body);
    var data = null, kitchenId = null, term = '', filter = 'all';
    var search = A.input({ type: 'search', placeholder: 'Search dishes', 'aria-label': 'Search dishes' });
    // The toolbar stays in place between redraws so the search box keeps focus while typing.
    var summarySlot = el('div', {}), chipsSlot = el('div', { className: 'kd-filters-slot' }), gridSlot = el('div', {}), toolbar = null;
    search.addEventListener('input', function () { term = search.value.trim().toLowerCase(); draw(); });
    return Promise.all([api('/api/kitchens/mine'), api('/api/menu')]).then(function (r) {
      data = { kitchens: r[0].kitchens, menu: r[1] };
      if (!data.kitchens.length) { body.replaceChildren(el('p', { className: 'ws-empty', text: 'No kitchen is linked to your account yet. Ask your kitchen manager to add you.' })); return; }
      kitchenId = data.kitchens[0].id;
      var picker = null;
      if (data.kitchens.length > 1) {
        picker = el('select', { attrs: { 'aria-label': 'Kitchen' } }, data.kitchens.map(function (x) { return el('option', { text: x.name, attrs: { value: x.id } }); }));
        picker.addEventListener('change', function () { kitchenId = picker.value; draw(); });
      }
      toolbar = el('div', { className: 'kd-toolbar' }, [picker, search, chipsSlot].filter(Boolean));
      body.replaceChildren(summarySlot, toolbar, gridSlot);
      draw();
    }).catch(function (e) { body.replaceChildren(el('p', { className: 'ws-empty', text: e.message })); });

    function kitchen() { return data.kitchens.filter(function (k) { return k.id === kitchenId; })[0]; }

    function draw() {
      var k = kitchen();
      var cats = {};
      data.menu.categories.forEach(function (c) { cats[c.id] = c; });
      var dishes = data.menu.items.filter(function (i) { return i.isPublished; });
      var withPhoto = dishes.filter(function (i) { return k.itemPhotos[i.id]; }).length;
      var off = dishes.filter(function (i) { return k.unavailableItemIds.indexOf(i.id) >= 0; }).length;
      var shown = dishes.filter(function (i) {
        if (filter === 'nophoto' && k.itemPhotos[i.id]) return false;
        if (filter === 'off' && k.unavailableItemIds.indexOf(i.id) < 0) return false;
        var cat = cats[i.categoryId];
        return !term || (i.name + ' ' + (i.description || '') + ' ' + (cat ? cat.name : '')).toLowerCase().indexOf(term) >= 0;
      });

      var chips = el('div', { className: 'kd-filters', attrs: { role: 'group', 'aria-label': 'Show' } }, [
        ['all', 'All dishes', dishes.length], ['nophoto', 'Need a photo', dishes.length - withPhoto], ['off', 'Switched off', off],
      ].map(function (f) {
        return el('button', { className: 'kd-chip' + (filter === f[0] ? ' is-on' : ''), attrs: { type: 'button', 'aria-pressed': String(filter === f[0]) },
          on: { click: function () { filter = f[0]; draw(); } } }, [el('span', { text: f[1] }), el('b', { text: String(f[2]) })]);
      }));
      var pct = dishes.length ? Math.round(withPhoto / dishes.length * 100) : 0;
      var meterFill = el('span', {});
      meterFill.style.width = pct + '%';
      var summary = el('div', { className: 'kd-summary' }, [
        el('div', {}, [
          el('strong', { text: withPhoto + ' of ' + dishes.length + ' dishes have a photo' }),
          el('span', { className: 'ui-muted', text: k.canManage ? (withPhoto < dishes.length ? 'Dishes with photos are easier for customers to choose.' : 'Every dish has a photo. Nice work!') : 'Only the kitchen manager can change photos and availability.' }),
        ]),
        el('div', { className: 'kd-meter', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': 'Dishes with a photo' } }, [meterFill]),
      ]);
      var grid = shown.length
        ? el('div', { className: 'kd-grid' }, shown.map(function (i) { return dishCard(k, i, cats[i.categoryId]); }))
        : el('p', { className: 'ws-empty', text: term ? 'No dishes match "' + search.value.trim() + '".' : filter === 'nophoto' ? 'Every dish has a photo.' : filter === 'off' ? 'All dishes are switched on.' : 'The menu has no dishes yet.' });
      summarySlot.replaceChildren(bannerCard(k), productsCard(k), el('div', { className: 'kd-brand-head' }, [
        el('h2', { text: 'Brand dishes' }),
        el('p', { className: 'ui-muted', text: 'Dishes on the JJKhozatech menu that every kitchen can cook. Add your own photo and switch off the ones you do not make.' }),
      ]), summary);
      chipsSlot.replaceChildren(chips);
      gridSlot.replaceChildren(grid);
    }

    function dishCard(k, i, cat) {
      var url = k.itemPhotos[i.id];
      var on = k.unavailableItemIds.indexOf(i.id) < 0;
      var frame = el('div', { className: 'kd-photo' + (url ? '' : ' is-empty') }, url
        ? [el('img', { attrs: { src: url, alt: i.name, loading: 'lazy' } })]
        : [el('span', { className: 'kd-photo-icon', attrs: { 'aria-hidden': 'true' }, text: '📷' }), el('span', { text: 'No photo yet' })]);
      var file = el('input', { attrs: { type: 'file', accept: PHOTO_TYPES.join(','), hidden: '' } });
      file.addEventListener('change', function () { if (file.files[0]) upload(k, i, file.files[0], frame); file.value = ''; });

      var toggle = el('input', { attrs: { type: 'checkbox', role: 'switch', 'aria-label': i.name + ' available' } });
      toggle.checked = on;
      toggle.disabled = !k.canManage;
      toggle.addEventListener('change', function () {
        var want = toggle.checked;
        toggle.disabled = true;
        api('/api/kitchens/' + k.id + '/menu/' + i.id, { method: 'PUT', body: { available: want } }).then(function () {
          var at = k.unavailableItemIds.indexOf(i.id);
          if (want && at >= 0) k.unavailableItemIds.splice(at, 1);
          if (!want && at < 0) k.unavailableItemIds.push(i.id);
          toast(i.name + (want ? ' is back on the menu.' : ' is switched off. Orders for it go to another kitchen.'));
          draw();
        }).catch(function (e) { toggle.checked = !want; toggle.disabled = false; fail(e); });
      });

      var actions = k.canManage ? el('div', { className: 'kd-actions' }, [
        btn(url ? 'Change photo' : 'Add photo', function () { file.click(); }, url ? '' : 'is-primary'),
        url ? btn('Remove', function () {
          if (!window.confirm('Remove the photo of ' + i.name + '?')) return;
          return api('/api/kitchens/' + k.id + '/menu/' + i.id + '/photo', { method: 'DELETE' }).then(function () {
            delete k.itemPhotos[i.id]; toast('Photo removed.'); draw();
          }).catch(fail);
        }, 'is-danger') : null,
        file,
      ].filter(Boolean)) : null;

      return el('article', { className: 'kd-card' + (on ? '' : ' is-off') }, [
        frame,
        el('div', { className: 'kd-body' }, [
          el('span', { className: 'kd-cat', text: cat ? cat.name : 'Menu' }),
          el('h3', { text: i.name }),
          i.description ? el('p', { className: 'kd-desc', text: i.description }) : null,
          el('div', { className: 'kd-row' }, [
            el('span', { className: 'ws-price', text: A.money(i.priceCents) }),
            el('label', { className: 'kd-switch' }, [toggle, el('span', { className: 'kd-switch-track', attrs: { 'aria-hidden': 'true' } }), el('span', { text: on ? 'On today' : 'Off today' })]),
          ]),
          i.isAvailable === false ? el('p', { className: 'kd-note', text: 'Switched off for all kitchens by operations.' }) : null,
          actions,
        ].filter(Boolean)),
      ]);
    }

    function upload(k, i, f, frame) {
      if (PHOTO_TYPES.indexOf(f.type) < 0) return toast('Choose a JPG, PNG or WebP photo.', true);
      if (f.size > MAX_PHOTO) return toast('That photo is ' + (f.size / 1048576).toFixed(1) + ' MB. Use one that is 3 MB or smaller.', true);
      // Show the chosen photo straight away while it uploads.
      var local = URL.createObjectURL(f);
      frame.className = 'kd-photo is-uploading';
      frame.replaceChildren(el('img', { attrs: { src: local, alt: i.name } }), el('span', { className: 'kd-uploading', text: 'Uploading…' }));
      var form = new FormData();
      form.append('photo', f);
      return api('/api/kitchens/' + k.id + '/menu/' + i.id + '/photo', { method: 'PUT', form: form }).then(function (d) {
        k.itemPhotos[i.id] = d.photoUrl;
        toast('Photo saved. Customers now see it on the menu.');
      }).catch(fail).then(function () { URL.revokeObjectURL(local); draw(); });
    }


    // ---------------------------------------------------------------- Your products (the kitchen's own)
    function productsCard(k) {
      var products = k.products || [];
      var grid = products.length
        ? el('div', { className: 'kd-grid' }, products.map(function (p) { return productCard(k, p); }))
        : el('div', { className: 'kd-empty-products' }, [
          el('span', { className: 'kd-photo-icon', attrs: { 'aria-hidden': 'true' }, text: '🍽️' }),
          el('strong', { text: 'No products yet' }),
          el('span', { className: 'ui-muted', text: k.canManage ? 'Add the first product your kitchen sells. You need a name, a price and a photo.' : 'Your kitchen manager adds the products.' }),
        ]);
      return el('section', { className: 'ui-card kd-products' }, [
        el('div', { className: 'kd-products-head' }, [
          el('div', {}, [
            el('h2', {}, [el('span', { text: 'Your products ' }), el('span', { className: 'kd-count', text: String(products.length) })]),
            el('p', { className: 'ui-muted', text: 'What your kitchen sells. Every product has a photo, and customers see them first on your menu.' }),
          ]),
          k.canManage ? btn('+ Add a product', function () { openProductForm(k, null); }, 'is-primary') : null,
        ].filter(Boolean)),
        grid,
      ]);
    }

    function productCard(k, p) {
      var cat = data.menu.categories.filter(function (c) { return c.id === p.categoryId; })[0];
      var frame = el('div', { className: 'kd-photo' }, [el('img', { attrs: { src: p.photoUrl, alt: p.name, loading: 'lazy' } })]);
      var toggle = el('input', { attrs: { type: 'checkbox', role: 'switch', 'aria-label': p.name + ' available' } });
      toggle.checked = p.onToday;
      toggle.disabled = !k.canManage;
      toggle.addEventListener('change', function () {
        var want = toggle.checked;
        toggle.disabled = true;
        api('/api/kitchens/' + k.id + '/menu/' + p.id, { method: 'PUT', body: { available: want } }).then(function () {
          p.onToday = want;
          toast(p.name + (want ? ' is back on your menu.' : ' is switched off for today.'));
          draw();
        }).catch(function (e) { toggle.checked = !want; toggle.disabled = false; fail(e); });
      });
      var file = el('input', { attrs: { type: 'file', accept: PHOTO_TYPES.join(','), hidden: '' } });
      file.addEventListener('change', function () {
        var chosen = file.files[0];
        file.value = '';
        if (!chosen || !photoOk(chosen)) return;
        frame.className = 'kd-photo is-uploading';
        var local = URL.createObjectURL(chosen);
        frame.replaceChildren(el('img', { attrs: { src: local, alt: p.name } }), el('span', { className: 'kd-uploading', text: 'Uploading…' }));
        var form = new FormData();
        form.append('photo', chosen);
        api('/api/kitchens/' + k.id + '/menu/' + p.id + '/photo', { method: 'PUT', form: form })
          .then(function (d) { p.photoUrl = d.photoUrl; toast('Photo saved.'); })
          .catch(fail).then(function () { URL.revokeObjectURL(local); draw(); });
      });
      var actions = k.canManage ? el('div', { className: 'kd-actions' }, [
        btn('Edit', function () { openProductForm(k, p); }),
        btn('Change photo', function () { file.click(); }),
        btn('Remove', function () {
          if (!window.confirm('Remove ' + p.name + ' from your menu? Customers will no longer see it.')) return;
          return api('/api/kitchens/' + k.id + '/products/' + p.id, { method: 'DELETE' }).then(function () {
            k.products = k.products.filter(function (x) { return x.id !== p.id; });
            toast(p.name + ' removed from your menu.');
            draw();
          }).catch(fail);
        }, 'is-danger'),
        file,
      ]) : null;
      return el('article', { className: 'kd-card is-own' + (p.onToday ? '' : ' is-off') }, [
        frame,
        el('div', { className: 'kd-body' }, [
          el('span', { className: 'kd-cat', text: cat ? cat.name : 'Menu' }),
          el('h3', { text: p.name }),
          p.description ? el('p', { className: 'kd-desc', text: p.description }) : null,
          p.allergens ? el('p', { className: 'kd-allergens', text: 'Allergens: ' + p.allergens }) : null,
          el('div', { className: 'kd-row' }, [
            el('span', { className: 'ws-price', text: A.money(p.priceCents) }),
            el('label', { className: 'kd-switch' }, [toggle, el('span', { className: 'kd-switch-track', attrs: { 'aria-hidden': 'true' } }), el('span', { text: p.onToday ? 'On today' : 'Off today' })]),
          ]),
          actions,
        ].filter(Boolean)),
      ]);
    }

    function photoOk(f) {
      if (PHOTO_TYPES.indexOf(f.type) < 0) { toast('Choose a JPG, PNG or WebP photo.', true); return false; }
      if (f.size > MAX_PHOTO) { toast('That photo is ' + (f.size / 1048576).toFixed(1) + ' MB. Use one that is 3 MB or smaller.', true); return false; }
      return true;
    }

    // Add or edit a product in the side panel. A new product needs a photo.
    function openProductForm(k, p) {
      var cats = data.menu.categories.filter(function (c) { return c.isActive !== false; });
      var photoFile = null;
      var preview = el('div', { className: 'kd-photo kd-form-photo' + (p ? '' : ' is-empty') }, p
        ? [el('img', { attrs: { src: p.photoUrl, alt: '' } })]
        : [el('span', { className: 'kd-photo-icon', attrs: { 'aria-hidden': 'true' }, text: '📷' }), el('span', { text: 'Add a photo of this product' })]);
      var file = el('input', { attrs: { type: 'file', accept: PHOTO_TYPES.join(','), hidden: '' } });
      var pickBtn = btn(p ? 'Change photo' : 'Choose photo', function () { file.click(); }, p ? '' : 'is-primary');
      file.addEventListener('change', function () {
        var chosen = file.files[0];
        file.value = '';
        if (!chosen || !photoOk(chosen)) return;
        photoFile = chosen;
        preview.className = 'kd-photo kd-form-photo';
        preview.replaceChildren(el('img', { attrs: { src: URL.createObjectURL(chosen), alt: '' } }));
        pickBtn.textContent = 'Change photo';
        errors.photo.textContent = '';
      });
      var name = A.input({ maxlength: '80', placeholder: 'e.g. Chicken Mayo Kota', value: p ? p.name : '' });
      var category = A.select([['', 'Choose a category']].concat(cats.map(function (c) { return [c.id, c.name]; })), p ? p.categoryId : '');
      var price = A.input({ type: 'number', min: '0.01', max: '10000', step: '0.01', inputmode: 'decimal', placeholder: 'e.g. 65.00', value: p ? (p.priceCents / 100).toFixed(2) : '' });
      var desc = A.textarea({ maxlength: '300', rows: '3', placeholder: 'What is in it? e.g. Quarter loaf, chips, polony, cheese and egg' });
      desc.value = p && p.description ? p.description : '';
      var allergens = A.input({ maxlength: '200', placeholder: 'Optional, e.g. gluten, egg, dairy', value: p && p.allergens ? p.allergens : '' });
      var errors = {};
      ['photo', 'name', 'categoryId', 'priceCents'].forEach(function (key) { errors[key] = el('span', { className: 'kd-field-error', attrs: { role: 'alert' } }); });

      // A message goes away as soon as that field is filled in.
      [[name, 'name', 'input'], [category, 'categoryId', 'change'], [price, 'priceCents', 'input']].forEach(function (f) {
        f[0].addEventListener(f[2], function () { errors[f[1]].textContent = ''; });
      });
      function showErrors(fe) {
        Object.keys(errors).forEach(function (key) { errors[key].textContent = (fe && fe[key]) || ''; });
      }
      function save() {
        var fe = {};
        var cents = Math.round(parseFloat(price.value) * 100);
        if (!p && !photoFile) fe.photo = 'Add a photo of the product.';
        if (name.value.trim().length < 2) fe.name = 'Give the product a name.';
        if (!category.value) fe.categoryId = 'Choose a category.';
        if (!(cents > 0 && cents <= 1000000)) fe.priceCents = 'Enter a price, e.g. 65.00.';
        showErrors(fe);
        if (Object.keys(fe).length) { toast('Please check the highlighted fields.', true); return; }
        var fields = { name: name.value.trim(), categoryId: category.value, priceCents: cents, description: desc.value.trim(), allergens: allergens.value.trim() };
        var done;
        if (!p) {
          var form = new FormData();
          Object.keys(fields).forEach(function (key) { form.append(key, String(fields[key])); });
          form.append('photo', photoFile);
          done = api('/api/kitchens/' + k.id + '/products', { method: 'POST', form: form })
            .then(function () { toast(fields.name + ' is on your menu.'); });
        } else {
          done = api('/api/kitchens/' + k.id + '/products/' + p.id, { method: 'PATCH', body: fields }).then(function () {
            if (!photoFile) return;
            var form = new FormData();
            form.append('photo', photoFile);
            return api('/api/kitchens/' + k.id + '/menu/' + p.id + '/photo', { method: 'PUT', form: form });
          }).then(function () { toast(fields.name + ' saved.'); });
        }
        return done.then(function () { A.closeDrawer(); }).catch(function (e) { showErrors(e.fieldErrors); fail(e); });
      }

      state.drawerOrderId = null;
      A.$('[data-drawer-body]').replaceChildren(
        el('h2', { text: p ? 'Edit ' + p.name : 'Add a product', attrs: { id: 'drawer-title' } }),
        el('p', { className: 'ui-muted', text: p ? 'Changes show on your menu straight away.' : 'Something your kitchen sells. Customers see it on your menu with its photo.' }),
        el('div', { className: 'kd-form' }, [
          el('div', { className: 'ws-field' }, [el('span', { text: 'Photo' }), preview, el('div', { className: 'kd-actions' }, [pickBtn, file]),
            el('span', { className: 'ui-muted kd-hint', text: 'A clear photo of the real product. JPG, PNG or WebP, up to 3 MB.' }), errors.photo]),
          el('label', { className: 'ws-field' }, [el('span', { text: 'Product name' }), name, errors.name]),
          el('label', { className: 'ws-field' }, [el('span', { text: 'Category' }), category, errors.categoryId]),
          el('label', { className: 'ws-field' }, [el('span', { text: 'Price (R)' }), price, errors.priceCents]),
          el('label', { className: 'ws-field' }, [el('span', { text: 'Description' }), desc]),
          el('label', { className: 'ws-field' }, [el('span', { text: 'Allergens' }), allergens]),
          btn(p ? 'Save changes' : 'Add to my menu', save, 'is-primary'),
        ])
      );
      A.$('[data-drawer]').hidden = false;
      (p ? name : pickBtn).focus();
    }

    function bannerCard(k) {
  var url = k.bannerUrl;
  var frame = el('div', { className: 'kd-banner' + (url ? '' : ' is-empty') }, url
    ? [el('img', { attrs: { src: url, alt: k.name + ' banner' } })]
    : [el('span', { text: 'No kitchen banner yet' })]);
  var file = el('input', { attrs: { type: 'file', accept: PHOTO_TYPES.join(','), hidden: '' } });
  file.addEventListener('change', function () { if (file.files[0]) uploadBanner(k, file.files[0]); file.value = ''; });
  var actions = k.canManage ? el('div', { className: 'kd-actions' }, [
    btn(url ? 'Change banner' : 'Add banner', function () { file.click(); }, url ? '' : 'is-primary'),
    url ? btn('Remove', function () {
      if (!window.confirm('Remove your kitchen banner?')) return;
      return api('/api/kitchens/' + k.id + '/banner', { method: 'DELETE' }).then(function () {
        k.bannerUrl = null; toast('Banner removed.'); draw();
      }).catch(fail);
    }, 'is-danger') : null,
    file,
  ].filter(Boolean)) : null;
  return el('div', { className: 'ui-card kd-banner-card' }, [
    el('h2', { text: 'Kitchen banner' }),
    el('p', { className: 'ui-muted', text: 'Customers see this on the kitchen list before they open your menu. A wide landscape photo works best.' }),
    frame,
    actions,
  ].filter(Boolean));
}

function uploadBanner(k, f) {
  if (PHOTO_TYPES.indexOf(f.type) < 0) return toast('Choose a JPG, PNG or WebP image.', true);
  if (f.size > MAX_PHOTO) return toast('That image is ' + (f.size / 1048576).toFixed(1) + ' MB. Use one that is 3 MB or smaller.', true);
  var form = new FormData();
  form.append('photo', f);
  toast('Uploading banner…');
  return api('/api/kitchens/' + k.id + '/banner', { method: 'PUT', form: form }).then(function (d) {
    k.bannerUrl = d.bannerUrl;
    toast('Banner saved. Customers now see it.');
    draw();
  }).catch(fail);
}
  }

  A.VIEWS.application = { label: 'My application', render: viewApplication, poll: true };
  A.VIEWS.dishes = { label: 'Menu & photos', render: viewDishes };
})();
