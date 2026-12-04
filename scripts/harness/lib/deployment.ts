import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { type Keypair } from "@stellar/stellar-sdk"

import {
	ACCOUNT_NAMES,
	type AccountName,
	type Accounts,
	type SetAccounts,
} from "./accounts.js"
import { type ConfigurationName } from "./configuration.js"
import { environmentOf, networkNamed, type NetworkName } from "./network.js"

export const CONTRACT_NAMES = [
	"compliance",
	"claim_topics",
	"identity_registry",
	"identity_verifier",
	"claim_issuer",
	"share_token",
	"nav_oracle",
	"async_vault",
	"sep40_feed",
] as const

export type ContractName = (typeof CONTRACT_NAMES)[number]

// Uploaded but never deployed by the harness: the registry deploys one
// identity per investor from this code.
export const UPLOADED_NAMES = ["investor_identity"] as const

export type UploadedName = (typeof UPLOADED_NAMES)[number]

export const WASM_NAMES = [...CONTRACT_NAMES, ...UPLOADED_NAMES] as const

export type WasmName = (typeof WASM_NAMES)[number]

export const EXAMPLE_NAMES = ["sep40_consumer"] as const

export type ExampleName = (typeof EXAMPLE_NAMES)[number]

/** What the deposit asset's issuer may do to any balance of it, from its account flags. */
export interface IssuerFlags {
	authRequired: boolean
	authRevocable: boolean
	authClawbackEnabled: boolean
	authImmutable: boolean
}

// A record without it, from an older harness, was built natively.
export type WasmBuild =
	| { kind: "native" }
	| { kind: "container"; comparedWith: string; comparedWithSha256: string }

export interface Deployment {
	network: NetworkName
	// Absent from records written before configurations existed, which used the default.
	configuration?: ConfigurationName
	deployedAt: string
	commit: string
	uncommittedChanges: boolean
	wasmBuild?: WasmBuild
	// The feed's own source commit: equal to `commit` for a set deployed
	// whole, but its own when `withFeed` adds a feed to an older set.
	feedCommit: string
	feedUncommittedChanges: boolean
	// The latest ledger before the deploy's first transaction.
	startLedger: number
	ledger: number
	asset: {
		code: string
		issuer: string
		contract: string
		// Read from the issuer's account before a mainnet deploy.
		issuerFlags?: IssuerFlags
	}
	contracts: Record<ContractName, string>
	wasmHashes: Record<WasmName, string>
	wasmBytes: Record<WasmName, number>
	// Mainnet has no test accounts, so it records only the ones it has.
	accounts: Partial<Record<AccountName, { public: string }>>
}

/** What a set's deploy starts from: its first ledger and its deposit asset. */
export interface SetStart {
	startLedger: number
	asset: Deployment["asset"]
}

/** The accounts a set is deployed with, and the one that reads its feed back. */
export interface SetPlan {
	accounts: SetAccounts
	reader: Keypair
	start: SetStart
}

// Adds a feed to a set deployed before the feed existed.
export function withFeed(
	record: Deployment,
	feed: string,
	wasm: { hash: string; bytes: number },
	source: { commit: string; uncommittedChanges: boolean },
): Deployment {
	if (record.contracts.sep40_feed !== undefined) {
		throw new Error("the deployment already has a sep40_feed")
	}
	return {
		...record,
		contracts: { ...record.contracts, sep40_feed: feed },
		wasmHashes: { ...record.wasmHashes, sep40_feed: wasm.hash },
		wasmBytes: { ...record.wasmBytes, sep40_feed: wasm.bytes },
		feedCommit: source.commit,
		feedUncommittedChanges: source.uncommittedChanges,
	}
}

export function publicKeysOf(
	accounts: Partial<Accounts>,
): Deployment["accounts"] {
	return Object.fromEntries(
		ACCOUNT_NAMES.flatMap((name) => {
			const key = accounts[name]
			return key === undefined ? [] : [[name, { public: key.publicKey() }]]
		}),
	) as Deployment["accounts"]
}

export const PACKAGE_ROOT = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"..",
)
export const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..")

export function deploymentFile(
	network: NetworkName,
	dir = PACKAGE_ROOT,
): string {
	return join(dir, `deployed.${network}.json`)
}

const README_START = "<!-- deployed-addresses:start -->"
const README_END = "<!-- deployed-addresses:end -->"

// The README lists the IDs as text (grant measure); the deploy keeps the list
// in sync with environments.toml rather than relying on a hand edit.
export function renderAddressesTable(record: Deployment): string {
	const rows: Array<[string, string]> = [
		["async_vault", record.contracts.async_vault],
		["nav_oracle", record.contracts.nav_oracle],
		["share_token", record.contracts.share_token],
		["identity_verifier", record.contracts.identity_verifier],
		["identity_registry", record.contracts.identity_registry],
		["claim_topics", record.contracts.claim_topics],
		["claim_issuer", record.contracts.claim_issuer],
		["compliance", record.contracts.compliance],
		["sep40_feed", record.contracts.sep40_feed],
		["asset", record.asset.contract],
	]
	return [
		"| Contract | Address |",
		"| --- | --- |",
		...rows.map(([name, id]) => `| \`${name}\` | \`${id}\` |`),
	].join("\n")
}

export function replaceAddressesBlock(content: string, table: string): string {
	const start = content.indexOf(README_START)
	const end = content.indexOf(README_END)
	if (start === -1 || end === -1 || end < start) {
		throw new Error("README.md is missing the deployed-addresses markers")
	}
	return (
		content.slice(0, start + README_START.length) +
		`\n${table}\n` +
		content.slice(end)
	)
}

function syncReadmeAddresses(record: Deployment, root: string): void {
	const readmePath = join(root, "README.md")
	const content = readFileSync(readmePath, "utf8")
	writeFileSync(
		readmePath,
		replaceAddressesBlock(content, renderAddressesTable(record)),
	)
}

// Pure, so a unit test can check the rewrite without touching the file system.
export function replaceContracts(
	content: string,
	environment: string,
	record: Deployment,
): string {
	const block = [
		`[${environment}.contracts]`,
		`async_vault = { id = "${record.contracts.async_vault}" }`,
		`nav_oracle = { id = "${record.contracts.nav_oracle}" }`,
		`share_token = { id = "${record.contracts.share_token}" }`,
		`identity_verifier = { id = "${record.contracts.identity_verifier}" }`,
		`identity_registry = { id = "${record.contracts.identity_registry}" }`,
		`claim_topics = { id = "${record.contracts.claim_topics}" }`,
		`claim_issuer = { id = "${record.contracts.claim_issuer}" }`,
		`compliance = { id = "${record.contracts.compliance}" }`,
		`sep40_feed = { id = "${record.contracts.sep40_feed}" }`,
		`asset = { id = "${record.asset.contract}" }`,
	].join("\n")

	const regex = new RegExp(
		`\\[${environment}\\.contracts\\](?:\\r?\\n[a-z0-9_]+ = \\{ id = "[^"]*" \\})*`,
	)
	if (!regex.test(content)) {
		throw new Error(
			`Could not find [${environment}.contracts] section in environments.toml`,
		)
	}
	return content.replace(regex, block)
}

function syncEnvironments(record: Deployment, root: string): void {
	const envPath = join(root, "environments.toml")
	const content = readFileSync(envPath, "utf8")
	writeFileSync(
		envPath,
		replaceContracts(content, environmentOf(record.network), record),
	)
}

export interface ShippedCode {
	wasmSha256: string
	wasmBytes: number
}

export interface DeploymentManifest {
	environment: string
	networkPassphrase: string
	commit: string
	wasmBuild?: WasmBuild
	startLedger: number
	contracts: Record<ContractName, { id: string } & ShippedCode>
	code: Record<UploadedName, ShippedCode>
	asset: { id: string; issuerFlags?: IssuerFlags }
}

// The manifest names one commit for a whole set, and that commit must rebuild
// it, so a deploy beyond the local network starts from a clean checkout.
export function refuseUnreproducibleSource(
	network: NetworkName,
	source: {
		commit: string
		uncommittedChanges: boolean
		changedPaths?: readonly string[]
	},
	setCommit: string | undefined,
): void {
	if (network === "local") return
	if (typeof setCommit !== "string" || setCommit === "") {
		throw new Error(
			"the set's record has no commit: the set predates recorded commits, so no manifest can name the code it runs. Redeploy the whole set with `npm run deploy`.",
		)
	}
	if (source.uncommittedChanges) {
		const paths = source.changedPaths ?? []
		const shown =
			paths.length === 0
				? ""
				: ` (${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ` and ${paths.length - 3} more` : ""})`
		const lockfile = paths.includes("package-lock.json")
			? " The local development tooling (`npm start`, `stellar-scaffold build`) rewrites package-lock.json when it installs the generated clients: restore it with `git restore package-lock.json` rather than committing it."
			: ""
		throw new Error(
			`the checkout has uncommitted changes${shown}, so its commit cannot rebuild what this ${network} deploy would ship. Commit or stash them, rebuild the contracts, and deploy again.${lockfile}`,
		)
	}
	if (source.commit !== setCommit) {
		throw new Error(
			`the set was deployed from ${setCommit}, but the checkout is at ${source.commit}. Its manifest names one commit for the whole set: check out ${setCommit}, rebuild, and deploy again.`,
		)
	}
}

// A record from an older harness can lack fields its type declares.
function missingFields(record: Deployment): string[] {
	const loose = record as unknown as {
		startLedger?: unknown
		asset?: { contract?: unknown }
		contracts?: Partial<Record<string, unknown>>
		wasmHashes?: Partial<Record<string, unknown>>
		wasmBytes?: Partial<Record<string, unknown>>
	}
	const text = (value: unknown): boolean =>
		typeof value === "string" && value !== ""
	return [
		...(Number.isInteger(loose.startLedger) ? [] : ["startLedger"]),
		...(text(loose.asset?.contract) ? [] : ["asset.contract"]),
		...CONTRACT_NAMES.filter((name) => !text(loose.contracts?.[name])).map(
			(name) => `contracts.${name}`,
		),
		...WASM_NAMES.filter((name) => !text(loose.wasmHashes?.[name])).map(
			(name) => `wasmHashes.${name}`,
		),
		...WASM_NAMES.filter(
			(name) => !Number.isInteger(loose.wasmBytes?.[name]),
		).map((name) => `wasmBytes.${name}`),
	]
}

function manifestOf(record: Deployment): DeploymentManifest {
	if (record.uncommittedChanges || record.feedUncommittedChanges) {
		throw new Error(
			"no manifest written: the deploy ran with uncommitted changes, so its commit cannot rebuild its Wasm",
		)
	}
	if (record.feedCommit !== record.commit) {
		throw new Error(
			`no manifest written: sep40_feed was built at ${record.feedCommit} and the rest at ${record.commit}, but a manifest names one commit`,
		)
	}
	const missing = missingFields(record)
	if (missing.length > 0) {
		throw new Error(
			`no manifest written: the deploy record has no ${missing.join(", ")}`,
		)
	}
	const shipped = (name: WasmName): ShippedCode => ({
		wasmSha256: record.wasmHashes[name],
		wasmBytes: record.wasmBytes[name],
	})
	return {
		environment: environmentOf(record.network),
		networkPassphrase: networkNamed(record.network).passphrase,
		commit: record.commit,
		...(record.wasmBuild === undefined ? {} : { wasmBuild: record.wasmBuild }),
		startLedger: record.startLedger,
		contracts: Object.fromEntries(
			CONTRACT_NAMES.map((name) => [
				name,
				{ id: record.contracts[name], ...shipped(name) },
			]),
		) as DeploymentManifest["contracts"],
		code: Object.fromEntries(
			UPLOADED_NAMES.map((name) => [name, shipped(name)]),
		) as DeploymentManifest["code"],
		asset: {
			id: record.asset.contract,
			...(record.asset.issuerFlags === undefined
				? {}
				: { issuerFlags: record.asset.issuerFlags }),
		},
	}
}

// Committed beside the environment's ids, so the app's clients are checked against it.
export function writeManifest(record: Deployment, root = REPO_ROOT): void {
	if (record.network === "local") return
	const manifest = manifestOf(record)
	const file = join(root, "deployments", `${manifest.environment}.json`)
	mkdirSync(dirname(file), { recursive: true })
	// Tabs, as prettier formats the committed file.
	writeFileSync(file, `${JSON.stringify(manifest, null, "\t")}\n`)
}

function recordedTime(file: string): unknown {
	try {
		const record = JSON.parse(readFileSync(file, "utf8")) as {
			deployedAt?: unknown
		} | null
		return record?.deployedAt
	} catch {
		return undefined
	}
}

function deployedAt(file: string): Date {
	const recorded = recordedTime(file)
	return typeof recorded === "string" && !Number.isNaN(Date.parse(recorded))
		? new Date(recorded)
		: statSync(file).mtime
}

function keepPrevious(file: string): string | undefined {
	if (!existsSync(file)) return undefined
	const stamp = deployedAt(file).toISOString().replaceAll(/[:.]/g, "-")
	const base = file.replace(/\.json$/, `.${stamp}`)
	let kept = `${base}.json`
	for (let n = 1; existsSync(kept); n += 1) kept = `${base}-${n}.json`
	renameSync(file, kept)
	return kept
}

// Returns where the previous record was kept, if there was one.
export function saveDeployment(
	record: Deployment,
	dir = PACKAGE_ROOT,
	root = REPO_ROOT,
): string | undefined {
	const file = deploymentFile(record.network, dir)
	const kept = keepPrevious(file)
	writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
	if (record.network !== "local") {
		// First, so a refused manifest leaves every committed file as it was.
		writeManifest(record, root)
		syncEnvironments(record, root)
	}
	// The README lists the testnet set, the one its reader can try.
	if (record.network === "testnet") syncReadmeAddresses(record, root)
	return kept
}

export function loadDeployment(network: NetworkName): Deployment {
	return JSON.parse(readFileSync(deploymentFile(network), "utf8")) as Deployment
}

export interface IncompleteDeployment {
	network: NetworkName
	startedAt: string
	complete: false
	asset: Deployment["asset"]
	contracts: Partial<Record<ContractName, string>>
}

export function incompleteFile(
	network: NetworkName,
	dir = PACKAGE_ROOT,
): string {
	return join(dir, `deployed.${network}.incomplete.json`)
}

export function writeIncomplete(
	progress: IncompleteDeployment,
	dir = PACKAGE_ROOT,
): void {
	writeFileSync(
		incompleteFile(progress.network, dir),
		`${JSON.stringify(progress, null, 2)}\n`,
	)
}

export function clearIncomplete(
	network: NetworkName,
	dir = PACKAGE_ROOT,
): void {
	const file = incompleteFile(network, dir)
	if (existsSync(file)) rmSync(file)
}

export function refuseIncomplete(
	network: NetworkName,
	dir = PACKAGE_ROOT,
): void {
	const file = incompleteFile(network, dir)
	if (!existsSync(file)) return
	throw new Error(
		`a deploy to ${network} stopped before it finished. The contracts it created are listed in ${relative(REPO_ROOT, file)}, and nothing else uses them. Move or delete that file, then deploy again for a new set.`,
	)
}
