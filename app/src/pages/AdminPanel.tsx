import { readVaultHealth, shortAddress } from "@stellar-scaffold/app-lib"
import { useQuery } from "@tanstack/react-query"
import React, { Activity, useEffect, useRef } from "react"
import { Navigate, useParams } from "react-router-dom"
import ComplianceSection from "../components/admin/ComplianceSection"
import ConfigurationSection from "../components/admin/ConfigurationSection"
import CycleSection from "../components/admin/CycleSection"
import Disclosure from "../components/admin/Disclosure"
import EmergencySection from "../components/admin/EmergencySection"
import GovernanceSection from "../components/admin/GovernanceSection"
import SurfaceTabs from "../components/admin/SurfaceTabs"
import ExternalLink from "../components/icons/ExternalLink"
import Skeleton from "../components/Skeleton"
import AddressRows, { type AddressRow } from "../components/vault/AddressRows"
import { asyncVault } from "../config/clients"
import { vaultContractId } from "../config/contracts"
import {
	type AdminAddresses,
	type AdminSurface,
	type Grant,
	type RoleHolders,
	SURFACE_LABELS,
	SURFACE_ORDER,
	useAdminAuthority,
} from "../hooks/useAdminAuthority"
import { useWallet } from "../hooks/useWallet"
import typeStyles from "../styles/type.module.css"
import { describeStanding } from "./actions"
import styles from "./AdminPanel.module.css"
import { type HealthRow, healthRows, monitoringCheckUrl } from "./health"

const toAddressRows = (addresses: AdminAddresses): AddressRow[] => [
	{ label: "Vault", address: vaultContractId },
	{ label: "Share token", address: addresses.shareToken },
	{ label: "Oracle", address: addresses.oracle },
	{ label: "Identity verifier", address: addresses.identityVerifier },
]

const isSingleKey = (grant: Grant, wallet: string): boolean =>
	grant.authority === wallet && grant.standing === "signs-alone"

const titleCase = (text: string): string =>
	text.replace(
		/(^|[\s-])(\w)/g,
		(_, gap: string, letter: string) => `${gap}${letter.toUpperCase()}`,
	)

const describeGrant = (grant: Grant, wallet: string): string =>
	isSingleKey(grant, wallet)
		? titleCase(grant.role)
		: `${titleCase(grant.role)} (${describeStanding(grant.standing)})`

const describeRoles = (grants: Grant[], wallet: string): string =>
	`${grants.length === 1 ? "Current role" : "Current roles"}: ${grants
		.map((grant) => describeGrant(grant, wallet))
		.join(" · ")}`

const Contracts: React.FC<{ addresses: AdminAddresses }> = ({ addresses }) => (
	<Disclosure title="Contracts">
		<AddressRows rows={toAddressRows(addresses)} />
	</Disclosure>
)

const HealthCheck: React.FC<{ row: HealthRow }> = ({ row }) => (
	<li className={row.ok ? styles.healthRow : styles.healthRowFailing}>
		<span className={styles.healthCheck}>
			<svg aria-hidden="true" viewBox="0 0 16 16" className={styles.healthIcon}>
				<path d={row.ok ? "M3 8.5l3 3 7-7" : "M4 4l8 8M12 4l-8 8"} />
			</svg>
			<span className={typeStyles.footnote}>
				<span className={styles.srOnly}>{row.ok ? "Pass: " : "Fail: "}</span>
				{row.label}
			</span>
		</span>
		{!row.ok && (
			<a
				className={`${typeStyles.railValue} ${styles.healthLink}`}
				href={monitoringCheckUrl(row.check)}
				target="_blank"
				rel="noreferrer"
			>
				See {row.check}
				<ExternalLink className={styles.healthLinkIcon} />
			</a>
		)}
	</li>
)

const healthSummary = (failing: number): string => {
	if (failing === 0) return "Vault health · All checks pass"
	return `Vault health · ${failing} ${failing === 1 ? "check fails" : "checks fail"}`
}

const VaultHealth: React.FC = () => {
	const { data } = useQuery({
		queryKey: ["vault", "health"],
		queryFn: () => readVaultHealth(asyncVault),
		staleTime: 30_000,
		refetchInterval: 15_000,
	})
	if (data === undefined)
		return <p className={typeStyles.footnote}>Checking vault health…</p>
	if (data.kind !== "value")
		return <p className={typeStyles.footnote}>Vault health unavailable.</p>
	const rows = healthRows(data.value)
	const failing = rows.filter((row) => !row.ok).length
	return (
		<Disclosure title={healthSummary(failing)} open={failing > 0}>
			<ul className={styles.healthRows}>
				{rows.map((row) => (
					<HealthCheck key={row.flag} row={row} />
				))}
			</ul>
		</Disclosure>
	)
}

const SurfaceBody: React.FC<{
	surface: AdminSurface
	active: boolean
	grantedBy: Record<AdminSurface, Grant[]>
	wallet: string
	addresses: AdminAddresses
	holders: RoleHolders
	registryComplianceUnknown: boolean
}> = ({
	surface,
	active,
	grantedBy,
	wallet,
	addresses,
	holders,
	registryComplianceUnknown,
}) => {
	const contracts = <Contracts addresses={addresses} />
	switch (surface) {
		case "cycle":
			return (
				<CycleSection
					grants={grantedBy.cycle}
					wallet={wallet}
					active={active}
					contracts={contracts}
				/>
			)
		case "emergency":
			return (
				<EmergencySection
					grants={grantedBy.emergency}
					wallet={wallet}
					active={active}
					contracts={contracts}
				/>
			)
		case "configuration":
			return (
				<ConfigurationSection
					grants={grantedBy.configuration}
					wallet={wallet}
					active={active}
					contracts={contracts}
				/>
			)
		case "governance":
			return (
				<GovernanceSection
					grants={grantedBy.governance}
					wallet={wallet}
					holders={holders}
					addresses={addresses}
					active={active}
					contracts={contracts}
				/>
			)
		case "compliance":
			return (
				<ComplianceSection
					grants={grantedBy.compliance}
					wallet={wallet}
					addresses={addresses}
					registryComplianceUnknown={registryComplianceUnknown}
					active={active}
					contracts={contracts}
				/>
			)
	}
}

const HeldSurfaces: React.FC<{
	held: AdminSurface[]
	grantedBy: Record<AdminSurface, Grant[]>
	wallet: string
	addresses: AdminAddresses
	holders: RoleHolders
	registryComplianceUnknown: boolean
}> = ({
	held,
	grantedBy,
	wallet,
	addresses,
	holders,
	registryComplianceUnknown,
}) => {
	const { surface } = useParams()
	const active = held.find((candidate) => candidate === surface)
	const headingRef = useRef<HTMLHeadingElement>(null)
	const shownSurface = useRef<AdminSurface | undefined>(undefined)

	useEffect(() => {
		if (active === undefined) return
		const previous = shownSurface.current
		if (
			previous !== undefined &&
			previous !== active &&
			held.includes(previous)
		) {
			headingRef.current?.focus()
		}
		shownSurface.current = active
	}, [active, held])

	if (active === undefined) return <Navigate replace to={`/admin/${held[0]}`} />

	return (
		<div className={styles.surfaces}>
			<SurfaceTabs surfaces={held} />
			{held.map((surface) => (
				<section
					key={surface}
					aria-label={SURFACE_LABELS[surface]}
					hidden={surface !== active}
					className={styles.surface}
				>
					<h2
						ref={surface === active ? headingRef : undefined}
						tabIndex={-1}
						className={styles.srOnly}
					>
						{SURFACE_LABELS[surface]}
					</h2>
					<Activity mode={surface === active ? "visible" : "hidden"}>
						<SurfaceBody
							surface={surface}
							active={surface === active}
							grantedBy={grantedBy}
							wallet={wallet}
							addresses={addresses}
							holders={holders}
							registryComplianceUnknown={registryComplianceUnknown}
						/>
					</Activity>
				</section>
			))}
		</div>
	)
}

const AdminPanel: React.FC = () => {
	const {
		status,
		surfaces,
		grantedBy,
		grants,
		signersUnknown,
		signersLoading,
		registryComplianceUnknown,
		addresses,
		holders,
	} = useAdminAuthority()
	const { address } = useWallet()
	const held = SURFACE_ORDER.filter((surface) => surfaces.has(surface))

	return (
		<div className={styles.page}>
			<h1 className={typeStyles.sectionHead}>Operations Console</h1>

			{status === "ready" && address !== undefined && (
				<p className={typeStyles.footnote}>
					{shortAddress(address)}
					{grants.length > 0 ? ` · ${describeRoles(grants, address)}` : ""}
				</p>
			)}

			{status === "ready" && signersUnknown && (
				<p className={typeStyles.footnote}>Signer lookup unavailable.</p>
			)}

			{status === "ready" && signersLoading && (
				<p className={typeStyles.footnote}>Checking signers…</p>
			)}

			{status === "ready" && <VaultHealth />}

			{status === "disconnected" && (
				<p className={typeStyles.body}>
					Connect a wallet to operate this vault.
				</p>
			)}

			{status === "checking" && (
				<div className={styles.pending}>
					<Skeleton className={styles.pendingLine} />
					<Skeleton className={styles.pendingLine} />
				</div>
			)}

			{status === "unreadable" && (
				<p className={typeStyles.body}>
					Could not read the vault's authorities.
				</p>
			)}

			{status === "ready" && held.length === 0 && (
				<>
					<p className={typeStyles.body}>
						This address holds no authority on this vault.
					</p>
					<Contracts addresses={addresses} />
				</>
			)}

			{status === "ready" && held.length > 0 && (
				<HeldSurfaces
					held={held}
					grantedBy={grantedBy}
					wallet={address ?? ""}
					addresses={addresses}
					holders={holders}
					registryComplianceUnknown={registryComplianceUnknown}
				/>
			)}
		</div>
	)
}

export default AdminPanel
