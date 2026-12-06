const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

function isValidHttpsUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseServiceKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  ''
).trim();
const useSupabase = isValidHttpsUrl(supabaseUrl) && supabaseServiceKey.length > 20;

const supabase = useSupabase
  ? createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

let cachedCustomerRoleId = null;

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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function fetchPartnerApplicationForUser(userId) {
  if (!supabase || !userId) return null;
  const { data: partnerRow, error: partnerErr } = await supabase
    .from('kitchen_partners')
    .select('id, business_name, status, created_at')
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

  return {
    id: partnerRow.id,
    businessName: partnerRow.business_name,
    serviceArea: kitchenRow ? kitchenRow.service_area : '',
    status: partnerRow.status || 'APPLIED',
    appliedAt: partnerRow.created_at,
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
      .select('id, full_name, email, phone_number, password_hash, is_active, token_version, created_at, updated_at, roles(name)')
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
      .select('id, full_name, email, phone_number, password_hash, is_active, token_version, created_at, updated_at, roles(name)')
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
        role: 'CUSTOMER',
        accountType: isPartner ? 'kitchen_partner' : 'customer',
        partnerApplication,
        active: true,
        tokenVersion: 1,
        createdAt: now,
        updatedAt: now,
      };
      memUsersByEmail.set(email, user);
      memUsersById.set(user.id, user);
      return user;
    }

    const roleId = await getCustomerRoleId();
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
      })
      .select('id, full_name, email, phone_number, password_hash, is_active, token_version, created_at, updated_at, roles(name)')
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

      if (partnerErr) {
        console.error('Supabase create kitchen partner application error:', partnerErr.message);
      } else if (partnerRow) {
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
      .select('id, full_name, email, phone_number, password_hash, is_active, token_version, created_at, updated_at, roles(name)')
      .single();
    if (error) {
      console.error('Supabase updateUserPassword error:', error.message);
      throw new Error('Failed to update password.', { cause: error });
    }
    return mapSupabaseUserRow(data);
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

  async getAdminOverview() {
    if (!supabase) {
      return {
        totalUsers: memUsersById.size,
        recentAuditEvents: memAuditLogs.slice(-20),
      };
    }
    const [{ count }, { data: logs }] = await Promise.all([
      supabase.from('users').select('id', { count: 'exact', head: true }),
      supabase
        .from('audit_logs')
        .select('id, actor_id, action, target_id, details, created_at')
        .order('created_at', { ascending: false })
        .limit(20),
    ]);
    return {
      totalUsers: count || 0,
      recentAuditEvents: logs || [],
    };
  },


async saveKitchenPartnerDocuments(partnerId, files) {
  if (!supabase) {
    throw new Error('Supabase must be connected to upload partner documents.');
  }

  if (!partnerId || !files || typeof files !== 'object') {
    throw new Error('Invalid partner document upload.');
  }

  const documentFields = {
    ownerId: 'owner_id',
    cipcCertificate: 'cipc_certificate',
    businessAddress: 'business_address',
    bankProof: 'bank_proof',
    coaCertificate: 'coa_certificate',
    menu: 'menu',
    kitchenBanner: 'kitchen_banner',
  };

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

};

module.exports = repository;
