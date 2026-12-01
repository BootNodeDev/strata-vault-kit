import { type RoleName } from "./accounts.js"
import { KYC_TOPIC } from "./claims.js"
import { type ContractName, type WasmName } from "./deployment.js"
import { type OracleConfig, type VaultConfig } from "./network.js"

// MIN_WIND_DOWN_DELAY in contracts/async-vault/src/wind_down.rs: the value a deploy leaves.
export const WIND_DOWN_DELAY_SECS = 7n * 24n * 60n * 60n

export const COMPLIANCE_HOOKS = ["Transferred", "Created", "Destroyed"] as const

/** Members of each role that has any, by role name. */
export type RoleMembers = Record<string, string[]>

/** What the chain says about every setting the setup key could change while setup was open. */
export interface SetFacts {
	vault: {
		roles: RoleMembers
		custodian: string | undefined
		notice: bigint
		minEpochDuration: bigint | undefined
		depositCap: bigint | undefined
		windDownDelay: bigint
		windDownProposed: boolean
		paused: boolean
		asset: string
		shareToken: string
		oracle: string
		pendingChanges: number
	}
	oracle: {
		roles: RoleMembers
		vault: string | undefined
		config: OracleConfig
		paused: boolean
		hasReport: boolean
		// What `clear_latest` keeps of a removed report; the next report waits from it.
		cleared: boolean
		pendingChanges: number
	}
	token: {
		roles: RoleMembers
		vault: string | undefined
		compliance: string
		identityVerifier: string
		totalSupply: bigint
		paused: boolean
		// Only the addresses the comparison names: freezes cannot be listed.
		frozen: string[]
		pendingChanges: number
	}
	compliance: {
		vault: string | undefined
		linkedTokens: string[]
		modules: Record<(typeof COMPLIANCE_HOOKS)[number], string[]>
		pendingChanges: number
	}
	topics: {
		vault: string | undefined
		topics: number[]
		issuers: string[]
		issuerTopics: Record<string, number[]>
		issuerWasm: string
		pendingChanges: number
	}
	registry: {
		vault: string | undefined
		verifier: string
		compliance: string
		identityWasm: string
		pendingChanges: number
	}
	verifier: {
		vault: string | undefined
		registry: string
		topics: string
		// Every account the verifier's events made a protocol address and did not remove.
		protocolAddresses: string[]
		pendingChanges: number
	}
	feed: { vault: string | undefined; pendingChanges: number }
}

export interface SetExpectation {
	contracts: Record<ContractName, string>
	asset: string
	wasmHashes: Pick<
		Record<WasmName, string>,
		"claim_issuer" | "investor_identity"
	>
	roles: Record<RoleName, string>
	owner: string
	setupKeys: string[]
	oracle: OracleConfig
	vault: VaultConfig
}

const sorted = (values: readonly string[]): string[] => [...values].sort()

function compareRoles(
	where: string,
	actual: RoleMembers,
	expected: RoleMembers,
	setupKeys: readonly string[],
): string[] {
	const names = new Set([...Object.keys(actual), ...Object.keys(expected)])
	const differences: string[] = []
	for (const role of [...names].sort()) {
		const have = sorted(actual[role] ?? [])
		const want = sorted(expected[role] ?? [])
		const extra = have.filter((member) => !want.includes(member))
		const missing = want.filter((member) => !have.includes(member))
		for (const member of extra)
			differences.push(
				setupKeys.includes(member)
					? `${where} role ${role} has the setup key ${member}`
					: `${where} role ${role} has ${member}, which the configuration does not name`,
			)
		for (const member of missing)
			differences.push(
				`${where} role ${role} lacks ${member}, which the configuration names`,
			)
	}
	return differences
}

/** Every way the chain differs from what the deploy set and the configuration names. */
export function setDifferences(
	facts: SetFacts,
	expected: SetExpectation,
): string[] {
	const { contracts, roles } = expected
	const out: string[] = []
	const same = (
		what: string,
		actual: unknown,
		wanted: unknown,
		verb = "is",
	) => {
		const a = JSON.stringify(actual, (_, v: unknown) =>
			typeof v === "bigint" ? v.toString() : v,
		)
		const w = JSON.stringify(wanted, (_, v: unknown) =>
			typeof v === "bigint" ? v.toString() : v,
		)
		if (a !== w)
			out.push(`${what} ${verb} ${a ?? "unset"}, expected ${w ?? "unset"}`)
	}
	const bound = (name: string, vault: string | undefined) =>
		same(`${name}'s vault`, vault, contracts.async_vault)
	const noPending = (name: string, count: number) => {
		if (count > 0) out.push(`${name} has ${count} timelocked change(s) waiting`)
	}

	const { vault } = facts
	out.push(
		...compareRoles(
			"vault",
			vault.roles,
			{
				manager: [roles.manager],
				treasury: [roles.treasury],
				guardian: [roles.guardian],
			},
			expected.setupKeys,
		),
	)
	if ((vault.roles["treasury"] ?? []).includes(expected.owner))
		out.push(
			"the owner holds the vault's treasury role, which the vault refuses as governance",
		)
	same("the vault's custodian", vault.custodian, roles.custodian)
	same("the vault's notice", vault.notice, BigInt(expected.vault.notice_secs))
	same(
		"the vault's minimum epoch duration",
		vault.minEpochDuration,
		BigInt(expected.vault.min_epoch_duration_secs),
	)
	same("the vault's deposit cap", vault.depositCap, undefined)
	same("the vault's wind-down delay", vault.windDownDelay, WIND_DOWN_DELAY_SECS)
	if (vault.windDownProposed) out.push("the vault has a wind-down proposed")
	if (vault.paused) out.push("the vault is paused")
	same("the vault's asset", vault.asset, expected.asset)
	same("the vault's share token", vault.shareToken, contracts.share_token)
	same("the vault's oracle", vault.oracle, contracts.nav_oracle)
	noPending("the vault", vault.pendingChanges)

	const { oracle } = facts
	out.push(
		...compareRoles(
			"oracle",
			oracle.roles,
			{
				attester: [roles.attester],
				guardian: [roles.guardian],
			},
			expected.setupKeys,
		),
	)
	bound("the oracle", oracle.vault)
	same("the oracle's configuration", oracle.config, expected.oracle)
	if (oracle.paused) out.push("the oracle's NAV is paused")
	if (oracle.hasReport)
		out.push("the oracle holds a report, though the deploy leaves none")
	if (oracle.cleared)
		out.push(
			"the oracle keeps a cleared report, though the deploy leaves none: the first report would wait from it",
		)
	noPending("the oracle", oracle.pendingChanges)

	const { token } = facts
	out.push(
		...compareRoles(
			"share token",
			token.roles,
			{
				compliance: [roles.compliance, roles["compliance-backup"]],
				manager: [contracts.async_vault],
			},
			expected.setupKeys,
		),
	)
	bound("the share token", token.vault)
	same(
		"the share token's compliance contract",
		token.compliance,
		contracts.compliance,
	)
	same(
		"the share token's identity verifier",
		token.identityVerifier,
		contracts.identity_verifier,
	)
	same("the share supply", token.totalSupply, 0n)
	if (token.paused) out.push("the share token is paused")
	for (const address of token.frozen)
		out.push(`the share token has ${address} frozen`)
	noPending("the share token", token.pendingChanges)

	const { compliance } = facts
	bound("compliance", compliance.vault)
	same(
		"compliance's linked tokens",
		sorted(compliance.linkedTokens),
		[contracts.share_token],
		"are",
	)
	for (const hook of COMPLIANCE_HOOKS)
		same(`compliance's ${hook} modules`, compliance.modules[hook], [], "are")
	noPending("compliance", compliance.pendingChanges)

	const { topics } = facts
	bound("the claim topics", topics.vault)
	same("the required claim topics", topics.topics, [KYC_TOPIC], "are")
	same(
		"the trusted issuers",
		sorted(topics.issuers),
		[contracts.claim_issuer],
		"are",
	)
	same(
		"the claim issuer's topics",
		topics.issuerTopics[contracts.claim_issuer] ?? [],
		[KYC_TOPIC],
		"are",
	)
	same(
		"the claim topics' issuer code",
		topics.issuerWasm,
		expected.wasmHashes.claim_issuer,
	)
	noPending("the claim topics", topics.pendingChanges)

	const { registry } = facts
	bound("the identity registry", registry.vault)
	same(
		"the identity registry's verifier",
		registry.verifier,
		contracts.identity_verifier,
	)
	same(
		"the identity registry's compliance authority",
		registry.compliance,
		roles.compliance,
	)
	same(
		"the identity registry's identity code",
		registry.identityWasm,
		expected.wasmHashes.investor_identity,
	)
	noPending("the identity registry", registry.pendingChanges)

	const { verifier } = facts
	bound("the identity verifier", verifier.vault)
	same(
		"the identity verifier's registry",
		verifier.registry,
		contracts.identity_registry,
	)
	same(
		"the identity verifier's claim topics",
		verifier.topics,
		contracts.claim_topics,
	)
	same(
		"the identity verifier's protocol addresses",
		sorted(verifier.protocolAddresses),
		[contracts.async_vault],
		"are",
	)
	noPending("the identity verifier", verifier.pendingChanges)

	bound("the SEP-40 feed", facts.feed.vault)
	noPending("the SEP-40 feed", facts.feed.pendingChanges)

	return out
}

/** The addresses whose freeze the comparison asks about: every one the set names. */
export function namedAddresses(expected: SetExpectation): string[] {
	return [
		...new Set([
			...Object.values(expected.roles),
			expected.owner,
			...expected.setupKeys,
		]),
	]
}
