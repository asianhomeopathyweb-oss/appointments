// ============================================================
// Courier Addresses Helper
//
// Shared normalization, default selection, and copy formatting
// for patient courier delivery addresses (4 fields: Name,
// Full address, Pincode, Number).
// ============================================================

function toTitleCase(str) {
  if (!str) return '';
  return String(str)
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

export function createAddressId() {
  return 'ca_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
}

/**
 * Normalize a single courier address item.
 */
export function normalizeCourierAddress(raw = {}) {
  return {
    id: String(raw.id || createAddressId()).trim(),
    name: toTitleCase(raw.name || ''),
    fullAddress: String(raw.fullAddress || '').trim().replace(/\s+\n/g, '\n'),
    pincode: String(raw.pincode || '').replace(/\D/g, '').slice(0, 6),
    phone: String(raw.phone || '').trim(),
    isDefault: raw.isDefault === true
  };
}

/**
 * Normalize a list of courier addresses and ensure exactly one default
 * exists whenever the list is non-empty.
 */
export function normalizeCourierAddressList(list) {
  if (!Array.isArray(list)) return [];
  const cleaned = list
    .map((item) => normalizeCourierAddress(item))
    .filter((item) => item.fullAddress || item.pincode || item.name || item.phone);

  if (cleaned.length === 0) return [];

  let foundDefault = false;
  for (const item of cleaned) {
    if (item.isDefault && !foundDefault) {
      foundDefault = true;
    } else {
      item.isDefault = false;
    }
  }
  if (!foundDefault) {
    cleaned[0].isDefault = true;
  }

  // Sort so default appears first
  return cleaned.sort((a, b) => (a.isDefault === b.isDefault ? 0 : a.isDefault ? -1 : 1));
}

/**
 * Build pre-filled defaults when adding a new courier address for a patient.
 */
export function buildDefaultDraft(patient = {}) {
  return {
    id: '',
    name: toTitleCase(patient.name || ''),
    fullAddress: '',
    pincode: '',
    phone: String(patient.phone || '').trim(),
    isDefault: !Array.isArray(patient.courierAddresses) || patient.courierAddresses.length === 0
  };
}

/**
 * Insert or update an address in the list.
 */
export function upsertCourierAddress(existingList, draft) {
  const list = normalizeCourierAddressList(existingList);
  const item = normalizeCourierAddress(draft);

  const idx = list.findIndex((x) => x.id === item.id);
  if (idx >= 0) {
    list[idx] = item;
  } else {
    list.push(item);
  }

  if (item.isDefault) {
    for (const entry of list) {
      entry.isDefault = entry.id === item.id;
    }
  }

  return normalizeCourierAddressList(list);
}

/**
 * Mark a specific address ID as default.
 */
export function setDefaultCourierAddress(existingList, addressId) {
  const list = normalizeCourierAddressList(existingList).map((item) => ({
    ...item,
    isDefault: item.id === addressId
  }));
  return normalizeCourierAddressList(list);
}

/**
 * Remove an address ID from the list.
 */
export function removeCourierAddress(existingList, addressId) {
  const list = normalizeCourierAddressList(existingList).filter((item) => item.id !== addressId);
  return normalizeCourierAddressList(list);
}

/**
 * Format a clean multi-line block for pasting into courier / Shiprocket forms.
 */
export function formatCourierCopyText(addr) {
  const a = normalizeCourierAddress(addr);
  const lines = [];
  if (a.name) lines.push(a.name);
  if (a.fullAddress) lines.push(a.fullAddress);
  if (a.pincode) lines.push(`Pincode: ${a.pincode}`);
  if (a.phone) lines.push(`Mobile: ${a.phone}`);
  return lines.join('\n');
}