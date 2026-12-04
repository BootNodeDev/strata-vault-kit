import { type RoleName } from "./accounts.js"
import { KYC_TOPIC } from "./claims.js"
import { type ContractName, type WasmName } from "./deployment.js"
import { type OracleConfig, type VaultConfig } from "./network.js"

// MIN_WIND_DOWN_DELAY in contracts/async-vault/src/wind_down.rs: the value a deploy leaves.
export const WIND_DOWN_DELAY_SECS = 7n * 24n * 60n * 60n

export const COMPLIANCE_HOOKS = ["Transferred", "Created", "Destroyed"] as const

/** Members of each role that has any, by role name. */
export type RoleMembers = Record<string, string[]>

/** The oracle's stored report; times in ledger seconds, the price at 14 decimals. */
export interface StoredReport {
	navPerShare: bigint
	acceptedAt: bigint
	expiresAt: bigint
	proofHash: string
	proofUri: string
}

/** The account whose `nav_attested` event matches the stored report, or why none was found. */
export type ReportPoster =
	{ account: string; ledger: number } | { unknown: string }

/** What `clear_latest` kept; the price is unknown when the removed record held none it could read. */
export interface ClearedMark {
	navPerShare: bigint | undefined
	clearedAt: bigint
}

/** The owner's acceptance of an oracle record it cannot undo, named by its values. */
export interface Acknowledged {
	report?: string
	cleared?: string
}

export const reportValue = (report: StoredReport): string =>
	`${report.navPerShare}@${report.acceptedAt}`

export const clearedValue = (cleared: ClearedMark): string =>
	`${cleared.navPerShare ?? "unknown"}@${cleared.clearedAt}`

const ACKNOWLEDGE_FLAGS = {
	"--accept-report": { key: "report", pattern: /^\d+@\d+$/ },
	"--accept-cleared": { key: "cleared", pattern: /^(\d+|unknown)@\d+$/ },
} as const

/** Reads `--accept-report <price>@<accepted at>` and `--accept-cleared <price>@<cleared at>`. */
export function acknowledgedFrom(argv: readonly string[]): Acknowledged {
	const acknowledged: Acknowledged = {}
	for (const [flag, { key, pattern }] of Object.entries(ACKNOWLEDGE_FLAGS)) {
		const at = argv.indexOf(flag)
		if (at === -1) continue
		const value = argv[at + 1] ?? ""
		if (!pattern.test(value))
			throw new Error(
				`${flag} takes the values the refusal printed, as <price>@<time>, not "${value}"`,
			)
		acknowledged[key] = value
	}
	return acknowledged
}

const NAV_DECIMALS = 14n

const priceOf = (nav: bigint): string => {
	const scale = 10n ** NAV_DECIMALS
	const fraction = (nav % scale).toString().padStart(Number(NAV_DECIMALS), "0")
	return `${nav / scale}.${fraction}`
}

const timeOf = (seconds: bigint): string =>
	`${seconds} (${new Date(Number(seconds) * 1000).toISOString()})`

function posterLines(
	poster: ReportPoster | undefined,
	attesters: string[],
	expected: SetExpectation,
): string[] {
	const holders = `the attester role is held now by ${attesters.join(", ") || "no one"}`
	if (poster === undefined || "unknown" in poster)
		return [
			`Who posted it is unknown: ${poster?.unknown ?? "the oracle's events were not read"}. For reference only, not as the poster: ${holders}.`,
		]
	const configured = expected.roles.attester
	const who =
		poster.account === configured
			? "the configured attester"
			: expected.setupKeys.includes(poster.account)
				? "a setup key"
				: "neither the configured attester nor a setup key"
	return [
		`Posted by ${poster.account} at ledger ${poster.ledger}: ${who}; ${holders}.`,
		...(poster.account === configured
			? []
			: [
					`This report was not posted by the configured attester ${configured}.`,
				]),
	]
}

function reportDifference(
	report: StoredReport,
	poster: ReportPoster | undefined,
	attesters: string[],
	expected: SetExpectation,
): string {
	return [
		`the oracle holds a report, though the deploy leaves none: nav_per_share ${report.navPerShare} (${priceOf(report.navPerShare)} per share), accepted at ${timeOf(report.acceptedAt)}, expires at ${timeOf(report.expiresAt)}, proof hash ${report.proofHash}, proof URI ${report.proofUri || "none"}.`,
		...posterLines(poster, attesters, expected),
		"The owner cannot undo this: clearing a report leaves a cleared mark, and only a new report removes that mark.",
		`Until it expires at ${timeOf(report.expiresAt)}, it keeps the oracle's feed valid. It never prices an epoch: pricing needs a report accepted at or after the epoch's close, and no epoch closes before the vault's setup does. The SEP-40 feed already shows this price to its readers, as it does whenever the oracle is valid and no wind-down is active. What waits for the vault's setup to close is deposits: once it closes, they open while the feed is valid. To keep deposits closed until the owner has finished, for example to set a deposit cap first, let the report expire before signing the vault's last close.`,
		"After it expires, what remains is the tie to the caps: the next report must come at least cooldown_secs after this one and stay within the deviation caps of its price, until a report inside the caps replaces it, or governance pauses the NAV and clears it, after which a report outside the caps waits one governance delay. From then on the cost is time, not funds.",
		`To accept this report and continue, run the hand-over again with --accept-report ${reportValue(report)}`,
	].join("\n    ")
}

function clearedDifference(cleared: ClearedMark): string {
	const price =
		cleared.navPerShare === undefined
			? "an unknown price"
			: `nav_per_share ${cleared.navPerShare} (${priceOf(cleared.navPerShare)} per share)`
	return [
		`the oracle keeps a cleared report, though the deploy leaves none: ${price}, cleared at ${timeOf(cleared.clearedAt)}.`,
		"Who cleared it cannot be read: the clear's event (latest_cleared) carries no account and clear_latest takes no caller. Only the oracle's admin can clear, which was the setup key until the owner accepted the oracle, and the owner after.",
		"The owner cannot undo this: only a new report removes the mark, and that report then stays.",
		"Once setup closes, the next report waits from the clear: cooldown_secs when it is within the caps of the cleared price, the governance delay otherwise or when that price is unknown. The cost is time, not funds.",
		`To accept this mark and continue, run the hand-over again with --accept-cleared ${clearedValue(cleared)}`,
	].join("\n    ")
}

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
		report: StoredReport | undefined
		poster: ReportPoster | undefined
		// What `clear_latest` keeps of a removed report; the next report waits from it.
		cleared: ClearedMark | undefined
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

/** Every way the chain differs from what the deploy set and the configuration names, less an oracle record the owner accepted by its values. */
export function setDifferences(
	facts: SetFacts,
	expected: SetExpectation,
	acknowledged: Acknowledged = {},
): string[] {
	return differencesByContract(facts, expected, acknowledged).flatMap(
		({ differences }) => differences,
	)
}

/** The same differences, grouped by the contract each is on, in the order compared. */
export function differencesByContract(
	facts: SetFacts,
	expected: SetExpectation,
	acknowledged: Acknowledged = {},
): Array<{ contract: ContractName; differences: string[] }> {
	const { contracts, roles } = expected
	const out: string[] = []
	const starts: Array<[ContractName, number]> = []
	const begin = (contract: ContractName) => starts.push([contract, out.length])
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

	begin("async_vault")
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

	begin("nav_oracle")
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
	if (
		oracle.report !== undefined &&
		acknowledged.report !== reportValue(oracle.report)
	)
		out.push(
			reportDifference(
				oracle.report,
				oracle.poster,
				oracle.roles["attester"] ?? [],
				expected,
			),
		)
	if (
		oracle.cleared !== undefined &&
		acknowledged.cleared !== clearedValue(oracle.cleared)
	)
		out.push(clearedDifference(oracle.cleared))
	noPending("the oracle", oracle.pendingChanges)

	begin("share_token")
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

	begin("compliance")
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

	begin("claim_topics")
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

	begin("identity_registry")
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

	begin("identity_verifier")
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

	begin("sep40_feed")
	bound("the SEP-40 feed", facts.feed.vault)
	noPending("the SEP-40 feed", facts.feed.pendingChanges)

	return starts
		.map(([contract, start], index) => ({
			contract,
			differences: out.slice(start, starts[index + 1]?.[1] ?? out.length),
		}))
		.filter(({ differences }) => differences.length > 0)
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
