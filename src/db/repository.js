const crypto = require('crypto');
const { supabase } = require('./client');
const store = require('./store');

let cachedCustomerRoleId = null;

const PARTNER_DOCUMENT_FIELDS = Object.freeze({
  ownerId: 'owner_id',
  cipcCertificate: 'cipc_certificate',
  businessAddress: 'business_address',
  bankProof: 'bank_proof',
  coaCertificate: 'coa_certificate',
  menu: 'menu',
  kitchenBanner: 'kitchen_banner',
});

function mapSupabaseUserRow(row, partnerApplication = null) {
  if (!row) return null;
  const roleName =
    row.roles && typeof row.roles === 'object'
      ? Array.isArray(row.roles)
        ? row.roles[0]?.name
        : row.roles.name
      : 'CUSTOMER';
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    phoneNumber: row.phone_number,
    passwordHash: row.password_hash,
    role: roleName || 'CUSTOMER',
    accountType: partnerApplication ? 'kitchen_partner' : 'customer',
    partnerApplication,
    active: Boolean(row.is_active),
    tokenVersion: Number(row.token_version) || 1,
    emailVerified: Boolean(row.email_verified_at),
    phoneVerified: Boolean(row.phone_verified_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function fetchPartnerApplicationForUser(userId) {
  if (!supabase || !userId) return null;
  const { data: partnerRow, error: partnerErr } = await supabase
    .from('kitchen_partners')
    .select('id, business_name, status, review_notes, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (partnerErr || !partnerRow) return null;

  const { data: kitchenRow } = await supabase
    .from('kitchens')
    .select('service_area')
    .eq('partner_id', partnerRow.id)
    .limit(1)
    .maybeSingle();

  // Review outcome per document, so the kitchen can see what was declined and why.
  const { data: docRows } = await supabase
    .from('kitchen_partner_documents')
    .select('id, document_type, original_file_name, review_status, review_note')
    .eq('partner_id', partnerRow.id)
    .order('created_at', { ascending: true });

  return {
    id: partnerRow.id,
    businessName: partnerRow.business_name,
    serviceArea: kitchenRow ? kitchenRow.service_area : '',
    status: partnerRow.status || 'APPLIED',
    reviewNotes: partnerRow.review_notes || null,
    appliedAt: partnerRow.created_at,
    documents: (docRows || []).map((d) => ({
      id: d.id,
      documentType: d.document_type,
      fileName: d.original_file_name,
      reviewStatus: d.review_status || 'PENDING',
      reviewNote: d.review_note || null,
    })),
  };
}

async function getCustomerRoleId() {
  if (cachedCustomerRoleId !== null) return cachedCustomerRoleId;
  const { data, error } = await supabase
    .from('roles')
    .select('id')
    .eq('name', 'CUSTOMER')
    .single();
  if (error || !data) {
    throw new Error('Supabase roles table is not initialized. Run supabase/migrations/001_day1_auth_schema.sql.', {
      cause: error,
    });
  }
  cachedCustomerRoleId = data.id;
  return cachedCustomerRoleId;
}

// Fallback in-memory stores when Supabase env vars are not yet configured
const memUsersByEmail = new Map();
const memUsersById = new Map();
const memResetRequests = new Map();
const memAuditLogs = [];
const memPartnersById = new Map(); // partnerId -> partnerApplication object (shared with user.partnerApplication)
const memDocumentsByPartner = new Map(); // partnerId -> [{ id, documentType, ..., buffer }]

const roleIdCache = new Map();

// Orders that never turned into money: left out of a customer's total spent.
const UNPAID_ORDER_STATUSES = new Set(['PLACED', 'PAYMENT_FAILED', 'REJECTED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED']);

const USER_COLUMNS =
  'id, full_name, email, phone_number, password_hash, is_active, token_version, email_verified_at, phone_verified_at, created_at, updated_at, roles(name)';

async function getRoleIdByName(roleName) {
  if (roleIdCache.has(roleName)) return roleIdCache.get(roleName);
  const { data, error } = await supabase.from('roles').select('id').eq('name', roleName).single();
  if (error || !data) {
    throw new Error(`Role ${roleName} is not defined in the roles table.`, { cause: error });
  }
  roleIdCache.set(roleName, data.id);
  return data.id;
}

function mapPartnerRow(row) {
  if (!row) return null;
  const kitchens = Array.isArray(row.kitchens) ? row.kitchens : [];
  const owner = row.users && !Array.isArray(row.users) ? row.users : Array.isArray(row.users) ? row.users[0] : null;
  return {
    id: row.id,
    userId: row.user_id,
    businessName: row.business_name,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    ownerName: owner ? owner.full_name : null,
    serviceArea: kitchens[0] ? kitchens[0].service_area : '',
    status: row.status,
    reviewNotes: row.review_notes || null,
    appliedAt: row.created_at,
    updatedAt: row.updated_at,
    kitchens: kitchens.map((k) => ({ id: k.id, name: k.name, serviceArea: k.service_area, status: k.status })),
  };
}

function toPublicMemUser(user) {
  if (!user) return null;
  const { passwordHash: _omit, ...rest } = user;
  return rest;
}

const repository = {
  isSupabaseConfigured() {
    return Boolean(supabase);
  },

  async checkConnection() {
    if (!supabase) {
      return {
        provider: 'memory',
        configured: false,
        connected: false,
        schemaReady: false,
      };
    }
    try {
      const { error } = await supabase
        .from('roles')
        .select('id', { count: 'exact', head: true });
      if (error) {
        return {
          provider: 'supabase',
          configured: true,
          connected: false,
          schemaReady: false,
        };
      }
      return {
        provider: 'supabase',
        configured: true,
        connected: true,
        schemaReady: true,
      };
    } catch {
      return {
        provider: 'supabase',
        configured: true,
        connected: false,
        schemaReady: false,
      };
    }
  },

  async findUserByEmail(email) {
    if (!supabase) {
      return memUsersByEmail.get(email) || null;
    }
    const { data, error } = await supabase
      .from('users')
      .select('id, full_name, email, phone_number, password_hash, is_active, token_version, email_verified_at, phone_verified_at, created_at, updated_at, roles(name)')
      .eq('email', email)
      .maybeSingle();
    if (error) {
      console.error('Supabase findUserByEmail error:', error.message);
      throw new Error('Database lookup failed.', { cause: error });
    }
    if (!data) return null;
    const partnerApp = await fetchPartnerApplicationForUser(data.id);
    return mapSupabaseUserRow(data, partnerApp);
  },

  async findUserById(id) {
    if (!supabase) {
      return memUsersById.get(id) || null;
    }
    const { data, error } = await supabase
      .from('users')
      .select('id, full_name, email, phone_number, password_hash, is_active, token_version, email_verified_at, phone_verified_at, created_at, updated_at, roles(name)')
      .eq('id', id)
      .maybeSingle();
    if (error) {
      console.error('Supabase findUserById error:', error.message);
      throw new Error('Database lookup failed.', { cause: error });
    }
    if (!data) return null;
    const partnerApp = await fetchPartnerApplicationForUser(data.id);
    return mapSupabaseUserRow(data, partnerApp);
  },

  async createCustomerUser({
    fullName,
    email,
    phoneNumber,
    passwordHash,
    accountType = 'customer',
    kitchenName = '',
    serviceArea = '',
    role = 'CUSTOMER',
    verified = true,
  }) {
    const isPartner = accountType === 'kitchen_partner';

    if (!supabase) {
      if (memUsersByEmail.has(email)) {
        const dupErr = new Error('Duplicate email');
        dupErr.code = 'DUPLICATE_EMAIL';
        throw dupErr;
      }
      const now = new Date().toISOString();
      const partnerApplication = isPartner
        ? {
            id: crypto.randomUUID(),
            businessName: kitchenName,
            serviceArea,
            status: 'APPLIED',
            appliedAt: now,
          }
        : null;
      const user = {
        id: crypto.randomUUID(),
        fullName,
        email,
        phoneNumber,
        passwordHash,
        role,
        accountType: isPartner ? 'kitchen_partner' : 'customer',
        partnerApplication,
        active: true,
        tokenVersion: 1,
        emailVerified: Boolean(verified),
        phoneVerified: false,
        createdAt: now,
        updatedAt: now,
      };
      if (partnerApplication) {
        partnerApplication.userId = user.id;
        partnerApplication.contactEmail = email;
        partnerApplication.contactPhone = phoneNumber;
        partnerApplication.ownerName = fullName;
        partnerApplication.updatedAt = now;
        memPartnersById.set(partnerApplication.id, partnerApplication);
        await store.insert('kitchens', {
          partner_id: partnerApplication.id,
          name: kitchenName,
          location: serviceArea,
          service_area: serviceArea,
          operating_hours: null,
          capacity: 20,
          status: 'APPLIED',
        });
      }
      memUsersByEmail.set(email, user);
      memUsersById.set(user.id, user);
      return user;
    }

    const roleId = role === 'CUSTOMER' ? await getCustomerRoleId() : await getRoleIdByName(role);
    const { data: insertedUser, error: userErr } = await supabase
      .from('users')
      .insert({
        full_name: fullName,
        email,
        phone_number: phoneNumber,
        password_hash: passwordHash,
        role_id: roleId,
        is_active: true,
        token_version: 1,
        email_verified_at: verified ? new Date().toISOString() : null,
      })
      .select('id, full_name, email, phone_number, password_hash, is_active, token_version, email_verified_at, phone_verified_at, created_at, updated_at, roles(name)')
      .single();

    if (userErr) {
      if (userErr.code === '23505') {
        const dupErr = new Error('Duplicate email');
        dupErr.code = 'DUPLICATE_EMAIL';
        throw dupErr;
      }
      console.error('Supabase createCustomerUser error:', userErr.message);
      throw new Error('Failed to create customer account in Supabase.', { cause: userErr });
    }

    // Create linked 1:1 customer profile record
    const { error: custErr } = await supabase.from('customers').insert({
      user_id: insertedUser.id,
      full_name: fullName,
      phone_number: phoneNumber,
    });
    if (custErr) {
      console.error('Supabase create customer profile error:', custErr.message);
    }

    let partnerApplication = null;
    if (isPartner) {
      const { data: partnerRow, error: partnerErr } = await supabase
        .from('kitchen_partners')
        .insert({
          user_id: insertedUser.id,
          business_name: kitchenName,
          contact_email: email,
          contact_phone: phoneNumber,
          status: 'APPLIED',
        })
        .select('id, business_name, status, created_at')
        .single();

      if (partnerErr || !partnerRow) {
        console.error('Supabase create kitchen partner application error:', partnerErr?.message);
        throw new Error('Failed to create kitchen partner application.', { cause: partnerErr });
      } else {
        const { error: kitchenErr } = await supabase.from('kitchens').insert({
          partner_id: partnerRow.id,
          name: kitchenName,
          location: serviceArea,
          service_area: serviceArea,
          status: 'APPLIED',
        });
        if (kitchenErr) {
          console.error('Supabase create kitchen record error:', kitchenErr.message);
        }
        partnerApplication = {
          id: partnerRow.id,
          businessName: partnerRow.business_name,
          serviceArea,
          status: partnerRow.status || 'APPLIED',
          appliedAt: partnerRow.created_at,
        };
      }
    }

    return mapSupabaseUserRow(insertedUser, partnerApplication);
  },

  async updateUserPasswordAndBumpVersion(userId, newPasswordHash, nextTokenVersion) {
    const now = new Date().toISOString();
    if (!supabase) {
      const user = memUsersById.get(userId);
      if (!user) return null;
      user.passwordHash = newPasswordHash;
      user.tokenVersion = nextTokenVersion;
      user.updatedAt = now;
      return user;
    }
    const { data, error } = await supabase
      .from('users')
      .update({
        password_hash: newPasswordHash,
        token_version: nextTokenVersion,
        updated_at: now,
      })
      .eq('id', userId)
      .select('id, full_name, email, phone_number, password_hash, is_active, token_version, email_verified_at, phone_verified_at, created_at, updated_at, roles(name)')
      .single();
    if (error) {
      console.error('Supabase updateUserPassword error:', error.message);
      throw new Error('Failed to update password.', { cause: error });
    }
    return mapSupabaseUserRow(data);
  },

  /**
   * Change a user's own name, email and phone. Throws code DUPLICATE_EMAIL when the email
   * belongs to another account. The customers row keeps a copy of name and phone, so it is synced.
   */
  async updateUserContact(userId, { fullName, email, phoneNumber }) {
    const now = new Date().toISOString();
    const duplicate = () => {
      const err = new Error('Duplicate email');
      err.code = 'DUPLICATE_EMAIL';
      return err;
    };
    if (!supabase) {
      const user = memUsersById.get(userId);
      if (!user) return null;
      const other = memUsersByEmail.get(email);
      if (other && other.id !== userId) throw duplicate();
      if (user.email !== email) user.emailVerified = false;
      if (user.phoneNumber !== phoneNumber) user.phoneVerified = false;
      if (user.email !== email) {
        memUsersByEmail.delete(user.email);
        memUsersByEmail.set(email, user);
        if (user.partnerApplication) user.partnerApplication.contactEmail = email;
      }
      Object.assign(user, { fullName, email, phoneNumber, updatedAt: now });
    } else {
      const current = await repository.findUserById(userId);
      const patch = { full_name: fullName, email, phone_number: phoneNumber, updated_at: now };
      if (current && current.email !== email) patch.email_verified_at = null;
      if (current && current.phoneNumber !== phoneNumber) patch.phone_verified_at = null;
      const { error } = await supabase
        .from('users')
        .update(patch)
        .eq('id', userId);
      if (error) {
        if (error.code === '23505') throw duplicate();
        console.error('Supabase updateUserContact error:', error.message);
        throw new Error('Failed to update contact details.', { cause: error });
      }
    }
    if (await store.get('customers', { user_id: userId })) {
      await store.update('customers', { user_id: userId }, { full_name: fullName, phone_number: phoneNumber, updated_at: now });
    }
    return repository.findUserById(userId);
  },

  /** Records that the person proved they own their email ('email') or phone ('sms'). */
  async markUserVerified(userId, channel) {
    const now = new Date().toISOString();
    if (!supabase) {
      const user = memUsersById.get(userId);
      if (!user) return null;
      if (channel === 'sms') user.phoneVerified = true;
      else user.emailVerified = true;
      user.updatedAt = now;
      return user;
    }
    const patch = channel === 'sms' ? { phone_verified_at: now, updated_at: now } : { email_verified_at: now, updated_at: now };
    const { error } = await supabase.from('users').update(patch).eq('id', userId);
    if (error) {
      console.error('Supabase markUserVerified error:', error.message);
      throw new Error('Failed to mark the account verified.', { cause: error });
    }
    return repository.findUserById(userId);
  },

  // One live verification code per user: { channel, code_hash, expires_at, attempts, sends, window_started_at, last_sent_at }
  async getVerificationCode(userId) {
    return store.get('verification_codes', { user_id: userId });
  },
  async saveVerificationCode(userId, row) {
    await store.upsert('verification_codes', { user_id: userId, ...row }, 'user_id');
  },
  async bumpVerificationAttempts(userId, attempts) {
    await store.update('verification_codes', { user_id: userId }, { attempts });
  },
  async deleteVerificationCode(userId) {
    await store.remove('verification_codes', { user_id: userId });
  },

  async saveResetCode(email, codeHash, expiresAtMs) {
    if (!supabase) {
      memResetRequests.set(email, { codeHash, expiresAt: expiresAtMs, attempts: 0 });
      return;
    }
    const { error } = await supabase.from('password_reset_codes').upsert(
      {
        email,
        code_hash: codeHash,
        expires_at: new Date(expiresAtMs).toISOString(),
        attempts: 0,
      },
      { onConflict: 'email' }
    );
    if (error) {
      console.error('Supabase saveResetCode error:', error.message);
      throw new Error('Failed to store recovery code.', { cause: error });
    }
  },

  async getResetCode(email) {
    if (!supabase) {
      return memResetRequests.get(email) || null;
    }
    const { data, error } = await supabase
      .from('password_reset_codes')
      .select('email, code_hash, expires_at, attempts')
      .eq('email', email)
      .maybeSingle();
    if (error) {
      console.error('Supabase getResetCode error:', error.message);
      throw new Error('Failed to read recovery code.', { cause: error });
    }
    if (!data) return null;
    return {
      codeHash: data.code_hash,
      expiresAt: new Date(data.expires_at).getTime(),
      attempts: Number(data.attempts) || 0,
    };
  },

  async incrementResetAttempts(email, currentAttempts) {
    if (!supabase) {
      const entry = memResetRequests.get(email);
      if (entry) entry.attempts = currentAttempts + 1;
      return;
    }
    const { error } = await supabase
      .from('password_reset_codes')
      .update({ attempts: currentAttempts + 1 })
      .eq('email', email);
    if (error) {
      console.error('Supabase incrementResetAttempts error:', error.message);
    }
  },

  async deleteResetCode(email) {
    if (!supabase) {
      memResetRequests.delete(email);
      return;
    }
    const { error } = await supabase.from('password_reset_codes').delete().eq('email', email);
    if (error) {
      console.error('Supabase deleteResetCode error:', error.message);
    }
  },

  async recordAudit(actor, action, targetId, details) {
    if (!supabase) {
      memAuditLogs.push({
        id: crypto.randomUUID(),
        actor,
        action,
        targetId,
        details,
        timestamp: new Date().toISOString(),
      });
      if (memAuditLogs.length > 500) memAuditLogs.shift();
      return;
    }
    const { error } = await supabase.from('audit_logs').insert({
      actor_id: String(actor || 'anonymous').slice(0, 128),
      action: String(action).slice(0, 64),
      target_id: targetId ? String(targetId).slice(0, 254) : null,
      details: details ? String(details).slice(0, 500) : null,
    });
    if (error) {
      console.error('Supabase recordAudit error:', error.message);
    }
  },




  /** Kitchen partner applications with applicant, kitchens and uploaded documents (admin page). */
  async getKitchenPartnerApplications() {
    if (!supabase) {
      const kitchens = await store.list('kitchens');
      return Array.from(memPartnersById.values())
        .sort((a, b) => String(b.appliedAt).localeCompare(String(a.appliedAt)))
        .map((p) => {
          const owner = memUsersById.get(p.userId);
          return {
            id: p.id,
            business_name: p.businessName,
            contact_email: p.contactEmail,
            contact_phone: p.contactPhone,
            status: p.status,
            review_notes: p.reviewNotes || null,
            created_at: p.appliedAt,
            users: { full_name: p.ownerName || (owner && owner.fullName) || null, email: owner ? owner.email : null },
            kitchens: kitchens
              .filter((k) => k.partner_id === p.id)
              .map((k) => ({ id: k.id, name: k.name, location: k.location, service_area: k.service_area, status: k.status })),
            kitchen_partner_documents: (memDocumentsByPartner.get(p.id) || []).map((d) => ({
              id: d.id,
              document_type: d.documentType,
              original_file_name: d.originalFileName,
              mime_type: d.mimeType,
              file_size: d.fileSize,
              review_status: d.reviewStatus || 'PENDING',
              review_note: d.reviewNote || null,
              created_at: d.uploadedAt,
            })),
          };
        });
    }

    const { data, error } = await supabase
      .from('kitchen_partners')
      .select(`
        id,
        business_name,
        registration_number,
        contact_email,
        contact_phone,
        status,
        review_notes,
        created_at,
        users (
          full_name,
          email
        ),
        kitchens (
          id,
          name,
          location,
          service_area,
          status
        ),
        kitchen_partner_documents (
          id,
          document_type,
          original_file_name,
          mime_type,
          file_size,
          review_status,
          review_note,
          created_at
        )
      `)
      .order('created_at', { ascending: false });

    if (error) {
      throw new Error(`Unable to retrieve kitchen applications: ${error.message}`);
    }

    return data || [];
  },

  /** Customers for the admin page: CUSTOMER-role accounts that are not kitchen applicants, newest first. */
  async getCustomers() {
    let customers;
    if (!supabase) {
      customers = Array.from(memUsersById.values())
        .filter((u) => u.role === 'CUSTOMER' && !u.partnerApplication)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .map((u) => ({
          id: u.id,
          fullName: u.fullName,
          email: u.email,
          phoneNumber: u.phoneNumber,
          active: Boolean(u.active),
          createdAt: u.createdAt,
        }));
    } else {
      const { data: partnerRows, error: partnerErr } = await supabase.from('kitchen_partners').select('user_id');
      if (partnerErr) throw new Error('Failed to load customers.', { cause: partnerErr });
      const applicantIds = new Set((partnerRows || []).map((p) => p.user_id));

      const { data, error } = await supabase
        .from('users')
        .select('id, full_name, email, phone_number, is_active, created_at, roles!inner(name)')
        .eq('roles.name', 'CUSTOMER')
        .order('created_at', { ascending: false });
      if (error) throw new Error('Failed to load customers.', { cause: error });

      customers = (data || [])
        .filter((u) => !applicantIds.has(u.id))
        .map((u) => ({
          id: u.id,
          fullName: u.full_name,
          email: u.email,
          phoneNumber: u.phone_number,
          active: Boolean(u.is_active),
          createdAt: u.created_at,
        }));
    }

    // Order totals per customer. If orders cannot be read, customers still load with zero orders.
    const totals = new Map();
    if (customers.length) {
      try {
        const orders = await store.list('orders', {
          in: { customer_user_id: customers.map((c) => c.id) },
          limit: 10000,
        });
        for (const o of orders) {
          const t = totals.get(o.customer_user_id) || { orderCount: 0, totalSpentCents: 0, lastOrderAt: null };
          t.orderCount += 1;
          if (!UNPAID_ORDER_STATUSES.has(o.status)) t.totalSpentCents += Number(o.total_cents) || 0;
          if (!t.lastOrderAt || String(o.created_at) > String(t.lastOrderAt)) t.lastOrderAt = o.created_at;
          totals.set(o.customer_user_id, t);
        }
      } catch (err) {
        console.error('Customer order totals error:', err instanceof Error ? err.message : 'Unknown error');
      }
    }

    return customers.map((c) => ({
      ...c,
      ...(totals.get(c.id) || { orderCount: 0, totalSpentCents: 0, lastOrderAt: null }),
    }));
  },

  /** One customer for the admin page: profile, delivery address and their most recent orders. */
  async getCustomerDetail(userId) {
    const user = await repository.findUserById(userId);
    if (!user || user.role !== 'CUSTOMER' || user.partnerApplication) return null;

    let profile = null;
    let orders = [];
    try {
      profile = await store.get('customers', { user_id: userId });
    } catch {
      // No customer profile row: show the account details only.
    }
    try {
      orders = await store.list('orders', {
        match: { customer_user_id: userId },
        orderBy: 'created_at',
        ascending: false,
        limit: 1000,
      });
    } catch (err) {
      console.error('Customer orders error:', err instanceof Error ? err.message : 'Unknown error');
    }

    return {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phoneNumber: user.phoneNumber,
      active: Boolean(user.active),
      createdAt: user.createdAt,
      defaultAddress: (profile && profile.default_address) || null,
      orderCount: orders.length,
      totalSpentCents: orders
        .filter((o) => !UNPAID_ORDER_STATUSES.has(o.status))
        .reduce((sum, o) => sum + (Number(o.total_cents) || 0), 0),
      lastOrderAt: orders.length ? orders[0].created_at : null,
      recentOrders: orders.slice(0, 10).map((o) => ({
        id: o.id,
        orderNumber: o.order_number,
        status: o.status,
        fulfilmentMethod: o.fulfilment_method,
        totalCents: Number(o.total_cents) || 0,
        createdAt: o.created_at,
      })),
    };
  },

  /** Headline numbers for the admin dashboard. */
  async getAdminStats() {
    const LIVE_KITCHEN_STATUSES = ['APPROVED', 'ACTIVE'];

    if (!supabase) {
      const customers = Array.from(memUsersById.values()).filter(
        (u) => u.role === 'CUSTOMER' && !u.partnerApplication
      ).length;
      const kitchens = Array.from(memPartnersById.values()).filter((p) => LIVE_KITCHEN_STATUSES.includes(p.status)).length;
      let orders = 0;
      try {
        orders = (await store.list('orders')).length;
      } catch {
        // No orders store in demo mode
      }
      const pendingApplications = Array.from(memPartnersById.values()).filter(
        (p) => p.status === 'APPLIED' || p.status === 'UNDER_REVIEW'
      ).length;
      return { customers, kitchens, orders, pendingApplications };
    }

    // Customers = CUSTOMER-role accounts that are not kitchen applicants.
    const { data: customerRows, error: custErr } = await supabase
      .from('users')
      .select('id, roles!inner(name)')
      .eq('roles.name', 'CUSTOMER');
    if (custErr) throw new Error('Failed to count customers.', { cause: custErr });
    const { data: partnerRows, error: partnerErr } = await supabase.from('kitchen_partners').select('user_id');
    if (partnerErr) throw new Error('Failed to count partners.', { cause: partnerErr });
    const applicantIds = new Set((partnerRows || []).map((p) => p.user_id));
    const customers = (customerRows || []).filter((u) => !applicantIds.has(u.id)).length;

    // Counted from approved partners rather than the kitchens table, so a partner still counts
    // even if its kitchens row is missing.
    const { count: kitchens, error: kitchenErr } = await supabase
      .from('kitchen_partners')
      .select('id', { count: 'exact', head: true })
      .in('status', LIVE_KITCHEN_STATUSES);
    if (kitchenErr) throw new Error('Failed to count kitchens.', { cause: kitchenErr });

    const { count: orders, error: orderErr } = await supabase
      .from('orders')
      .select('id', { count: 'exact', head: true });
    if (orderErr) throw new Error('Failed to count orders.', { cause: orderErr });

    const { count: pendingApplications, error: pendingErr } = await supabase
      .from('kitchen_partners')
      .select('id', { count: 'exact', head: true })
      .in('status', ['APPLIED', 'UNDER_REVIEW']);
    if (pendingErr) throw new Error('Failed to count applications.', { cause: pendingErr });

    return { customers, kitchens: kitchens || 0, orders: orders || 0, pendingApplications: pendingApplications || 0 };
  },

async saveKitchenPartnerDocuments(partnerId, files) {
  if (!partnerId || !files || typeof files !== 'object') {
    throw new Error('Invalid partner document upload.');
  }

  if (!supabase) {
    // In-memory fallback (development/demo only): keep files in process memory.
    const docs = [];
    for (const [fieldName, documentType] of Object.entries(PARTNER_DOCUMENT_FIELDS)) {
      const file = files[fieldName]?.[0];
      if (!file) continue;
      docs.push({
        id: crypto.randomUUID(),
        partnerId,
        documentType,
        originalFileName: String(file.originalname || 'document').replace(/[\\/\r\n]/g, '_').slice(0, 255),
        mimeType: file.mimetype,
        fileSize: file.size,
        uploadedAt: new Date().toISOString(),
        buffer: file.buffer,
      });
    }
    if (docs.length === 0) throw new Error('No documents were provided.');
    memDocumentsByPartner.set(partnerId, docs);
    return docs.map(({ buffer: _b, ...meta }) => meta);
  }

  const documentFields = PARTNER_DOCUMENT_FIELDS;

  const uploadedPaths = [];
  const documentRecords = [];

  try {
    for (const [fieldName, documentType] of Object.entries(documentFields)) {
      const file = files[fieldName]?.[0];

      if (!file) continue;

      const extensionByMime = {
        'application/pdf': 'pdf',
        'image/jpeg': 'jpg',
        'image/png': 'png',
      };

      const extension = extensionByMime[file.mimetype];

      if (!extension) {
        throw new Error(`Unsupported file type for ${fieldName}.`);
      }

      const storagePath =
        `${partnerId}/${crypto.randomUUID()}.${extension}`;

      const { error: uploadError } = await supabase.storage
        .from('kitchen-documents')
        .upload(storagePath, file.buffer, {
          contentType: file.mimetype,
          upsert: false,
        });

      if (uploadError) {
        throw new Error(`Failed to upload ${fieldName}: ${uploadError.message}`);
      }

      uploadedPaths.push(storagePath);

      documentRecords.push({
        partner_id: partnerId,
        document_type: documentType,
        storage_path: storagePath,
        original_file_name: String(file.originalname || 'document')
          .replace(/[\\/\r\n]/g, '_')
          .slice(0, 255),
        mime_type: file.mimetype,
        file_size: file.size,
      });
    }

    if (documentRecords.length === 0) {
      throw new Error('No documents were provided.');
    }

    const { data, error: insertError } = await supabase
      .from('kitchen_partner_documents')
      .insert(documentRecords)
      .select();

    if (insertError) {
      throw new Error(`Failed to save document records: ${insertError.message}`);
    }

    return data;
  } catch (error) {
    if (uploadedPaths.length > 0) {
      const { error: cleanupError } = await supabase.storage
        .from('kitchen-documents')
        .remove(uploadedPaths);

      if (cleanupError) {
        console.error('Document cleanup error:', cleanupError.message);
      }
    }

    throw error;
  }
},


  // ---------------------------------------------------------------------------
  // Management (users, roles, kitchen partner approvals, audit log)
  // ---------------------------------------------------------------------------

  /** Remove a user created during a registration that failed part-way. */
  async deleteUserCascade(userId) {
    if (!supabase) {
      const user = memUsersById.get(userId);
      if (!user) return;
      if (user.partnerApplication) {
        memPartnersById.delete(user.partnerApplication.id);
        await store.remove('kitchens', { partner_id: user.partnerApplication.id });
        memDocumentsByPartner.delete(user.partnerApplication.id);
      }
      memUsersById.delete(userId);
      memUsersByEmail.delete(user.email);
      return;
    }
    // kitchens + documents cascade from kitchen_partners; customers cascade from users
    await supabase.from('kitchen_partners').delete().eq('user_id', userId);
    const { error } = await supabase.from('users').delete().eq('id', userId);
    if (error) console.error('Supabase deleteUserCascade error:', error.message);
  },

  async listUsers({ search = '', role = '', status = '', limit = 200 } = {}) {
    const term = search.trim().toLowerCase();
    if (!supabase) {
      let users = Array.from(memUsersById.values());
      if (term) {
        users = users.filter(
          (u) => u.fullName.toLowerCase().includes(term) || u.email.toLowerCase().includes(term)
        );
      }
      if (role) users = users.filter((u) => u.role === role);
      if (status === 'active') users = users.filter((u) => u.active);
      if (status === 'inactive') users = users.filter((u) => !u.active);
      users.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return users.slice(0, limit).map(toPublicMemUser);
    }
    let query = supabase
      .from('users')
      .select('id, full_name, email, phone_number, is_active, created_at, updated_at, roles!inner(name)')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (term) {
      const safe = term.replace(/[%,()]/g, ' ');
      query = query.or(`full_name.ilike.%${safe}%,email.ilike.%${safe}%`);
    }
    if (role) query = query.eq('roles.name', role);
    if (status === 'active') query = query.eq('is_active', true);
    if (status === 'inactive') query = query.eq('is_active', false);
    const { data, error } = await query;
    if (error) throw new Error('Failed to list users.', { cause: error });
    return (data || []).map((row) => {
      const mapped = mapSupabaseUserRow(row);
      delete mapped.passwordHash;
      delete mapped.tokenVersion;
      return mapped;
    });
  },

  async listPartnerIdsForUser(userId) {
    if (!supabase) {
      return Array.from(memPartnersById.values()).filter((p) => p.userId === userId).map((p) => p.id);
    }
    const { data, error } = await supabase.from('kitchen_partners').select('id').eq('user_id', userId);
    if (error) throw new Error('Failed to load kitchen partner links.', { cause: error });
    return (data || []).map((r) => r.id);
  },

  async countActiveUsersWithRole(roleName) {
    if (!supabase) {
      return Array.from(memUsersById.values()).filter((u) => u.role === roleName && u.active).length;
    }
    const { count, error } = await supabase
      .from('users')
      .select('id, roles!inner(name)', { count: 'exact', head: true })
      .eq('roles.name', roleName)
      .eq('is_active', true);
    if (error) throw new Error('Failed to count users.', { cause: error });
    return count || 0;
  },

  /** Change a user's role. Bumps token_version so existing sessions pick up the new permissions. */
  async updateUserRole(userId, roleName) {
    const now = new Date().toISOString();
    if (!supabase) {
      const user = memUsersById.get(userId);
      if (!user) return null;
      user.role = roleName;
      user.tokenVersion += 1;
      user.updatedAt = now;
      return user;
    }
    const current = await repository.findUserById(userId);
    if (!current) return null;
    const roleId = await getRoleIdByName(roleName);
    const { error } = await supabase
      .from('users')
      .update({ role_id: roleId, token_version: current.tokenVersion + 1, updated_at: now })
      .eq('id', userId);
    if (error) throw new Error('Failed to update user role.', { cause: error });
    return repository.findUserById(userId);
  },

  /** Activate or deactivate a user. Deactivation revokes all sessions via token_version. */
  async setUserActive(userId, active) {
    const now = new Date().toISOString();
    if (!supabase) {
      const user = memUsersById.get(userId);
      if (!user) return null;
      user.active = Boolean(active);
      user.tokenVersion += 1;
      user.updatedAt = now;
      return user;
    }
    const current = await repository.findUserById(userId);
    if (!current) return null;
    const { error } = await supabase
      .from('users')
      .update({ is_active: Boolean(active), token_version: current.tokenVersion + 1, updated_at: now })
      .eq('id', userId);
    if (error) throw new Error('Failed to update user status.', { cause: error });
    return repository.findUserById(userId);
  },

  async listPartners({ status = '', search = '' } = {}) {
    const term = search.trim().toLowerCase();
    if (!supabase) {
      let partners = Array.from(memPartnersById.values());
      if (status) partners = partners.filter((p) => p.status === status);
      if (term) {
        partners = partners.filter(
          (p) =>
            p.businessName.toLowerCase().includes(term) ||
            String(p.serviceArea || '').toLowerCase().includes(term) ||
            String(p.contactEmail || '').toLowerCase().includes(term)
        );
      }
      partners.sort((a, b) => String(b.appliedAt).localeCompare(String(a.appliedAt)));
      const kitchens = await store.list('kitchens');
      return partners.map((p) => ({
        ...p,
        kitchens: kitchens
          .filter((k) => k.partner_id === p.id)
          .map((k) => ({ id: k.id, name: k.name, serviceArea: k.service_area, status: k.status })),
        documentCount: (memDocumentsByPartner.get(p.id) || []).length,
      }));
    }
    let query = supabase
      .from('kitchen_partners')
      .select(
        'id, user_id, business_name, contact_email, contact_phone, status, review_notes, created_at, updated_at, users(full_name), kitchens(id, name, service_area, status), kitchen_partner_documents(id)'
      )
      .order('created_at', { ascending: false })
      .limit(200);
    if (status) query = query.eq('status', status);
    if (term) {
      const safe = term.replace(/[%,()]/g, ' ');
      query = query.or(`business_name.ilike.%${safe}%,contact_email.ilike.%${safe}%`);
    }
    const { data, error } = await query;
    if (error) throw new Error('Failed to list kitchen partners.', { cause: error });
    return (data || []).map((row) => ({
      ...mapPartnerRow(row),
      documentCount: Array.isArray(row.kitchen_partner_documents) ? row.kitchen_partner_documents.length : 0,
    }));
  },

  async getPartner(partnerId) {
    if (!supabase) {
      const partner = memPartnersById.get(partnerId);
      if (!partner) return null;
      const documents = (memDocumentsByPartner.get(partnerId) || []).map(({ buffer: _b, ...meta }) => meta);
      const kitchens = (await store.list('kitchens', { match: { partner_id: partnerId } }))
        .map((k) => ({ id: k.id, name: k.name, serviceArea: k.service_area, status: k.status }));
      return { ...partner, kitchens, documents };
    }
    const { data, error } = await supabase
      .from('kitchen_partners')
      .select(
        'id, user_id, business_name, contact_email, contact_phone, status, review_notes, created_at, updated_at, users(full_name), kitchens(id, name, service_area, status)'
      )
      .eq('id', partnerId)
      .maybeSingle();
    if (error) throw new Error('Failed to load kitchen partner.', { cause: error });
    if (!data) return null;
    const { data: docs, error: docErr } = await supabase
      .from('kitchen_partner_documents')
      .select('id, document_type, original_file_name, mime_type, file_size, review_status, review_note, created_at')
      .eq('partner_id', partnerId)
      .order('created_at', { ascending: true });
    if (docErr) console.error('Supabase list partner documents error:', docErr.message);
    return {
      ...mapPartnerRow(data),
      documents: (docs || []).map((d) => ({
        id: d.id,
        partnerId,
        documentType: d.document_type,
        originalFileName: d.original_file_name,
        mimeType: d.mime_type,
        fileSize: d.file_size,
        reviewStatus: d.review_status || 'PENDING',
        reviewNote: d.review_note || null,
        uploadedAt: d.created_at,
      })),
    };
  },

  /** Record an accept/decline decision on one uploaded document. Returns the updated document, or null if not found. */
  async reviewPartnerDocument(partnerId, documentId, decision, note) {
    const now = new Date().toISOString();
    if (!supabase) {
      const docs = memDocumentsByPartner.get(partnerId) || [];
      const doc = docs.find((d) => d.id === documentId);
      if (!doc) return null;
      doc.reviewStatus = decision;
      doc.reviewNote = note || null;
      doc.reviewedAt = now;
      // The partner object is shared with the owner's session, so the kitchen sees the outcome too.
      const partner = memPartnersById.get(partnerId);
      if (partner) {
        partner.documents = docs.map(({ buffer: _b, ...meta }) => ({
          id: meta.id,
          documentType: meta.documentType,
          fileName: meta.originalFileName,
          reviewStatus: meta.reviewStatus || 'PENDING',
          reviewNote: meta.reviewNote || null,
        }));
      }
      return { id: doc.id, reviewStatus: doc.reviewStatus, reviewNote: doc.reviewNote };
    }
    const { data, error } = await supabase
      .from('kitchen_partner_documents')
      .update({ review_status: decision, review_note: note || null, reviewed_at: now })
      .eq('id', documentId)
      .eq('partner_id', partnerId)
      .select('id, review_status, review_note')
      .maybeSingle();
    if (error) throw new Error('Failed to review partner document.', { cause: error });
    if (!data) return null;
    return { id: data.id, reviewStatus: data.review_status, reviewNote: data.review_note || null };
  },

  /** Update partner + its kitchens to the new lifecycle status (transition rules enforced by caller). */
  async updatePartnerStatus(partnerId, status, reviewNotes) {
    const now = new Date().toISOString();
    if (!supabase) {
      const partner = memPartnersById.get(partnerId);
      if (!partner) return null;
      partner.status = status;
      await store.update('kitchens', { partner_id: partnerId }, { status });
      partner.updatedAt = now;
      if (reviewNotes !== undefined) partner.reviewNotes = reviewNotes || null;
      return partner;
    }
    const patch = { status, updated_at: now };
    if (reviewNotes !== undefined) patch.review_notes = reviewNotes || null;
    const { error } = await supabase.from('kitchen_partners').update(patch).eq('id', partnerId);
    if (error) throw new Error('Failed to update kitchen partner status.', { cause: error });
    const { error: kErr } = await supabase
      .from('kitchens')
      .update({ status, updated_at: now })
      .eq('partner_id', partnerId);
    if (kErr) console.error('Supabase update kitchen status error:', kErr.message);
    return repository.getPartner(partnerId);
  },

  /** Returns { mimeType, fileName, buffer } (memory) or { mimeType, fileName, signedUrl } (Supabase). */
  async getPartnerDocument(partnerId, documentId) {
    if (!supabase) {
      const doc = (memDocumentsByPartner.get(partnerId) || []).find((d) => d.id === documentId);
      if (!doc) return null;
      return { mimeType: doc.mimeType, fileName: doc.originalFileName, buffer: doc.buffer };
    }
    const { data, error } = await supabase
      .from('kitchen_partner_documents')
      .select('storage_path, mime_type, original_file_name')
      .eq('id', documentId)
      .eq('partner_id', partnerId)
      .maybeSingle();
    if (error || !data) return null;
    const { data: signed, error: signErr } = await supabase.storage
      .from('kitchen-documents')
      .createSignedUrl(data.storage_path, 60);
    if (signErr || !signed) return null;
    return { mimeType: data.mime_type, fileName: data.original_file_name, signedUrl: signed.signedUrl };
  },

  async listAuditLogs({ action = '', limit = 100 } = {}) {
    const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
    if (!supabase) {
      let logs = memAuditLogs.slice().reverse();
      if (action) logs = logs.filter((l) => l.action === action);
      return logs.slice(0, max).map((l) => ({
        id: l.id,
        actorId: l.actor,
        action: l.action,
        targetId: l.targetId,
        details: l.details,
        createdAt: l.timestamp,
      }));
    }
    let query = supabase
      .from('audit_logs')
      .select('id, actor_id, action, target_id, details, created_at')
      .order('created_at', { ascending: false })
      .limit(max);
    if (action) query = query.eq('action', action);
    const { data, error } = await query;
    if (error) throw new Error('Failed to load audit logs.', { cause: error });
    return (data || []).map((l) => ({
      id: l.id,
      actorId: l.actor_id,
      action: l.action,
      targetId: l.target_id,
      details: l.details,
      createdAt: l.created_at,
    }));
  },


};

module.exports = repository;
