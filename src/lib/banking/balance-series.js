/**
 * Combine per-account balances into one "total cash" line without
 * pretending a missing reading is £0.
 *
 * When an account has no snapshot in a bucket (its bank connection was
 * down), its last known balance carries forward and the bucket is marked
 * `estimated`, with the accounts carried in `stale_account_ids`. An
 * account only counts from its first known balance. A bucket with no
 * reading at all from any account doesn't appear, so the chart bridges it.
 *
 * Pure, so it's unit-tested (`tests/unit/balance-series.test.mjs`).
 *
 * @param {Array<{ bucket_start, bank_account_id, cleared_minor, effective_minor, currency }>} rows
 *   latest snapshot per (bucket, account) inside the range
 * @param {Array<{ bank_account_id, cleared_minor, effective_minor, currency }>} [seeds]
 *   each account's last snapshot before the range
 */
export function carryForwardBalances(rows, seeds = []) {
	const last = new Map(seeds.map((s) => [s.bank_account_id, s]));
	const byBucket = new Map();
	for (const r of rows) {
		const k = new Date(r.bucket_start).getTime();
		if (!byBucket.has(k)) byBucket.set(k, []);
		byBucket.get(k).push(r);
	}
	const out = [];
	for (const k of Array.from(byBucket.keys()).sort((a, b) => a - b)) {
		const fresh = new Set();
		for (const r of byBucket.get(k)) {
			last.set(r.bank_account_id, r);
			fresh.add(r.bank_account_id);
		}
		let cleared = 0;
		let effective = 0;
		let currency = null;
		const stale = [];
		for (const [id, r] of last) {
			cleared += Number(r.cleared_minor) || 0;
			effective += Number(r.effective_minor) || 0;
			currency = currency ?? r.currency;
			if (!fresh.has(id)) stale.push(id);
		}
		out.push({
			bucket_start: byBucket.get(k)[0].bucket_start,
			cleared_minor: cleared,
			effective_minor: effective,
			currency,
			estimated: stale.length > 0,
			stale_account_ids: stale,
		});
	}
	return out;
}
