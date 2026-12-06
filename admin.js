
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

                const documentNames = documents.length
                    ? documents.map(function (document) {
                        return `
                            <div class="document-item">
                                 <span>${escapeHTML(document.original_file_name)}</span>
                                 <button
                                     type="button"
                                     class="view-document-btn"
                                     data-document-id="${escapeHTML(document.id)}"
                                 >
                                      View
                                 </button>
                             </div>
                         `;
                    }).join('')
                    : 'No documents uploaded';

                table.querySelectorAll('.view-document-btn').forEach(function (button) {
    button.addEventListener('click', async function () {
        const documentId = button.dataset.documentId;

        button.disabled = true;
        button.textContent = 'Opening...';

        try {
            const response = await fetch(
                `/api/admin/applications/documents/${encodeURIComponent(documentId)}`,
                {
                    method: 'GET',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json'
                    }
                }
            );

            const result = await response.json();

            if (!response.ok || !result.signedUrl) {
                throw new Error(result.error || 'Unable to open document.');
            }

            window.open(result.signedUrl, '_blank', 'noopener,noreferrer');
        } catch (error) {
            console.error('Document viewing error:', error);
            alert(error.message);
        } finally {
            button.disabled = false;
            button.textContent = 'View';
        }
    });
});

                return `
                    <tr>
                        <td>${escapeHTML(application.business_name)}</td>
                        <td>${escapeHTML(applicantName)}</td>
                        <td>${escapeHTML(email)}</td>
                        <td>${escapeHTML(phone)}</td>
                        <td>${escapeHTML(formatDate(application.created_at))}</td>
                        <td>${escapeHTML(application.status)}</td>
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

    // Load applications when the admin dashboard opens
    loadApplications();
});
