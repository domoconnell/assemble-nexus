/**
 * Opaque paging cursor for `/api/export/transactions`: base64url of
 * `"<updated_at ISO>|<id>"`. The ISO string carries microseconds (the
 * query reads it with `to_char`) so a row never comes round twice just
 * because JavaScript dates stop at milliseconds.
 */
export function encodeCursor(updatedAt, id) {
	const iso = updatedAt instanceof Date ? updatedAt.toISOString() : String(updatedAt);
	return Buffer.from(`${iso}|${id}`, "utf8").toString("base64url");
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `{ updatedAt, id }` from a cursor string, or `null` when it isn't one
 * of ours (the route answers 400).
 */
export function decodeCursor(str) {
	if (typeof str !== "string" || !str) return null;
	let raw;
	try {
		raw = Buffer.from(str, "base64url").toString("utf8");
	} catch {
		return null;
	}
	const [updatedAt, id, ...rest] = raw.split("|");
	if (rest.length || !ISO_RE.test(updatedAt ?? "") || !UUID_RE.test(id ?? "")) return null;
	return { updatedAt, id };
}
