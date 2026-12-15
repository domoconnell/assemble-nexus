/**
 * Pure helpers for bank auto-matching (`auto-match.js`). No database here,
 * so the rules can be unit-tested against real-looking bank lines.
 */

const STOP = new Set([
	"THE", "AND", "LTD", "LIMITED", "LLP", "INC", "CHARITY", "CIC", "TRUST", "CHURCH", "TENANT",
]);
// Words skipped when building an acronym: "Associated Board of the Royal
// Schools of Music" is ABRSM, not ABOTRSOM.
const ACRONYM_SKIP = new Set(["OF", "THE", "AND", "FOR", "IN", "AT", "ON", "&"]);

export function canon(s) {
	return String(s ?? "")
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "");
}

/** Upper-cased alphanumeric words of a bank line's reference + payee name. */
export function words(...parts) {
	return parts
		.filter(Boolean)
		.join(" ")
		.toUpperCase()
		.split(/[^A-Z0-9]+/)
		.filter(Boolean);
}

/**
 * Initials of an organisation name, when it has at least two significant
 * words. Payers often use the acronym ("ABRSM10007150", "Newark AA") rather
 * than the name we hold.
 */
export function acronym(name) {
	const parts = String(name ?? "")
		.toUpperCase()
		.split(/[^A-Z0-9&]+/)
		.filter((w) => w && !ACRONYM_SKIP.has(w));
	if (parts.length < 2) return null;
	return parts.map((w) => w[0]).join("");
}

/**
 * Name signals for a candidate invoice / booking payment: 3+ char tokens
 * from the organisation, contact and customer names (substring-tested
 * against the canonicalised haystack), plus the organisation's acronym
 * (word-tested, see `hasNameSignal`).
 */
export function nameSignals(cand) {
	const seen = new Set();
	const tokens = [];
	const sources = [
		cand.organisation_name,
		cand.contact_first_name,
		cand.contact_last_name,
		// Bookings carry the legacy customer free-text fallback (typed at
		// booking time, may still be the only identity link for older rows
		// that pre-date the CRM org).
		cand.customer_first_name,
		cand.customer_last_name,
		cand.customer_organisation,
	];
	for (const raw of sources) {
		if (!raw) continue;
		for (const piece of String(raw).split(/\s+/)) {
			const c = canon(piece);
			if (c.length < 3 || STOP.has(c) || seen.has(c)) continue;
			seen.add(c);
			tokens.push(c);
		}
	}
	const acronyms = [cand.organisation_name, cand.customer_organisation]
		.map(acronym)
		.filter(Boolean);
	return { tokens, acronyms: Array.from(new Set(acronyms)) };
}

/**
 * Does this bank line name the candidate's payer? Any of:
 *   - a name token appears in the reference/payee (substring),
 *   - the organisation's acronym is a word of the reference/payee (a two
 *     letter acronym must be the whole word; longer ones may prefix a
 *     membership number, as in "ABRSM10007150"),
 *   - the payer has paid this organisation before (`knownPayerKeys`).
 */
export function hasNameSignal(tx, cand, { knownPayerKeys } = {}) {
	const haystack = canon(`${tx.reference ?? ""} ${tx.counterparty_name ?? ""}`);
	const { tokens, acronyms } = cand.signals ?? nameSignals(cand);
	if (haystack && tokens.some((t) => haystack.includes(t))) return true;
	if (acronyms.length) {
		const ws = words(tx.reference, tx.counterparty_name);
		for (const a of acronyms) {
			if (ws.some((w) => (a.length <= 2 ? w === a : w.startsWith(a)))) return true;
		}
	}
	if (knownPayerKeys && cand.organisation_id) {
		const known = knownPayerKeys.get(cand.organisation_id);
		if (known && payeeKeys(tx).some((k) => known.has(k))) return true;
	}
	return false;
}

/**
 * Stable identities for the other side of a bank line, most specific
 * first: the account number, Monzo's merchant group, then the name.
 */
export function payeeKeys(tx) {
	const keys = [];
	const acct = String(tx.counterparty_account ?? "").replace(/[\s-]/g, "");
	if (acct) keys.push(`acct:${acct}`);
	const group = tx.raw_payload?.merchant?.group_id;
	if (group) keys.push(`merchant:${group}`);
	const name = canon(tx.counterparty_name);
	if (name.length >= 3) keys.push(`name:${name}`);
	return keys;
}

/**
 * Pick which of a booking's payments a bank line that quotes the booking
 * reference should be linked to. Returns `{ payment, markPaid }` or null.
 *
 * In order: an unpaid payment of exactly this amount; the oldest unpaid
 * payment; a paid payment of this amount with no bank line yet; the latest
 * paid payment (part of a split or a top-up); and for a booking whose
 * payments were all removed (cancelled), its latest removed payment, so
 * the money still reads against the booking it was for.
 *
 * `markPaid` is only true when the line covers an unpaid payment in full.
 *
 * @param {Array<{ id, amount_cents, paid_at, deleted_at, created_at, linked }>} payments
 */
export function pickBookingPaymentForRef(payments, amountMinor) {
	const live = payments.filter((p) => !p.deleted_at);
	const byCreated = (a, b) => new Date(a.created_at) - new Date(b.created_at);
	const unpaid = live.filter((p) => !p.paid_at).sort(byCreated);
	const exactUnpaid = unpaid.find((p) => p.amount_cents === amountMinor);
	if (exactUnpaid) return { payment: exactUnpaid, markPaid: true };
	if (unpaid.length) {
		const p = unpaid[0];
		return { payment: p, markPaid: amountMinor >= p.amount_cents };
	}
	const paid = live.filter((p) => p.paid_at).sort(byCreated);
	const exactPaidUnlinked = paid.find((p) => p.amount_cents === amountMinor && !p.linked);
	if (exactPaidUnlinked) return { payment: exactPaidUnlinked, markPaid: false };
	if (paid.length) return { payment: paid[paid.length - 1], markPaid: false };
	const removed = payments.filter((p) => p.deleted_at).sort(byCreated);
	if (removed.length) return { payment: removed[removed.length - 1], markPaid: false };
	return null;
}

/**
 * Learn "same payee as last time" rules from outgoing lines an admin has
 * already explained. For each payee key, look at its most recent
 * `lookback` explained lines; if they all point at the same recurring cost
 * item, or the same expense category, that's the rule. Disagreement means
 * no rule, so the admin decides.
 *
 * @param {Array<{ keys: string[], at: Date|string, target: { kind: "recurring"|"expense", id: string } & object }>} history
 * @returns {Map<string, object>} payee key -> target of the most recent line
 */
export function learnPayeeRules(history, { lookback = 3 } = {}) {
	const byKey = new Map();
	const sorted = history.slice().sort((a, b) => new Date(b.at) - new Date(a.at));
	for (const h of sorted) {
		for (const k of h.keys) {
			const list = byKey.get(k) ?? [];
			if (list.length < lookback) list.push(h.target);
			byKey.set(k, list);
		}
	}
	const rules = new Map();
	for (const [k, targets] of byKey) {
		const first = targets[0];
		if (targets.every((t) => t.kind === first.kind && t.id === first.id)) rules.set(k, first);
	}
	return rules;
}

/** The rule for a bank line, trying its most specific payee key first. */
export function ruleFor(tx, rules) {
	for (const k of payeeKeys(tx)) {
		const r = rules.get(k);
		if (r) return r;
	}
	return null;
}
