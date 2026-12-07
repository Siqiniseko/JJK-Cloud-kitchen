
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

                        return `
                            <tr>
                                <td>${escapeHTML(application.business_name)}</td>
                                <td>${escapeHTML(owner?.full_name || 'N/A')}</td>
                                <td>${escapeHTML(kitchen?.service_area || 'N/A')}</td>
                                <td>${escapeHTML(application.contact_email || owner?.email || 'N/A')}</td>
                                <td>${escapeHTML(application.contact_phone || 'N/A')}</td>
                                <td><span class="doc-status doc-status-${escapeHTML(application.status.toLowerCase())}">${escapeHTML(application.status)}</span></td>
                            </tr>
                        `;
                    }).join('')
                    : `
                        <tr>
                            <td colspan="6" class="empty-state">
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

        // Customers page
    let allCustomers = [];

    function renderCustomers() {
        const table = document.getElementById('customersTable');
        if (!table) return;

        const searchBox = document.getElementById('customerSearch');
        const term = searchBox ? searchBox.value.trim().toLowerCase() : '';

        const visible = allCustomers.filter(function (customer) {
            return !term || [customer.fullName, customer.email, customer.phoneNumber]
                .join(' ')
                .toLowerCase()
                .indexOf(term) !== -1;
        });

        if (visible.length === 0) {
            table.innerHTML = `
                <tr>
                    <td colspan="5" class="empty-state">
                        ${allCustomers.length ? 'No customers match your search.' : 'No customers have registered yet.'}
                    </td>
                </tr>
            `;
            return;
        }

        table.innerHTML = visible.map(function (customer) {
            const label = customer.active ? 'ACTIVE' : 'INACTIVE';
            const badge = customer.active ? 'active' : 'declined';

            return `
                <tr>
                    <td>${escapeHTML(customer.fullName)}</td>
                    <td>${escapeHTML(customer.email)}</td>
                    <td>${escapeHTML(customer.phoneNumber || 'N/A')}</td>
                    <td>${escapeHTML(formatDate(customer.createdAt))}</td>
                    <td><span class="doc-status doc-status-${badge}">${label}</span></td>
                </tr>
            `;
        }).join('');
    }

    async function loadCustomers() {
        const table = document.getElementById('customersTable');
        if (!table) return;

        try {
            const response = await fetch('/api/admin/customers', {
                method: 'GET',
                credentials: 'same-origin',
                headers: { Accept: 'application/json' }
            });

            if (!response.ok) throw new Error('Unable to load customers.');

            const result = await response.json();
            allCustomers = result.customers || [];
            renderCustomers();
        } catch (error) {
            console.error('Customers loading error:', error);
            table.innerHTML = `
                <tr>
                    <td colspan="5" class="empty-state">${escapeHTML(error.message)}</td>
                </tr>
            `;
        }
    }

    const customerSearch = document.getElementById('customerSearch');
    if (customerSearch) customerSearch.addEventListener('input', renderCustomers);

    loadCustomers();
    
    // Load applications when the admin dashboard opens
    loadApplications();
});
