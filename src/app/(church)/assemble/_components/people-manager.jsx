"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/shadcn/components/ui/button";
import { Input } from "@/shadcn/components/ui/input";
import { Label } from "@/shadcn/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/shadcn/components/ui/select";
import ConfirmDialog from "@/global/ui/components/confirm-dialog";
import { addChurchUserAction, removeChurchUserAction, setChurchUserRoleAction } from "../actions";

const ROLE_LABELS = { church_booker: "Booker", church_admin: "Church admin" };

function fullName(p) {
	return [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email;
}

export default function PeopleManager({ people, currentUserId }) {
	const router = useRouter();
	const [form, setForm] = useState({ first_name: "", last_name: "", email: "", role: "church_booker" });
	const [busy, setBusy] = useState(false);
	const [removing, setRemoving] = useState(null);

	async function add(e) {
		e.preventDefault();
		setBusy(true);
		try {
			const res = await addChurchUserAction(form);
			if (res.error) return toast.error(res.error);
			toast.success(
				res.welcome_error
					? `${form.first_name} added, but the welcome email didn't send - tell them to sign in at /assemble.`
					: `${form.first_name} added and emailed.`,
			);
			setForm({ first_name: "", last_name: "", email: "", role: "church_booker" });
			router.refresh();
		} finally {
			setBusy(false);
		}
	}

	async function changeRole(p, role) {
		const res = await setChurchUserRoleAction({ user_id: p.id, role });
		if (res.error) return toast.error(res.error);
		toast.success(`${fullName(p)} is now ${role === "church_admin" ? "a church admin" : "a booker"}.`);
		router.refresh();
	}

	async function remove() {
		const res = await removeChurchUserAction({ user_id: removing.id });
		if (res.error) return toast.error(res.error);
		toast.success(`${fullName(removing)} can no longer book.`);
		router.refresh();
	}

	return (
		<div className="space-y-8">
			<ul className="divide-y rounded-xl border border-foreground/10 bg-card">
				{people.length === 0 && <li className="p-5 text-sm text-muted-foreground">Nobody yet - add the first booker below.</li>}
				{people.map((p) => (
					<li key={p.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
						<div className="min-w-0">
							<div className="font-medium">
								{fullName(p)}
								{p.id === currentUserId && <span className="text-muted-foreground font-normal"> (you)</span>}
							</div>
							<div className="text-sm text-muted-foreground truncate">{p.email}</div>
						</div>
						<div className="flex items-center gap-2">
							<Select value={p.role} onValueChange={(v) => changeRole(p, v)} disabled={p.id === currentUserId}>
								<SelectTrigger className="w-40">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{Object.entries(ROLE_LABELS).map(([k, label]) => (
										<SelectItem key={k} value={k}>
											{label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							{p.id !== currentUserId && (
								<Button variant="outline" size="sm" className="text-destructive" onClick={() => setRemoving(p)}>
									Remove
								</Button>
							)}
						</div>
					</li>
				))}
			</ul>

			<form onSubmit={add} className="rounded-xl border border-foreground/10 bg-card p-6 space-y-4">
				<h2 className="font-medium">Add someone</h2>
				<div className="grid gap-4 sm:grid-cols-2">
					<div className="space-y-2">
						<Label htmlFor="first_name">First name</Label>
						<Input id="first_name" required value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} />
					</div>
					<div className="space-y-2">
						<Label htmlFor="last_name">Last name</Label>
						<Input id="last_name" value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} />
					</div>
					<div className="space-y-2">
						<Label htmlFor="email">Email</Label>
						<Input id="email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
					</div>
					<div className="space-y-2">
						<Label>Access</Label>
						<Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v })}>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{Object.entries(ROLE_LABELS).map(([k, label]) => (
									<SelectItem key={k} value={k}>
										{label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				</div>
				<p className="text-xs text-muted-foreground">
					They&apos;ll get an email telling them how to sign in. No password - they sign in with a link sent to this address.
				</p>
				<div className="flex justify-end">
					<Button type="submit" disabled={busy}>
						{busy ? "Adding…" : "Add"}
					</Button>
				</div>
			</form>

			<ConfirmDialog
				open={!!removing}
				onOpenChange={(o) => !o && setRemoving(null)}
				title={removing ? `Remove ${fullName(removing)}?` : ""}
				description="They won't be able to book any more. Bookings they've made stay as they are."
				confirmLabel="Remove"
				destructive
				onConfirm={remove}
			/>
		</div>
	);
}
