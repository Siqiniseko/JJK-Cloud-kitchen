
document.addEventListener('DOMContentLoaded', function () {
    const navLinks = document.querySelectorAll('.nav-link');
    const sections = document.querySelectorAll('.dashboard-section');

    // Dashboard navigation
    function showSection(sectionId) {
        sections.forEach(function (section) {
            section.style.display =
                section.id === sectionId ? 'block' : 'none';
        });

        navLinks.forEach(function (link) {
            link.classList.toggle(
                'active',
                link.getAttribute('href') === '#' + sectionId
            );
        });
    }

    navLinks.forEach(function (link) {
        link.addEventListener('click', function (event) {
            event.preventDefault();

            const sectionId = link.getAttribute('href').substring(1);
            showSection(sectionId);
        });
    });

    showSection('dashboard');

        // Links inside the pages ("View all", "Review") switch sections just like the sidebar does.
    document.addEventListener('click', function (event) {
        const link = event.target.closest('a.view-all');
        if (!link) return;

        event.preventDefault();
        showSection(link.getAttribute('href').substring(1));
    });

    // Safely display database values in HTML
    function escapeHTML(value) {
        return String(value ?? '').replace(/[&<>"']/g, function (char) {
            return {
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            }[char];
        });
    }

    // Format application dates
    function formatDate(date) {
        if (!date) return 'N/A';

        const parsedDate = new Date(date);

        if (Number.isNaN(parsedDate.getTime())) return 'N/A';

        return parsedDate.toLocaleDateString('en-ZA');
    }

    // Load kitchen applications from the backend
    async function loadApplications() {
        const table = document.getElementById('applicationsTable');

        if (!table) return;

        table.innerHTML = `
            <tr>
                <td colspan="7" class="empty-state">
                    Loading applications...
                </td>
            </tr>
        `;

        try {
            const response = await fetch('/api/admin/applications', {
                method: 'GET',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json'
                }
            });

            if (!response.ok) {
                throw new Error(
                    response.status === 401 || response.status === 403
                        ? 'You are not authorised to view these applications.'
                        : 'Unable to load kitchen applications.'
                );
            }

            const result = await response.json();
            const applications = result.applications || [];

            // Pending = still waiting for a final verdict. Updates the sidebar badge and the dashboard card.
            const pendingTotal = applications.filter(function (application) {
                return ['APPLIED', 'UNDER_REVIEW'].indexOf(application.status) !== -1;
            }).length;

            ['pendingCount', 'pendingApplications'].forEach(function (id) {
                const element = document.getElementById(id);
                if (element) element.textContent = pendingTotal;
            });

            // Kitchen Management: partners that have been approved.
            const kitchensTable = document.getElementById('kitchensTable');

            if (kitchensTable) {
                const registeredKitchens = applications.filter(function (application) {
                    return ['APPROVED', 'ACTIVE', 'SUSPENDED'].indexOf(application.status) !== -1;
                });

                kitchensTable.innerHTML = registeredKitchens.length
                    ? registeredKitchens.map(function (application) {
                        const owner = Array.isArray(application.users)
                            ? application.users[0]
                            : application.users;
                        const kitchen = Array.isArray(application.kitchens)
                            ? application.kitchens[0]
                            : null;

                        const kitchenButton = application.status === 'ACTIVE'
                            ? `<button type="button" class="row-btn row-btn-danger" data-kitchen-action="SUSPENDED" data-app="${escapeHTML(application.id)}">Suspend</button>`
                            : `<button type="button" class="row-btn row-btn-success" data-kitchen-action="ACTIVE" data-app="${escapeHTML(application.id)}">${application.status === 'SUSPENDED' ? 'Reactivate' : 'Go live'}</button>`;

                        return `
                            <tr>
                                <td>${escapeHTML(application.business_name)}</td>
                                <td>${escapeHTML(owner?.full_name || 'N/A')}</td>
                                <td>${escapeHTML(kitchen?.service_area || 'N/A')}</td>
                                <td>${escapeHTML(application.contact_email || owner?.email || 'N/A')}</td>
                                <td>${escapeHTML(application.contact_phone || 'N/A')}</td>
                                <td><span class="doc-status doc-status-${escapeHTML(application.status.toLowerCase())}">${escapeHTML(application.status)}</span></td>
                                <td><div class="row-actions">${kitchenButton}</div></td>
                            </tr>
                        `;
                    }).join('')
                    : `
                        <tr>
                            <td colspan="7" class="empty-state">
                                No registered kitchens yet. Approved applications will appear here.
                            </td>
                        </tr>
                    `;
            }

            if (applications.length === 0) {
                table.innerHTML = `
                    <tr>
                        <td colspan="7" class="empty-state">
                            No kitchen applications found.
                        </td>
                    </tr>
                `;
                return;
            }

                        // Dashboard: the 5 most recent applications (the server already sorts newest first).
            const recentTable = document.getElementById('recentApplications');

            if (recentTable) {
                recentTable.innerHTML = applications.slice(0, 5).map(function (application) {
                    const applicant = Array.isArray(application.users)
                        ? application.users[0]
                        : application.users;

                    return `
                        <tr>
                            <td>${escapeHTML(application.business_name)}</td>
                            <td>${escapeHTML(applicant?.full_name || 'N/A')}</td>
                            <td>${escapeHTML(formatDate(application.created_at))}</td>
                            <td>${escapeHTML(application.status)}</td>
                            <td><a href="#applications" class="view-all">Review</a></td>
                        </tr>
                    `;
                }).join('');
            }

            table.innerHTML = applications.map(function (application) {
                const applicant = Array.isArray(application.users)
                    ? application.users[0]
                    : application.users;

                const documents = application.kitchen_partner_documents || [];

                const applicantName = applicant?.full_name || 'N/A';
                const email =
                    application.contact_email ||
                    applicant?.email ||
                    'N/A';

                const phone = application.contact_phone || 'N/A';

                // Each document opens in a new tab through the management API, which checks the
                // signed-in user's role and records the view in the audit log.
                // Applications can be reviewed until a final verdict is given.
                const isFinal = ['APPLIED', 'UNDER_REVIEW'].indexOf(application.status) === -1;
                const pendingCount = documents.filter(function (d) {
                    return (d.review_status || 'PENDING') === 'PENDING';
                }).length;

                const documentNames = documents.length
                    ? documents.map(function (doc) {
                        const href = '/api/management/partners/' +
                            encodeURIComponent(application.id) +
                            '/documents/' +
                            encodeURIComponent(doc.id);
                        const reviewStatus = doc.review_status || 'PENDING';
                        const actions = isFinal ? '' : `
                            <button type="button" class="accept-btn" data-action="accept"
                                data-app="${escapeHTML(application.id)}"
                                data-doc="${escapeHTML(doc.id)}">Accept</button>
                            <button type="button" class="decline-btn" data-action="decline"
                                data-app="${escapeHTML(application.id)}"
                                data-doc="${escapeHTML(doc.id)}">Decline</button>
                        `;
                        const note = reviewStatus === 'DECLINED' && doc.review_note
                            ? `<div class="document-note">Reason: ${escapeHTML(doc.review_note)}</div>`
                            : '';
                        return `
                            <div class="document-item">
                                <span class="document-name">${escapeHTML(doc.original_file_name)}</span>
                                <span class="doc-status doc-status-${escapeHTML(reviewStatus.toLowerCase())}">${escapeHTML(reviewStatus)}</span>
                                <a
                                    class="view-document-btn"
                                    href="${escapeHTML(href)}"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    View
                                </a>
                                ${actions}
                                ${note}
                            </div>
                        `;
                    }).join('')
                    : 'No documents uploaded';

                const verdictButton = isFinal || documents.length === 0 ? '' : `
                    <button type="button" class="verdict-btn" data-action="verdict"
                        data-app="${escapeHTML(application.id)}"
                        ${pendingCount > 0 ? 'disabled title="Review every document first"' : ''}>
                        Final verdict
                    </button>
                `;
                const statusNote = application.status === 'DECLINED' && application.review_notes
                    ? `<div class="document-note">${escapeHTML(application.review_notes)}</div>`
                    : '';

                return `
                    <tr>
                        <td>${escapeHTML(application.business_name)}</td>
                        <td>${escapeHTML(applicantName)}</td>
                        <td>${escapeHTML(email)}</td>
                        <td>${escapeHTML(phone)}</td>
                        <td>${escapeHTML(formatDate(application.created_at))}</td>
                        <td>${escapeHTML(application.status)}${statusNote}<div>${verdictButton}</div></td>
                        <td>${documentNames}</td>
                    </tr>
                `;
            }).join('');

        } catch (error) {
            console.error('Applications loading error:', error);

            table.innerHTML = `
                <tr>
                    <td colspan="7" class="empty-state">
                        ${escapeHTML(error.message)}
                    </td>
                </tr>
            `;
        }
    }

    // Accept / decline a document, or give the final verdict. One listener on the table, so it
    // keeps working after the table is redrawn.
    async function sendJSON(url, method, body) {
        const response = await fetch(url, {
            method: method,
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-Requested-With': 'fetch'
            },
            body: JSON.stringify(body || {})
        });
        const data = await response.json().catch(function () { return {}; });
        if (!response.ok) throw new Error(data.error || 'Something went wrong.');
        return data;
    }

    const applicationsTable = document.getElementById('applicationsTable');

    if (applicationsTable) {
        applicationsTable.addEventListener('click', async function (event) {
            const button = event.target.closest('[data-action]');
            if (!button || button.disabled) return;

            const action = button.dataset.action;
            const base = '/api/management/partners/' + encodeURIComponent(button.dataset.app);
            const docUrl = base + '/documents/' + encodeURIComponent(button.dataset.doc || '');

            try {
                if (action === 'accept') {
                    await sendJSON(docUrl, 'PATCH', { decision: 'ACCEPTED' });
                } else if (action === 'decline') {
                    const note = window.prompt('Why is this document declined? The kitchen will see this reason.');
                    if (!note || !note.trim()) return;
                    await sendJSON(docUrl, 'PATCH', { decision: 'DECLINED', note: note.trim() });
                } else if (action === 'verdict') {
                    const ok = window.confirm(
                        'Submit the final verdict?\n\nIf any document is declined, the whole application is declined. This cannot be undone here.'
                    );
                    if (!ok) return;
                    const result = await sendJSON(base + '/verdict', 'POST');
                    window.alert(result.message);
                }
                loadApplications();
            } catch (error) {
                window.alert(error.message);
            }
        });
    }

    const kitchensTable = document.getElementById('kitchensTable');

if (kitchensTable) {
    kitchensTable.addEventListener('click', async function (event) {
        const button = event.target.closest('[data-kitchen-action]');
        if (!button || button.disabled) return;

        const status = button.dataset.kitchenAction;
        const question = status === 'ACTIVE'
            ? 'Make this kitchen live? Customers will be able to see it and order from it.'
            : 'Suspend this kitchen? Customers will no longer see it.';
        if (!window.confirm(question)) return;

        button.disabled = true;
        try {
            await sendJSON(
                '/api/management/partners/' + encodeURIComponent(button.dataset.app) + '/status',
                'PATCH',
                { status: status }
            );
            loadApplications();
        } catch (error) {
            window.alert(error.message);
            button.disabled = false;
        }
    });
}

        // Sign out: the server revokes the session and clears the cookie, then we return to the sign-in page.
    const signOutBtn = document.getElementById('signOutBtn');

    if (signOutBtn) {
        signOutBtn.addEventListener('click', async function () {
            signOutBtn.disabled = true;

            try {
                await fetch('/api/auth/logout', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'X-Requested-With': 'fetch'
                    }
                });
            } catch (error) {
                console.error('Sign out error:', error);
            }

            window.location.href = '/';
        });
    }

        // Dashboard cards: customers, kitchens, orders and pending applications.
    async function loadStats() {
        try {
            const response = await fetch('/api/admin/stats', {
                method: 'GET',
                credentials: 'same-origin',
                headers: { Accept: 'application/json' }
            });

            if (!response.ok) throw new Error('Unable to load statistics.');

            const result = await response.json();
            const stats = result.stats || {};

            const values = {
                totalCustomers: stats.customers,
                totalKitchens: stats.kitchens,
                totalOrders: stats.orders,
                pendingApplications: stats.pendingApplications,
                pendingCount: stats.pendingApplications
            };

            Object.keys(values).forEach(function (id) {
                const element = document.getElementById(id);
                if (element) element.textContent = values[id] ?? 0;
            });
        } catch (error) {
            console.error('Dashboard stats error:', error);
        }
    }

    loadStats();

    // ---- Customers page -------------------------------------------------------
    let allCustomers = [];

    function formatMoney(cents) {
        return 'R ' + ((Number(cents) || 0) / 100).toLocaleString('en-ZA', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    }

    function setText(id, value) {
        const element = document.getElementById(id);
        if (element) element.textContent = value;
    }

    function customerSummary() {
        const now = new Date();
        const active = allCustomers.filter(function (c) { return c.active; }).length;
        const newThisMonth = allCustomers.filter(function (c) {
            const joined = new Date(c.createdAt);
            return joined.getFullYear() === now.getFullYear() && joined.getMonth() === now.getMonth();
        }).length;

        setText('customerTotalCount', allCustomers.length);
        setText('customerActiveCount', active);
        setText('customerInactiveCount', allCustomers.length - active);
        setText('customerNewCount', newThisMonth);
        setText('totalCustomers', allCustomers.length);
    }

    const customerSorts = {
        newest: function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); },
        oldest: function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)); },
        name: function (a, b) { return String(a.fullName).localeCompare(String(b.fullName)); },
        orders: function (a, b) { return (b.orderCount || 0) - (a.orderCount || 0); },
        spent: function (a, b) { return (b.totalSpentCents || 0) - (a.totalSpentCents || 0); }
    };

    function renderCustomers() {
        const table = document.getElementById('customersTable');
        if (!table) return;

        const term = (document.getElementById('customerSearch')?.value || '').trim().toLowerCase();
        const status = document.getElementById('customerStatusFilter')?.value || 'all';
        const sort = document.getElementById('customerSort')?.value || 'newest';

        const visible = allCustomers.filter(function (customer) {
            if (status === 'active' && !customer.active) return false;
            if (status === 'inactive' && customer.active) return false;
            return !term || [customer.fullName, customer.email, customer.phoneNumber]
                .join(' ')
                .toLowerCase()
                .indexOf(term) !== -1;
        }).sort(customerSorts[sort] || customerSorts.newest);

        setText(
            'customerCountNote',
            allCustomers.length ? 'Showing ' + visible.length + ' of ' + allCustomers.length + ' customers' : ''
        );

        if (visible.length === 0) {
            table.innerHTML = `
                <tr>
                    <td colspan="8" class="empty-state">
                        ${allCustomers.length ? 'No customers match your filters.' : 'No customers have registered yet.'}
                    </td>
                </tr>
            `;
            return;
        }

        table.innerHTML = visible.map(function (customer) {
            const id = escapeHTML(customer.id);
            const toggle = customer.active
                ? `<button type="button" class="row-btn row-btn-danger" data-customer-action="deactivate" data-id="${id}">Deactivate</button>`
                : `<button type="button" class="row-btn row-btn-success" data-customer-action="activate" data-id="${id}">Activate</button>`;

            return `
                <tr>
                    <td>${escapeHTML(customer.fullName)}</td>
                    <td>${escapeHTML(customer.email)}</td>
                    <td>${escapeHTML(customer.phoneNumber || 'N/A')}</td>
                    <td>${escapeHTML(formatDate(customer.createdAt))}</td>
                    <td>${escapeHTML(customer.orderCount || 0)}</td>
                    <td>${escapeHTML(formatMoney(customer.totalSpentCents))}</td>
                    <td><span class="doc-status doc-status-${customer.active ? 'active' : 'inactive'}">${customer.active ? 'ACTIVE' : 'INACTIVE'}</span></td>
                    <td>
                        <div class="row-actions">
                            <button type="button" class="row-btn" data-customer-action="view" data-id="${id}">View</button>
                            ${toggle}
                        </div>
                    </td>
                </tr>
            `;
        }).join('');
    }

    async function loadCustomers() {
        const table = document.getElementById('customersTable');
        if (!table) return;

        const refreshBtn = document.getElementById('customerRefresh');
        if (refreshBtn) refreshBtn.disabled = true;

        try {
            const response = await fetch('/api/admin/customers', {
                method: 'GET',
                credentials: 'same-origin',
                headers: { Accept: 'application/json' }
            });

            if (!response.ok) {
                throw new Error(
                    response.status === 401 || response.status === 403
                        ? 'You are not authorised to view customers.'
                        : 'Unable to load customers.'
                );
            }

            const result = await response.json();
            allCustomers = result.customers || [];
            customerSummary();
            renderCustomers();
        } catch (error) {
            console.error('Customers loading error:', error);
            table.innerHTML = `
                <tr>
                    <td colspan="8" class="empty-state">${escapeHTML(error.message)}</td>
                </tr>
            `;
        } finally {
            if (refreshBtn) refreshBtn.disabled = false;
        }
    }

    // Activate / deactivate goes through the management API, which records it in the audit log
    // and signs a deactivated customer out everywhere.
    async function setCustomerActive(customerId, active) {
        const customer = allCustomers.find(function (c) { return c.id === customerId; });
        const name = customer ? customer.fullName : 'this customer';
        const question = active
            ? 'Activate ' + name + '? They will be able to sign in and order again.'
            : 'Deactivate ' + name + '? They will be signed out and cannot sign in until reactivated.';
        if (!window.confirm(question)) return false;

        const result = await sendJSON(
            '/api/management/users/' + encodeURIComponent(customerId) + '/status',
            'PATCH',
            { active: active }
        );
        if (customer) customer.active = active;
        customerSummary();
        renderCustomers();
        return result;
    }

    const customerModal = document.getElementById('customerModal');
    const customerModalBody = document.getElementById('customerModalBody');

    function closeCustomerModal() {
        if (customerModal) customerModal.hidden = true;
    }

    function renderCustomerDetail(customer) {
        setText('customerModalTitle', customer.fullName);

        const orders = customer.recentOrders || [];
        const ordersHTML = orders.length
            ? `
                <div class="table-wrapper">
                    <table>
                        <thead>
                            <tr><th>Order</th><th>Date</th><th>Method</th><th>Status</th><th>Total</th></tr>
                        </thead>
                        <tbody>
                            ${orders.map(function (o) {
                                return `
                                    <tr>
                                        <td>${escapeHTML(o.orderNumber)}</td>
                                        <td>${escapeHTML(formatDate(o.createdAt))}</td>
                                        <td>${escapeHTML(o.fulfilmentMethod || 'N/A')}</td>
                                        <td>${escapeHTML(String(o.status || '').replace(/_/g, ' '))}</td>
                                        <td>${escapeHTML(formatMoney(o.totalCents))}</td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            `
            : '<p class="empty-state">This customer has not placed any orders yet.</p>';

        customerModalBody.innerHTML = `
            <div class="detail-grid">
                <div><span>Email</span><strong>${escapeHTML(customer.email)}</strong></div>
                <div><span>Phone</span><strong>${escapeHTML(customer.phoneNumber || 'N/A')}</strong></div>
                <div><span>Joined</span><strong>${escapeHTML(formatDate(customer.createdAt))}</strong></div>
                <div><span>Status</span><strong><span class="doc-status doc-status-${customer.active ? 'active' : 'inactive'}">${customer.active ? 'ACTIVE' : 'INACTIVE'}</span></strong></div>
                <div><span>Orders</span><strong>${escapeHTML(customer.orderCount)}</strong></div>
                <div><span>Total spent</span><strong>${escapeHTML(formatMoney(customer.totalSpentCents))}</strong></div>
                <div><span>Last order</span><strong>${escapeHTML(formatDate(customer.lastOrderAt))}</strong></div>
                <div><span>Default address</span><strong>${escapeHTML(customer.defaultAddress || 'Not saved')}</strong></div>
            </div>

            <h3>Recent orders${orders.length < customer.orderCount ? ' (latest ' + orders.length + ')' : ''}</h3>
            ${ordersHTML}

            <div class="modal-actions">
                ${customer.active
                    ? `<button type="button" class="row-btn row-btn-danger" data-customer-action="deactivate" data-id="${escapeHTML(customer.id)}">Deactivate account</button>`
                    : `<button type="button" class="row-btn row-btn-success" data-customer-action="activate" data-id="${escapeHTML(customer.id)}">Activate account</button>`}
            </div>
        `;
    }

    async function openCustomer(customerId) {
        if (!customerModal || !customerModalBody) return;

        setText('customerModalTitle', 'Customer');
        customerModalBody.innerHTML = '<p class="empty-state">Loading customer...</p>';
        customerModal.hidden = false;
        document.getElementById('customerModalClose')?.focus();

        try {
            const response = await fetch('/api/admin/customers/' + encodeURIComponent(customerId), {
                method: 'GET',
                credentials: 'same-origin',
                headers: { Accept: 'application/json' }
            });
            const data = await response.json().catch(function () { return {}; });
            if (!response.ok) throw new Error(data.error || 'Unable to load this customer.');
            renderCustomerDetail(data.customer);
        } catch (error) {
            customerModalBody.innerHTML = `<p class="empty-state">${escapeHTML(error.message)}</p>`;
        }
    }

    // One click handler for the table and the details window, so buttons keep working after redraws.
    async function handleCustomerClick(event) {
        const button = event.target.closest('[data-customer-action]');
        if (!button || button.disabled) return;

        const id = button.dataset.id;
        const action = button.dataset.customerAction;

        if (action === 'view') {
            openCustomer(id);
            return;
        }

        button.disabled = true;
        try {
            const done = await setCustomerActive(id, action === 'activate');
            if (done && customerModal && !customerModal.hidden) openCustomer(id);
        } catch (error) {
            window.alert(error.message);
        } finally {
            button.disabled = false;
        }
    }

    document.getElementById('customersTable')?.addEventListener('click', handleCustomerClick);
    customerModalBody?.addEventListener('click', handleCustomerClick);
    document.getElementById('customerModalClose')?.addEventListener('click', closeCustomerModal);
    customerModal?.addEventListener('click', function (event) {
        if (event.target === customerModal) closeCustomerModal();
    });
    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') closeCustomerModal();
    });

    document.getElementById('customerSearch')?.addEventListener('input', renderCustomers);
    document.getElementById('customerStatusFilter')?.addEventListener('change', renderCustomers);
    document.getElementById('customerSort')?.addEventListener('change', renderCustomers);
    document.getElementById('customerRefresh')?.addEventListener('click', loadCustomers);

    loadCustomers();
    
    // Load applications when the admin dashboard opens
    loadApplications();
});
