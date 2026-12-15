import Link from "next/link";
import { CircleUser } from "lucide-react";
import { Container } from "@/site/ui/container";
import { Hero } from "@/site/ui/hero";
import MagicLinkForm from "@/app/(organisers)/_components/magic-link-form";
import SignOutButton from "@/app/(organisers)/_components/sign-out-button";

export const PORTAL_TITLE = "Church bookings - The Assembly Rooms";

/**
 * What a portal page shows instead of itself when the visitor can't use
 * it: the sign-in form when nobody is signed in, or a short "no access"
 * note when they're signed in without a church role. Pages call this
 * with the result of `getChurchSession()` and return it when non-null.
 */
export function portalGate(ctx, callbackURL = "/assemble") {
	if (!ctx) {
		return (
			<>
				<Hero
					height="short"
					kicker="Assemble Church"
					title="Church room bookings."
					subtitle="See when the rooms are free and book them for church use. No password needed - we'll email you a sign-in link."
				/>
				<Container className="pt-6 pb-12 lg:pb-16">
					<MagicLinkForm
						callbackURL={callbackURL}
						heading="Sign in to book"
						body="Use the email address you were added with. We'll send a one-click sign-in link."
					/>
				</Container>
			</>
		);
	}
	if (!ctx.canBook) {
		return (
			<>
				<Hero height="short" kicker="Assemble Church" title="You don't have church booking access." />
				<Container className="pt-6 pb-12 lg:pb-16 space-y-4 max-w-xl">
					<p className="text-muted-foreground">
						You&apos;re signed in as <span className="text-foreground">{ctx.user.email}</span>, but that
						address hasn&apos;t been added as a church booker. Ask Sally or one of the church admins to
						add you, then sign in again.
					</p>
					<SignOutButton redirectTo="/assemble" />
				</Container>
			</>
		);
	}
	return null;
}

/** Pill nav across the top of every portal page. */
export function PortalNav({ current, ctx }) {
	const pills = [
		{ key: "calendar", href: "/assemble", label: "Calendar" },
		{ key: "bookings", href: "/assemble/bookings", label: "Bookings" },
		...(ctx.canManage ? [{ key: "people", href: "/assemble/people", label: "People" }] : []),
	];
	return (
		<div className="flex flex-wrap items-center justify-between gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<nav className="inline-flex items-center gap-1 rounded-full border border-foreground/10 bg-card p-1 text-sm">
					{pills.map((p) => (
						<Link
							key={p.key}
							href={p.href}
							aria-current={current === p.key ? "page" : undefined}
							className={`rounded-full px-4 py-1.5 transition ${
								current === p.key ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
							}`}
						>
							{p.label}
						</Link>
					))}
				</nav>
				<Link
					href="/assemble/new"
					className="rounded-full bg-primary text-primary-foreground px-4 py-2 text-sm font-medium hover:bg-primary/90"
				>
					New booking
				</Link>
			</div>
			<div className="inline-flex items-center gap-2 text-sm">
				<CircleUser className="size-4 text-muted-foreground" aria-hidden />
				<span className="text-foreground/85 truncate max-w-60">{ctx.user.email}</span>
				<span className="text-foreground/30" aria-hidden>·</span>
				<SignOutButton redirectTo="/assemble" />
			</div>
		</div>
	);
}

/** Short page header used inside the portal (the big Hero is for sign-in). */
export function PortalHeader({ kicker = "Church bookings", title, subtitle }) {
	return (
		<div className="space-y-1">
			<div className="text-xs uppercase tracking-[0.24em] text-primary font-medium">{kicker}</div>
			<h1 className="font-display text-3xl tracking-tight">{title}</h1>
			{subtitle && <p className="text-muted-foreground">{subtitle}</p>}
		</div>
	);
}
