import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/utils/auth/server-guard";
import { getUserAccess, hasAnyRole } from "@/utils/auth/rbac";
import { requireCurrentVenue } from "@/db/queries/venue";
import { getBankAccountById } from "@/db/queries/bank";
import { connectionHealth } from "@/lib/banking/connection-health.js";
import CheckButton from "./_check-button";

export const dynamic = "force-dynamic";

const dateFmt = new Intl.DateTimeFormat("en-GB", {
	weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London",
});

/**
 * Renew a bank connection from a phone: the page the reminder email links
 * to. Deliberately outside the admin shell, one job per screen:
 *
 *   1. status + "Renew with Monzo" (off to Monzo with state
 *      `nexus:<id>:renew`; the bank-accounts settings page swaps the code
 *      for tokens and sends us back with ?step=approve),
 *   2. "approve it in the Monzo app" + "I've approved it", which syncs
 *      and reports back (`_check-button.jsx`).
 */
export default async function RenewBankConnectionPage({ params, searchParams }) {
	const { id } = await params;
	const sp = await searchParams;
	const self = `/bank/renew/${id}`;

	const session = await getServerSession();
	if (!session?.user) redirect(`/auth/login?callbackURL=${encodeURIComponent(self)}`);
	const access = await getUserAccess(session.user.id);
	if (!hasAnyRole(access, ["admin", "staff"])) redirect("/");

	const venue = await requireCurrentVenue();
	const account = await getBankAccountById(id, { venueId: venue.id });
	if (!account) {
		return (
			<Shell title="Account not found">
				<p>This bank account isn&apos;t connected any more.</p>
				<SettingsLink />
			</Shell>
		);
	}

	const step = typeof sp?.step === "string" ? sp.step : null;
	const errorMsg = typeof sp?.msg === "string" ? sp.msg : null;
	const health = connectionHealth(account);
	const isMonzo = account.provider === "monzo";
	const creds = account.credentials ?? {};

	if (step === "approve") {
		return (
			<Shell title="Nearly there">
				<p>
					Open the <strong>Monzo app</strong>. There&apos;s a card asking you to allow access
					for Nexus: tap <strong>Approve</strong>.
				</p>
				<p className="text-muted-foreground text-sm">Then come back here and check it worked.</p>
				<CheckButton accountId={account.id} />
			</Shell>
		);
	}

	const status =
		health.status === "down"
			? { tone: "text-destructive", text: `Not syncing. ${health.reason ?? ""}` }
			: health.status === "expiring"
				? {
					tone: "text-amber-600 dark:text-amber-400",
					text: `Expires ${health.daysLeft <= 1 ? "tomorrow" : `in ${health.daysLeft} days`}${
						account.auth_expires_at ? ` (${dateFmt.format(new Date(account.auth_expires_at))})` : ""
					}.`,
				}
				: {
					tone: "text-emerald-600 dark:text-emerald-400",
					text: account.auth_expires_at
						? `Connected until ${dateFmt.format(new Date(account.auth_expires_at))}.`
						: "Connected.",
				};

	let authoriseUrl = null;
	if (isMonzo && creds.client_id && creds.redirect_uri) {
		const q = new URLSearchParams({
			client_id: creds.client_id,
			redirect_uri: creds.redirect_uri,
			response_type: "code",
			state: `nexus:${account.id}:renew`,
		});
		authoriseUrl = `https://auth.monzo.com/?${q}`;
	}

	return (
		<Shell title={account.label}>
			{step === "error" && (
				<p className="text-destructive text-sm">That didn&apos;t work: {errorMsg || "Monzo didn't accept it."} Try again.</p>
			)}
			<p className={`font-medium ${status.tone}`}>{status.text}</p>
			{authoriseUrl ? (
				<>
					<p className="text-sm text-muted-foreground">
						Monzo will ask for your email and send you a link; open it on this phone, then come
						back here.
					</p>
					<a
						href={authoriseUrl}
						className="block w-full text-center rounded-lg bg-foreground text-background font-semibold py-4 text-lg"
					>
						Renew with Monzo
					</a>
				</>
			) : (
				<p className="text-sm">
					{isMonzo
						? "This account is missing its Monzo app details. Fix it in bank settings."
						: "This connection is renewed in bank settings."}
				</p>
			)}
			<SettingsLink />
		</Shell>
	);
}

function Shell({ title, children }) {
	return (
		<main className="mx-auto max-w-md px-4 py-10 space-y-5">
			<div className="text-[11px] uppercase tracking-[0.2em] text-muted-foreground">Nexus · Bank connection</div>
			<h1 className="text-2xl font-semibold">{title}</h1>
			{children}
		</main>
	);
}

function SettingsLink() {
	return (
		<p className="pt-4 text-sm">
			<Link href="/admin/settings/bank-accounts" className="text-muted-foreground underline underline-offset-2">
				Bank settings
			</Link>
		</p>
	);
}
