// ============================================================
// Smart Multi-Word Patient Search & Token Engine
// Matches first, middle, 4th/last name, any case, irregular
// spaces/punctuation, out-of-order tokens, and phone digits.
// ============================================================

/**
 * Normalizes names/queries for token matching:
 * lowercase, punctuation -> space, collapses whitespace.
 */
export function normalizeSearchText(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeDigits(str) {
  return String(str || '').replace(/\D/g, '');
}

/**
 * Generates normalized word + phone tokens to persist on Firestore `patients` docs
 * (future-proof for server-side `array-contains` indexing).
 */
export function buildSearchTokens(name, phone = '') {
  const words = normalizeSearchText(name)
    .split(' ')
    .filter(Boolean);
  const digits = normalizeDigits(phone);
  const tokens = new Set(words);
  if (digits) {
    tokens.add(digits);
    if (digits.length > 10) tokens.add(digits.slice(-10));
  }
  return [...tokens];
}

/**
 * Computes a relevance score (> 0 if matching, 0 if not matching) for a patient
 * against a raw search query. Supports multi-word out-of-order tokens and digits.
 */
export function scorePatientMatch(patient, rawQuery) {
  if (!patient) return 0;

  const normQuery = normalizeSearchText(rawQuery);
  const queryDigits = normalizeDigits(rawQuery);
  if (!normQuery && !queryDigits) return 1;

  const normName = normalizeSearchText(patient.name_lower || patient.name || '');
  const nameWords = normName ? normName.split(' ').filter(Boolean) : [];
  const phoneDigits = normalizeDigits(patient.phone || '');

  // Purely numeric query (e.g. "4508" or "9620064508")
  const tokens = normQuery ? normQuery.split(' ').filter(Boolean) : [];
  const allNumericTokens = tokens.length > 0 && tokens.every((t) => /^\d+$/.test(t));

  if (allNumericTokens && queryDigits) {
    if (!phoneDigits) {
      // Also allow numeric tokens inside rare names if any
      const textHit = tokens.every((t) => nameWords.some((w) => w.includes(t)));
      return textHit ? 150 : 0;
    }
    if (phoneDigits === queryDigits || (queryDigits.length >= 10 && phoneDigits.endsWith(queryDigits.slice(-10)))) {
      return 1000;
    }
    if (phoneDigits.startsWith(queryDigits)) return 700;
    if (phoneDigits.includes(queryDigits)) return 450;
    return 0;
  }

  if (tokens.length === 0) return 0;

  // Every token in the query must match at least one word in the name (or phone digits if token is numeric >= 3 digits)
  let prefixWordHits = 0;
  let exactWordHits = 0;
  let firstWordBonus = 0;

  for (let ti = 0; ti < tokens.length; ti++) {
    const qt = tokens[ti];
    let bestTokenScore = 0;

    for (let wi = 0; wi < nameWords.length; wi++) {
      const w = nameWords[wi];
      if (w === qt) {
        bestTokenScore = Math.max(bestTokenScore, wi === 0 && ti === 0 ? 140 : 120);
      } else if (w.startsWith(qt)) {
        bestTokenScore = Math.max(bestTokenScore, wi === 0 && ti === 0 ? 105 : 85);
      } else if (w.includes(qt)) {
        bestTokenScore = Math.max(bestTokenScore, 45);
      }
    }

    if (bestTokenScore === 0 && /^\d{3,}$/.test(qt) && phoneDigits.includes(qt)) {
      bestTokenScore = 60;
    }

    if (bestTokenScore === 0) return 0;

    if (bestTokenScore >= 120) exactWordHits++;
    if (bestTokenScore >= 85) prefixWordHits++;
    if (ti === 0 && bestTokenScore >= 105) firstWordBonus += 35;
  }

  let score = 200 + prefixWordHits * 60 + exactWordHits * 50 + firstWordBonus;

  if (normName === normQuery) {
    score += 500;
  } else if (normName.startsWith(normQuery)) {
    score += 180;
  } else if (normName.includes(normQuery)) {
    score += 80;
  }

  // Slight preference for tighter/shorter names when relevance ties
  score -= Math.min(nameWords.length, 8);
  return score;
}

/**
 * Filters and ranks a list of patients using multi-word case-insensitive search.
 */
export function filterAndRankPatients(patients, rawQuery, { limit = 50, excludeId = null } = {}) {
  const list = Array.isArray(patients) ? patients : [];
  const normQuery = normalizeSearchText(rawQuery);
  const queryDigits = normalizeDigits(rawQuery);

  if (!normQuery && !queryDigits) {
    const out = [];
    for (const p of list) {
      if (!p || p.deleted === true || (excludeId && p.id === excludeId)) continue;
      out.push(p);
      if (out.length >= limit) break;
    }
    return out;
  }

  const scored = [];
  for (const p of list) {
    if (!p || p.deleted === true || (excludeId && p.id === excludeId)) continue;
    const score = scorePatientMatch(p, rawQuery);
    if (score > 0) scored.push({ p, score });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (a.p.name || '').localeCompare(b.p.name || '')
  );

  return scored.slice(0, limit).map((x) => x.p);
}
