import { readFileSync } from "node:fs"
import { join, relative } from "node:path"

import {
	Asset,
	AuthClawbackEnabledFlag,
	AuthImmutableFlag,
	AuthRequiredFlag,
	AuthRevocableFlag,
	BASE_FEE,
	Keypair,
	Operation,
	StrKey,
	TransactionBuilder,
	xdr,
	type rpc,
} from "@stellar/stellar-sdk"

import {
	fund,
	ROLE_NAMES,
	submit,
	withBalanceNote,
	type Accounts,
	type RoleName,
	type SetupKeys,
} from "./accounts.js"
import { classicAmount } from "./balances.js"
import {
	PACKAGE_ROOT,
	REPO_ROOT,
	refuseUnreproducibleSource,
	type IssuerFlags,
	type SetPlan,
	type SetStart,
} from "./deployment.js"
import { addressOf, verifyAuthorities, type Authority } from "./multisig.js"
import { assertRpcServes, networkNamed, type Network } from "./network.js"

export const MAINNET_CONFIG_FILE = join(PACKAGE_ROOT, "mainnet.json")
const CONFIG_NAME = relative(REPO_ROOT, MAINNET_CONFIG_FILE)

// The share token's decimals: the vault refuses an asset with other decimals.
const SHARE_DECIMALS = 7

// Governance is converted to a multisig after the hand-over, so the deploy does not gate on it.
const GATED_AUTHORITIES: readonly Authority[] = [
	"guardian",
	"treasury",
	"attester",
	"compliance",
	"compliance-backup",
]

/** Public values only: the deposit asset and the owner's addresses. */
export interface MainnetConfig {
	depositAsset: { code: string; issuer: string }
	// The account that takes the contracts over from the setup key.
	owner: string
	leftoverTo: string
	// The team's demonstration wallets, onboarded with signed claims.
	wallets: string[]
	roles: Record<RoleName, string>
}

/** What the contract at an id says of itself. */
export interface AssetFacts {
	name: string
	decimals: number
}

export type MainnetServer = Pick<
	rpc.Server,
	| "getAccount"
	| "getLedgerEntries"
	| "getLatestLedger"
	| "getNetwork"
	| "sendTransaction"
	| "pollTransaction"
>

const textOf = (value: unknown): string =>
	typeof value === "string" ? value : ""

export function parseMainnetConfig(text: string): MainnetConfig {
	const raw = JSON.parse(text) as {
		depositAsset?: { code?: unknown; issuer?: unknown } | null
		owner?: unknown
		leftoverTo?: unknown
		wallets?: unknown
		roles?: Partial<Record<string, unknown>>
	} | null
	return {
		depositAsset: {
			code: textOf(raw?.depositAsset?.code),
			issuer: textOf(raw?.depositAsset?.issuer),
		},
		owner: textOf(raw?.owner),
		leftoverTo: textOf(raw?.leftoverTo),
		wallets: Array.isArray(raw?.wallets) ? raw.wallets.map(textOf) : [],
		roles: Object.fromEntries(
			ROLE_NAMES.map((name) => [name, textOf(raw?.roles?.[name])]),
		) as Record<RoleName, string>,
	}
}

export function readMainnetConfig(file = MAINNET_CONFIG_FILE): MainnetConfig {
	return parseMainnetConfig(readFileSync(file, "utf8"))
}

function classicAsset({
	code,
	issuer,
}: MainnetConfig["depositAsset"]): Asset | undefined {
	if (!StrKey.isValidEd25519PublicKey(issuer)) return undefined
	try {
		return new Asset(code, issuer)
	} catch {
		return undefined
	}
}

/** The deposit asset's contract id on `net`; undefined unless it names a classic asset. */
const depositAssetId = (
	net: Network,
	depositAsset: MainnetConfig["depositAsset"],
): string | undefined => classicAsset(depositAsset)?.contractId(net.passphrase)

export interface HandoverConfig {
	owner: string
	leftoverTo: string
	roles: Record<RoleName, string>
}

export interface SetupPublicKeys {
	deployer: string
	governance: string
}

export function ownerProblems(
	{ owner, roles }: HandoverConfig,
	setup: SetupPublicKeys,
): string[] {
	if (!StrKey.isValidEd25519PublicKey(owner))
		return ["owner is not an account address (G...)"]
	if (owner === setup.deployer || owner === setup.governance)
		return ["owner is a setup key the harness holds"]
	return (["treasury", "compliance"] as const)
		.filter((role) => roles[role] === owner)
		.map(
			(role) => `owner is roles.${role}, which the vault refuses as governance`,
		)
}

// The pairs the vault's constructor refuses as one address (RolesNotDistinct).
const DISTINCT_ROLES = [
	["treasury", "guardian"],
	["compliance", "treasury"],
] as const

/** What makes the configuration unusable, known before any read. */
export function configProblems(
	config: MainnetConfig,
	keys: SetupKeys,
): string[] {
	const account = (value: string) => StrKey.isValidEd25519PublicKey(value)
	const setupKey = (value: string) =>
		value === keys.deployer.publicKey() || value === keys.governance.publicKey()
	const problems: string[] = []
	if (classicAsset(config.depositAsset) === undefined)
		problems.push(
			"depositAsset.code and depositAsset.issuer do not name a classic asset",
		)
	if (!account(config.leftoverTo))
		problems.push(
			"leftoverTo is not an account address (G...): the deployer's leftover XLM is merged into it",
		)
	else if (setupKey(config.leftoverTo))
		problems.push(
			"leftoverTo is a setup key: the deployer's leftover must leave the harness's keys",
		)
	for (const name of ROLE_NAMES) {
		const address = config.roles[name]
		if (!account(address)) problems.push(`roles.${name} is not an address`)
		else if (setupKey(address))
			problems.push(`roles.${name} is a setup key the harness holds`)
	}
	for (const [a, b] of DISTINCT_ROLES) {
		if (account(config.roles[a]) && config.roles[a] === config.roles[b])
			problems.push(
				`roles.${a} and roles.${b} are one address, which the vault's constructor refuses`,
			)
	}
	const { compliance } = config.roles
	if (account(compliance) && compliance === config.roles["compliance-backup"])
		problems.push(
			"roles.compliance-backup is roles.compliance: the share token needs a second compliance holder",
		)
	problems.push(
		...ownerProblems(config, {
			deployer: keys.deployer.publicKey(),
			governance: keys.governance.publicKey(),
		}),
	)
	return problems
}

function assetProblems(
	{ code, issuer }: MainnetConfig["depositAsset"],
	id: string,
	facts: AssetFacts | undefined,
): string[] {
	if (facts === undefined)
		return [
			`no contract at ${id}, the Stellar Asset Contract of ${code}:${issuer}: deploy it first (stellar contract asset deploy)`,
		]
	const problems: string[] = []
	if (facts.name !== `${code}:${issuer}`)
		problems.push(
			`the contract at ${id} names itself ${facts.name}, not ${code}:${issuer}`,
		)
	if (facts.decimals !== SHARE_DECIMALS)
		problems.push(
			`the asset has ${facts.decimals} decimals; the vault needs ${SHARE_DECIMALS}, the share token's`,
		)
	return problems
}

// Public keys only: such a key names a role and can never sign for it.
export function roleKeysOf(config: MainnetConfig): Pick<Accounts, RoleName> {
	return Object.fromEntries(
		ROLE_NAMES.map((name) => [name, Keypair.fromPublicKey(config.roles[name])]),
	) as Pick<Accounts, RoleName>
}

export function confirmMainnet(
	argv: readonly string[],
	env: Record<string, string | undefined>,
	commit: string,
	action = "deploy",
): void {
	const at = argv.indexOf("--network")
	if (at === -1 || argv[at + 1] !== "mainnet") {
		throw new Error(
			`a mainnet ${action} needs \`--network mainnet\` on its command line; HARNESS_NETWORK alone does not reach mainnet`,
		)
	}
	const confirmation = env["CONFIRM_MAINNET"]
	if (confirmation === undefined || confirmation === "") {
		throw new Error(
			`a mainnet ${action} asks you to set CONFIRM_MAINNET to the first eight characters of the checked-out commit (\`git rev-parse --short=8 HEAD\`)`,
		)
	}
	if (confirmation !== commit.slice(0, 8)) {
		throw new Error(
			`CONFIRM_MAINNET does not match the checked-out commit: check out the commit this ${action} should run from, and set it again`,
		)
	}
}

// Reads the entry itself: the SDK's account reads turn any failure into "not found".
export async function accountEntry(
	server: Pick<rpc.Server, "getLedgerEntries">,
	address: string,
): Promise<xdr.AccountEntry | undefined> {
	const key = xdr.LedgerKey.account(
		new xdr.LedgerKeyAccount({
			accountId: Keypair.fromPublicKey(address).xdrAccountId(),
		}),
	)
	const [entry] = (await server.getLedgerEntries(key)).entries
	return entry?.val.account()
}

async function balanceOf(
	server: Pick<rpc.Server, "getLedgerEntries">,
	address: string,
): Promise<bigint> {
	const account = await accountEntry(server, address)
	return account === undefined ? 0n : BigInt(account.balance().toString())
}

export function issuerFlagsOf(flags: number): IssuerFlags {
	return {
		authRequired: (flags & AuthRequiredFlag) !== 0,
		authRevocable: (flags & AuthRevocableFlag) !== 0,
		authClawbackEnabled: (flags & AuthClawbackEnabledFlag) !== 0,
		authImmutable: (flags & AuthImmutableFlag) !== 0,
	}
}

/** The issuer's flags, or the problem that kept them from being read. */
export async function readIssuerFlags(
	server: Pick<rpc.Server, "getLedgerEntries">,
	issuer: string,
): Promise<IssuerFlags | string> {
	try {
		const account = await accountEntry(server, issuer)
		if (account === undefined)
			return `the deposit asset's issuer ${issuer} has no account on mainnet, so its flags cannot be read`
		return issuerFlagsOf(account.flags())
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error)
		return `the deposit asset's issuer ${issuer} could not be read (${reason}), so its flags are unknown`
	}
}

// What each flag lets the issuer do to the vault's balance, set and not set.
const FLAG_MEANINGS: Record<keyof IssuerFlags, [string, string, string]> = {
	authRequired: [
		"authorization required",
		"The vault's contract cannot receive the asset until the issuer authorizes it, and neither can an investor's trustline.",
		"Anyone, the vault included, can hold the asset without the issuer's approval.",
	],
	authRevocable: [
		"revocable",
		"The issuer can freeze the vault's balance: every payment into or out of the vault, new deposits included, then fails inside the asset until the freeze lifts.",
		"The issuer cannot freeze the vault's balance.",
	],
	authClawbackEnabled: [
		"clawback enabled",
		"The issuer can take asset out of the vault's balance: the vault then pays cancellable escrow first, then priced claims, and refuses the rest by name until the treasury funds the gap.",
		"The issuer cannot claw back a balance opened while this is off, the vault's included.",
	],
	authImmutable: [
		"immutable",
		"The issuer can never change these flags.",
		"The issuer can change these flags later; clawback turned on later reaches only balances opened after that.",
	],
}

/** One line per flag; the deploy never refuses on a flag. */
export function describeIssuerFlags(
	issuer: string,
	flags: IssuerFlags,
): string[] {
	return [
		`the deposit asset's issuer ${issuer}; the kit removes none of these risks:`,
		...(Object.keys(FLAG_MEANINGS) as Array<keyof IssuerFlags>).map((flag) => {
			const [name, set, unset] = FLAG_MEANINGS[flag]
			return `  ${name}: ${flags[flag] ? `set. ${set}` : `not set. ${unset}`}`
		}),
	]
}

const shortfall = (deployer: string, holds: bigint, required: bigint) =>
	`the deployer ${deployer} holds ${classicAmount(holds)} XLM, and a mainnet deploy needs ${classicAmount(required)} XLM: pay it ${classicAmount(required - holds)} XLM more`

type Compared = { label: string; value: unknown; tested: unknown }

const marked = ({ label, value, tested }: Compared): string =>
	value === tested
		? `  ${label} ${String(value)} (the test network's value)`
		: `  ${label} ${String(value)}`

const namesOf = (net: Network, testnet: Network): Compared[] => [
	{
		label: "share token name",
		value: net.shareToken.name,
		tested: testnet.shareToken.name,
	},
	{
		label: "share token symbol",
		value: net.shareToken.symbol,
		tested: testnet.shareToken.symbol,
	},
]

const settingsOf = (net: Network, testnet: Network): Compared[] => [
	...Object.entries(net.oracle).map(([name, value]) => ({
		label: `oracle ${name}`,
		value,
		tested: testnet.oracle[name as keyof Network["oracle"]],
	})),
	...Object.entries(net.vault).map(([name, value]) => ({
		label: `vault ${name}`,
		value,
		tested: testnet.vault[name as keyof Network["vault"]],
	})),
]

/** One line per oracle and vault setting, marking each that equals the test network's, then the count of every marked value. */
export function describeSettings(net: Network, testnet: Network): string[] {
	const all = [...namesOf(net, testnet), ...settingsOf(net, testnet)]
	const same = all.filter(({ value, tested }) => value === tested).length
	return [
		...settingsOf(net, testnet).map(marked),
		same === 0
			? `none of the ${all.length} share token names and oracle and vault settings is the test network's value`
			: `${same} of ${all.length} share token names and oracle and vault settings are the test network's values: check each before a real deploy`,
	]
}

export interface FixedValues {
	asset: {
		code: string
		issuer: string
		id: string | undefined
		decimals: number | undefined
	}
	claimIssuerOwner: string
}

/** What no one can change once the deploy runs: constructor arguments and once-only bindings. */
export function describeFixed(
	net: Network,
	testnet: Network,
	{ asset, claimIssuerOwner }: FixedValues,
): string[] {
	return [
		"fixed for good once the deploy runs; neither the setup key nor the owner can change these later:",
		...namesOf(net, testnet).map(marked),
		asset.id === undefined
			? "  deposit asset not set"
			: `  deposit asset ${asset.code} issued by ${asset.issuer}, its contract on ${net.name} ${asset.id}, ${asset.decimals === undefined ? "decimals unknown" : `${asset.decimals} decimals`}`,
		`  claim issuer owner (roles.kyc-provider) ${claimIssuerOwner || "not set"}`,
		"  the bindings the deploy makes: the vault's asset, share token and oracle; the identity verifier's registry; and the vault each of the oracle, share token, compliance, claim topics, identity registry, identity verifier and SEP-40 feed is bound to",
	]
}

export interface MainnetStart {
	net: Network
	config: MainnetConfig
	keys: SetupKeys
	// A plain server: funding reads "not found" as "not yet created".
	server: MainnetServer
	// Undefined when no contract is at the id.
	assetAt: (contract: string) => Promise<AssetFacts | undefined>
	dryRun: boolean
	// Why a real deploy would refuse the Wasm; a dry run lists it.
	buildProblem?: string | undefined
	log: (line: string) => void
}

interface Reads {
	holds: bigint
	assetId: string | undefined
	fixed: FixedValues
	flags: IssuerFlags | undefined
	leftoverExists: boolean
	problems: string[]
}

function describeDeploy(
	{ net, config, keys }: MainnetStart,
	required: bigint,
	startingBalance: string,
	{ holds, fixed, flags, leftoverExists, problems }: Reads,
): string[] {
	const { issuer } = config.depositAsset
	const short =
		holds < required ? `, ${classicAmount(required - holds)} XLM short` : ""
	return [
		`dry run of a deploy to ${net.name}: nothing is signed or sent`,
		`deployer     ${keys.deployer.publicKey()} holds ${classicAmount(holds)} XLM; the deploy needs ${classicAmount(required)} XLM${short}`,
		`governance   ${keys.governance.publicKey()} is created from the deployer with ${startingBalance} XLM and signs the setup`,
		...describeFixed(net, networkNamed("testnet"), fixed),
		...(flags === undefined ? [] : describeIssuerFlags(issuer, flags)),
		`roles, from ${CONFIG_NAME} (kyc-provider owns the claim issuer for good):`,
		...ROLE_NAMES.map(
			(name) => `  ${name.padEnd(18)} ${config.roles[name] || "not set"}`,
		),
		`the deployer's leftover XLM is merged into ${config.leftoverTo || "an address not set"}${leftoverExists ? "" : ", which has no account on mainnet"}`,
		...describeSettings(net, networkNamed("testnet")),
		`owner        ${config.owner || "not set"} takes the seven contracts over after the deploy (npm run handover)`,
		"the deploy leaves every setup open and allows no claim key: both wait for the owner's wallet",
		...(problems.length === 0
			? ["ready: the deploy would start now"]
			: [`not ready:`, ...problems.map((p) => `  ${p}`)]),
	]
}

/** Raised after a mainnet dry run prints a `not ready:` report, so the CLI exits non-zero without repeating it. */
export class DryRunNotReadyError extends Error {
	readonly problems: readonly string[]

	constructor(problems: readonly string[]) {
		super("the mainnet deploy dry run is not ready")
		this.name = "DryRunNotReadyError"
		this.problems = problems
	}
}

// Refuses before the first transaction, then creates the governance account; a dry run prints the report and throws DryRunNotReadyError if anything is not ready.
export async function startMainnet(
	start: MainnetStart,
): Promise<SetStart | undefined> {
	const { net, config, keys, server, assetAt, dryRun, log } = start
	const { funding } = net
	if (funding.kind !== "deployer")
		throw new Error(`${net.name} is not funded from its deployer`)
	const known = configProblems(config, keys)
	if (!dryRun && known.length > 0) {
		throw new Error(
			`${CONFIG_NAME} is not ready, so the deploy did not start:\n${known.join("\n")}`,
		)
	}
	await assertRpcServes(server, net)
	const deployer = keys.deployer.publicKey()
	const holds = await balanceOf(server, deployer)
	const assetId = depositAssetId(net, config.depositAsset)
	const leftoverExists =
		StrKey.isValidEd25519PublicKey(config.leftoverTo) &&
		(await accountEntry(server, config.leftoverTo)) !== undefined
	const flagsRead =
		assetId === undefined
			? undefined
			: await readIssuerFlags(server, config.depositAsset.issuer)
	const flags = typeof flagsRead === "string" ? undefined : flagsRead
	const assetFacts = assetId === undefined ? undefined : await assetAt(assetId)
	const fixed: FixedValues = {
		asset: {
			...config.depositAsset,
			id: assetId,
			decimals: assetFacts?.decimals,
		},
		claimIssuerOwner: config.roles["kyc-provider"],
	}
	const { problems: multisigProblems } = await verifyAuthorities(
		net,
		server,
		config,
		[deployer, keys.governance.publicKey()],
		GATED_AUTHORITIES.filter((authority) =>
			StrKey.isValidEd25519PublicKey(addressOf(config, authority)),
		),
	)
	const read = [
		...multisigProblems,
		...(assetId === undefined
			? []
			: assetProblems(config.depositAsset, assetId, assetFacts)),
		...(typeof flagsRead === "string" ? [flagsRead] : []),
		...(leftoverExists || !StrKey.isValidEd25519PublicKey(config.leftoverTo)
			? []
			: [
					`leftoverTo ${config.leftoverTo} has no account on mainnet, so the deployer's leftover could not be merged into it`,
				]),
	]
	if (dryRun) {
		const reads = {
			holds,
			assetId,
			fixed,
			flags,
			leftoverExists,
			problems: [
				...(start.buildProblem === undefined ? [] : [start.buildProblem]),
				...known,
				...read,
				...(holds < funding.required
					? [shortfall(deployer, holds, funding.required)]
					: []),
			],
		}
		for (const line of describeDeploy(
			start,
			funding.required,
			funding.startingBalance,
			reads,
		))
			log(line)
		if (reads.problems.length > 0) throw new DryRunNotReadyError(reads.problems)
		return undefined
	}
	if (assetId === undefined || flags === undefined || read.length > 0) {
		throw new Error(`the deploy did not start:\n${read.join("\n")}`)
	}
	if (holds < funding.required)
		throw new Error(shortfall(deployer, holds, funding.required))
	for (const line of describeFixed(net, networkNamed("testnet"), fixed))
		log(line)
	for (const line of describeIssuerFlags(config.depositAsset.issuer, flags))
		log(line)
	for (const line of describeSettings(net, networkNamed("testnet"))) log(line)
	const startLedger = (await server.getLatestLedger()).sequence
	const created = await fund(
		net,
		server,
		[keys.deployer, keys.governance],
		keys.deployer,
	)
	log(`created ${created} accounts from the deployer`)
	const { code, issuer } = config.depositAsset
	return {
		startLedger,
		asset: { code, issuer, contract: assetId, issuerFlags: flags },
	}
}

export async function mergeLeftover(
	net: Network,
	server: MainnetServer,
	deployer: Keypair,
	to: string,
): Promise<void> {
	const account = await server.getAccount(deployer.publicKey())
	const tx = new TransactionBuilder(account, {
		fee: BASE_FEE,
		networkPassphrase: net.passphrase,
	})
		.addOperation(Operation.accountMerge({ destination: to }))
		.setTimeout(60)
		.build()
	tx.sign(deployer)
	await submit(server, tx)
}

export interface MainnetRun {
	net: Network
	argv: readonly string[]
	env: Record<string, string | undefined>
	commit: string
	uncommittedChanges: boolean
	changedPaths?: readonly string[]
	// The Wasm the deploy would upload, and whether a real deploy refuses it.
	build: { refuse: boolean; message: string }
	dryRun: boolean
	readConfig: () => MainnetConfig
	setupKeys: () => SetupKeys
	server: MainnetServer
	assetAt: MainnetStart["assetAt"]
	log: (line: string) => void
	deploySet: (plan: SetPlan) => Promise<void>
}

// Checks the source, confirms and checks the Wasm before it reads a key; a dry run stops before the deploy.
export async function runMainnet(run: MainnetRun): Promise<void> {
	const { net, server, log, build } = run
	refuseUnreproducibleSource(net.name, run, run.commit)
	if (!run.dryRun) {
		confirmMainnet(run.argv, run.env, run.commit)
		if (build.refuse) throw new Error(build.message)
	}
	if (!build.refuse) log(build.message)
	const config = run.readConfig()
	const keys = run.setupKeys()
	const start = await startMainnet({
		net,
		config,
		keys,
		server,
		assetAt: run.assetAt,
		dryRun: run.dryRun,
		buildProblem: build.refuse ? build.message : undefined,
		log,
	})
	if (start === undefined) return
	await withBalanceNote(
		server,
		[
			["deployer", keys.deployer.publicKey()],
			["governance", keys.governance.publicKey()],
		],
		"follow the harness README for a deploy that stopped half-way",
		() =>
			run.deploySet({
				accounts: { ...keys, ...roleKeysOf(config) },
				reader: keys.deployer,
				start,
			}),
	)
	await mergeLeftover(net, server, keys.deployer, config.leftoverTo)
	log(`merged the deployer's leftover into ${config.leftoverTo}`)
}
