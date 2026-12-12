import crypto from "node:crypto";

/**
 * Bearer-token gate for the read-only export API that Assemble Data (the
 * church's finance platform) pulls from. One shared token lives in the
 * `NEXUS_EXPORT_TOKEN` env var on App Platform and in Assemble Data's
 * Nexus connection.
 *
 * Returns `null` when the request may proceed, otherwise the `Response`
 * to send back: 503 when the token isn't configured (so a missing env var
 * never reads as "wrong token"), 401 for anything else. The comparison is
 * constant-time on equal-length buffers.
 */
export function requireExportToken(request) {
	const token = process.env.NEXUS_EXPORT_TOKEN;
	if (!token) return exportJson(503, { error: "Export not configured" });

	const header = request.headers.get("authorization") || "";
	const match = header.match(/^Bearer\s+(.+)$/i);
	if (!match) return exportJson(401, { error: "Unauthorised" });

	const given = Buffer.from(match[1].trim());
	const expected = Buffer.from(token);
	if (given.length !== expected.length) return exportJson(401, { error: "Unauthorised" });
	if (!crypto.timingSafeEqual(given, expected)) return exportJson(401, { error: "Unauthorised" });
	return null;
}

/**
 * JSON response for the export routes. Never cached: every answer is
 * live ledger data.
 */
export const exportJson = (status, body) =>
	new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
		},
	});
