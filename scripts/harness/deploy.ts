import { existsSync } from "node:fs"
import { basename, join, relative } from "node:path"
import { pathToFileURL } from "node:url"

import { Asset, Contract, Keypair, rpc } from "@stellar/stellar-sdk"
import { basicNodeSigner } from "@stellar/stellar-sdk/contract"

import type * as AssetModule from "../../app-lib/clients/asset/dist/index.js"
import type * as AsyncVaultModule from "../../app-lib/clients/async_vault/dist/index.js"
import type * as ClaimIssuerModule from "../../app-lib/clients/claim_issuer/dist/index.js"
import type * as ClaimTopicsModule from "../../app-lib/clients/claim_topics/dist/index.js"
import type * as ComplianceModule from "../../app-lib/clients/compliance/dist/index.js"
import type * as IdentityRegistryModule from "../../app-lib/clients/identity_registry/dist/index.js"
import type * as IdentityVerifierModule from "../../app-lib/clients/identity_verifier/dist/index.js"
import type * as NavOracleModule from "../../app-lib/clients/nav_oracle/dist/index.js"
import type * as Sep40FeedModule from "../../app-lib/clients/sep40_feed/dist/index.js"
import type * as ShareTokenModule from "../../app-lib/clients/share_token/dist/index.js"

import { containerBuildStatus } from "../lib/wasm-hashes.mjs"
import {
	ACCOUNT_NAMES,
	fund,
	pay,
	SETUP_KEY_NAMES,
	type Accounts,
	type SetAccounts,
} from "./lib/accounts.js"
import { units } from "./lib/amounts.js"
import { DEPLOY_ARGUMENTS, refuseUnknownArguments } from "./lib/arguments.js"
import { returnToIssuer } from "./lib/balances.js"
import { KYC_TOPIC } from "./lib/claims.js"
import {
	deployUploaded,
	ensureAssetContract,
	generateClient,
	rootSdkVersion,
	uploadExpected,
	uploadWasm,
	wasmGenerator,
	type ConstructorArgs,
} from "./lib/cli.js"
import {
	configurationOf,
	FAILING_MODULE_HOOKS,
	type Configuration,
} from "./lib/configuration.js"
import {
	clearIncomplete,
	publicKeysOf,
	refuseIncomplete,
	refuseUnreproducibleSource,
	REPO_ROOT,
	saveDeployment,
	WASM_NAMES,
	writeIncomplete,
	type ContractName,
	type Deployment,
	type ExampleName,
	type IncompleteDeployment,
	type SetPlan,
	type SetStart,
	type WasmName,
} from "./lib/deployment.js"
import { WIRING_FLAGS } from "./lib/handover.js"
import { ensureKeys } from "./lib/keys.js"
import {
	DryRunNotReadyError,
	readMainnetConfig,
	runMainnet,
	type AssetFacts,
} from "./lib/mainnet.js"
import { network, type Network } from "./lib/network.js"
import {
	containerBuildReport,
	readProvenance,
	sourceCommit,
	type BuildReport,
	type Provenance,
} from "./lib/provenance.js"
import { withAccountRetry } from "./lib/rpc.js"
import { stellarAsset } from "./lib/sep40.js"

const RELEASE_DIR = join(REPO_ROOT, "target", "wasm32v1-none", "release")
export const SHORT_WIND_DOWN_DIR = join(
	REPO_ROOT,
	"target",
	"short-wind-down",
	"wasm32v1-none",
	"release",
)

export const wasmOf = (
	name: WasmName | ExampleName,
	dir = RELEASE_DIR,
): string => join(dir, `${name}.wasm`)

const clientDir = (name: WasmName | "asset"): string =>
	join(REPO_ROOT, "app-lib", "clients", name)

const clientEntry = (name: WasmName | "asset"): string =>
	pathToFileURL(join(clientDir(name), "dist", "index.js")).href

// On mainnet the owner's wallet closes setup and allows the claim key, after the hand-over.
const ownerTakesOver = (net: Network): boolean => net.name === "mainnet"

function requireWasm(vaultWasm: string = wasmOf("async_vault")): void {
	const missing = WASM_NAMES.filter(
		(name) => !existsSync(name === "async_vault" ? vaultWasm : wasmOf(name)),
	)
	if (missing.length > 0) {
		throw new Error(
			`no wasm for ${missing.join(", ")}; run \`stellar contract build\` first`,
		)
	}
}

export const buildReport = <Name extends WasmName>(
	wasms: Record<Name, string>,
	commit: string,
	requireComparison: boolean,
): BuildReport =>
	containerBuildReport(
		containerBuildStatus(RELEASE_DIR, wasms, commit),
		requireComparison,
	)

function clientOptions(
	net: Network,
	contractId: string,
	signer: Keypair,
	server: rpc.Server,
) {
	return {
		contractId,
		rpcUrl: net.rpcUrl,
		networkPassphrase: net.passphrase,
		allowHttp: net.name === "local",
		publicKey: signer.publicKey(),
		server,
		...basicNodeSigner(signer, net.passphrase),
	}
}

async function deployContracts(
	net: Network,
	accounts: SetAccounts,
	assetContract: string,
	wasms: Record<WasmName, string>,
	checked: Record<WasmName, string>,
	onDeployed?: (name: ContractName, id: string) => void,
): Promise<Record<ContractName, string>> {
	const pk = (name: keyof SetAccounts): string => accounts[name].publicKey()
	const deployer = accounts.deployer
	const governance = pk("governance")
	const upload = (name: WasmName): Promise<string> =>
		uploadExpected(
			() => uploadWasm(net, wasms[name], deployer),
			name,
			checked[name],
		)
	const deploy = async (
		name: ContractName,
		args: ConstructorArgs,
	): Promise<string> => {
		const id = await deployUploaded(net, await upload(name), deployer, args)
		console.log(name, id)
		onDeployed?.(name, id)
		return id
	}

	const compliance = await deploy("compliance", { admin: governance })

	// Uploaded only: the registry and the topics contract take these hashes.
	const identityWasm = await upload("investor_identity")
	console.log("investor_identity wasm", identityWasm)
	const issuerWasm = await upload("claim_issuer")
	console.log("claim_issuer wasm", issuerWasm)

	const claimTopics = await deploy("claim_topics", {
		admin: governance,
		issuer_wasm: issuerWasm,
	})
	const identityRegistry = await deploy("identity_registry", {
		admin: governance,
		compliance: pk("compliance"),
		identity_wasm: identityWasm,
	})
	const identityVerifier = await deploy("identity_verifier", {
		admin: governance,
		registry: identityRegistry,
		topics: claimTopics,
	})
	const claimIssuer = await deploy("claim_issuer", {
		owner: pk("kyc-provider"),
	})

	const shareToken = await deploy("share_token", {
		name: net.shareToken.name,
		symbol: net.shareToken.symbol,
		admin: governance,
		compliance_authority: pk("compliance"),
		compliance,
		identity_verifier: identityVerifier,
	})

	const navOracle = await deploy("nav_oracle", {
		admin: governance,
		attester: pk("attester"),
		guardian: pk("guardian"),
		config: JSON.stringify(net.oracle),
	})

	const asyncVault = await deploy("async_vault", {
		asset: assetContract,
		share_token: shareToken,
		oracle: navOracle,
		roles: JSON.stringify({
			governance,
			manager: pk("manager"),
			treasury: pk("treasury"),
			guardian: pk("guardian"),
			compliance: pk("compliance"),
			attester: pk("attester"),
		}),
	})

	const sep40Feed = await deploy("sep40_feed", { vault: asyncVault })

	return {
		compliance,
		claim_topics: claimTopics,
		identity_registry: identityRegistry,
		identity_verifier: identityVerifier,
		claim_issuer: claimIssuer,
		share_token: shareToken,
		nav_oracle: navOracle,
		async_vault: asyncVault,
		sep40_feed: sep40Feed,
	}
}

interface Setup {
	bind_vault(args: {
		vault: string
	}): Promise<{ signAndSend(): Promise<unknown> }>
	finish_setup(): Promise<{ signAndSend(): Promise<unknown> }>
	setup_open(): Promise<{ result: boolean }>
}

async function closeSetup(
	name: string,
	client: Setup,
	vault: string,
	closes: boolean,
) {
	await (await client.bind_vault({ vault })).signAndSend()
	if (!closes) {
		console.log(`${name} bound to the vault, setup left open`)
		return
	}
	await (await client.finish_setup()).signAndSend()
	if ((await client.setup_open()).result)
		throw new Error(`the ${name} setup did not finish`)
	console.log(`${name} bound to the vault, setup finished`)
}

// The vault mints a delisted holder's converted deposit into its own escrow,
// so the verifier must let it in: binding the vault makes it a protocol
// address. The vault's setup checks that the verifier, the registry and the
// topics contract are governance's, bound to it and closed.
async function wireIdentity(
	net: Network,
	accounts: SetAccounts,
	contracts: Record<ContractName, string>,
	server: rpc.Server,
	handsOver: boolean,
): Promise<void> {
	const governance = accounts.governance
	const operator = governance.publicKey()
	const vault = contracts.async_vault
	const kyc = accounts["kyc-provider"]
	const closes = !handsOver

	const { Client: ClaimTopics } = (await import(
		clientEntry("claim_topics")
	)) as typeof ClaimTopicsModule
	const topics = new ClaimTopics(
		clientOptions(net, contracts.claim_topics, governance, server),
	)
	await (
		await topics.add_claim_topic({ claim_topic: KYC_TOPIC, operator })
	).signAndSend()
	await (
		await topics.add_trusted_issuer({
			trusted_issuer: contracts.claim_issuer,
			claim_topics: [KYC_TOPIC],
			operator,
		})
	).signAndSend()
	if (!(await topics.is_complete()).result)
		throw new Error("the claim topics have a topic with no trusted issuer")
	console.log(`claim_topics requires topic ${KYC_TOPIC} from claim_issuer`)

	// The issuer accepts a key only for a topic the topics contract trusts it on.
	if (!handsOver) {
		const { Client: ClaimIssuer } = (await import(
			clientEntry("claim_issuer")
		)) as typeof ClaimIssuerModule
		const issuer = new ClaimIssuer(
			clientOptions(net, contracts.claim_issuer, kyc, server),
		)
		await (
			await issuer.allow_key({
				public_key: kyc.rawPublicKey(),
				registry: contracts.claim_topics,
				claim_topic: KYC_TOPIC,
			})
		).signAndSend()
		console.log("claim_issuer accepts claims signed by kyc-provider")
	}

	const { Client: IdentityRegistry } = (await import(
		clientEntry("identity_registry")
	)) as typeof IdentityRegistryModule
	const registry = new IdentityRegistry(
		clientOptions(net, contracts.identity_registry, governance, server),
	)
	await (
		await registry.bind_verifier({ verifier: contracts.identity_verifier })
	).signAndSend()
	if ((await registry.verifier()).result !== contracts.identity_verifier)
		throw new Error("the identity registry does not check with the verifier")
	console.log("identity_registry checks claims with identity_verifier")

	const { Client: IdentityVerifier } = (await import(
		clientEntry("identity_verifier")
	)) as typeof IdentityVerifierModule
	const verifier = new IdentityVerifier(
		clientOptions(net, contracts.identity_verifier, governance, server),
	)
	await closeSetup("claim_topics", topics, vault, closes)
	await closeSetup("identity_registry", registry, vault, closes)
	await closeSetup("identity_verifier", verifier, vault, closes)

	if (!(await verifier.is_protocol_address({ account: vault })).result)
		throw new Error("the vault is not a protocol address of the verifier")
	console.log("vault is a protocol address of identity_verifier")
	if (!closes) return
	if (!(await verifier.ready_for({ vault, governance: operator })).result)
		throw new Error("the identity verifier is not ready for the vault")
	console.log("identity_verifier is ready for the vault")
}

// The vault mints and burns, so it needs the token's manager role; and
// compliance only runs its hooks for a bound token, so the share token must
// be bound to it.
async function grantAndVerify(
	net: Network,
	accounts: SetAccounts,
	contracts: Record<ContractName, string>,
	server: rpc.Server,
	handsOver: boolean,
	config: Configuration,
): Promise<void> {
	const governance = accounts.governance
	const caller = governance.publicKey()
	const vault = contracts.async_vault
	const closes = !handsOver

	const { Client: ShareToken } = (await import(
		clientEntry("share_token")
	)) as typeof ShareTokenModule
	const token = new ShareToken(
		clientOptions(net, contracts.share_token, governance, server),
	)
	await (
		await token.grant_role({ account: vault, role: "manager", caller })
	).signAndSend()
	const role = (await token.has_role({ account: vault, role: "manager" }))
		.result
	// The binding types a missing role as undefined; the SDK returns null.
	if (typeof role !== "number")
		throw new Error("the vault did not receive the share token's manager role")
	console.log("vault holds share_token manager role")

	const backup = accounts["compliance-backup"].publicKey()
	await (
		await token.grant_role({ account: backup, role: "compliance", caller })
	).signAndSend()
	const holders = (await token.get_role_member_count({ role: "compliance" }))
		.result
	if (holders !== 2)
		throw new Error("the share token needs a backup compliance holder")
	console.log("share_token has a backup compliance holder")

	// Grants are instant only during setup, so the token's setup closes after them.
	await (await token.bind_vault({ vault })).signAndSend()
	if (closes) {
		await (await token.finish_setup()).signAndSend()
		if ((await token.setup_open()).result)
			throw new Error("the share token's setup did not finish")
		console.log("share_token bound to the vault, setup finished")
	}

	await wireIdentity(net, accounts, contracts, server, handsOver)

	const { Client: Compliance } = (await import(
		clientEntry("compliance")
	)) as typeof ComplianceModule
	const compliance = new Compliance(
		clientOptions(net, contracts.compliance, governance, server),
	)
	await (
		await compliance.bind_token({
			token: contracts.share_token,
			operator: caller,
		})
	).signAndSend()
	const linked = (await compliance.linked_tokens()).result
	if (!linked.includes(contracts.share_token))
		throw new Error("the share token was not bound to the compliance contract")
	console.log("share_token bound to compliance")

	// The claim topics contract has no module interface, so every hook call to it fails.
	if (config.failingModule) {
		for (const tag of FAILING_MODULE_HOOKS) {
			await (
				await compliance.add_module_to({
					hook: { tag, values: undefined },
					module: contracts.claim_topics,
					operator: caller,
				})
			).signAndSend()
		}
		console.log(
			`claim_topics registered as a failing compliance module on ${FAILING_MODULE_HOOKS.join(" and ")}`,
		)
	}

	// Binding the token is instant only during setup, so the compliance
	// contract's setup closes after it.
	await (await compliance.bind_vault({ vault })).signAndSend()
	if (closes) {
		await (await compliance.finish_setup()).signAndSend()
		if ((await compliance.setup_open()).result)
			throw new Error("the compliance contract's setup did not finish")
		console.log("compliance bound to the vault, setup finished")
	}

	const { Client: NavOracle } = (await import(
		clientEntry("nav_oracle")
	)) as typeof NavOracleModule
	const feed = new NavOracle(
		clientOptions(net, contracts.nav_oracle, governance, server),
	)
	await (await feed.bind_vault({ vault })).signAndSend()
	if (closes) {
		await (await feed.finish_setup()).signAndSend()
		if ((await feed.setup_open()).result)
			throw new Error("the oracle's setup did not finish")
		console.log("nav_oracle bound to the vault, setup finished")
	}
}

// The custodian is set while setup is open; afterwards it changes only through
// the timelock. finish_setup refuses until the custodian and every wiring step
// above are in place.
async function finishVaultSetup(
	net: Network,
	accounts: SetAccounts,
	contracts: Record<ContractName, string>,
	server: rpc.Server,
	handsOver: boolean,
	config: Configuration,
): Promise<void> {
	const governance = accounts.governance
	const { Client: AsyncVault } = (await import(
		clientEntry("async_vault")
	)) as typeof AsyncVaultModule
	const vault = new AsyncVault(
		clientOptions(net, contracts.async_vault, governance, server),
	)
	await (
		await vault.set_custodian({
			custodian: accounts.custodian.publicKey(),
		})
	).signAndSend()
	const noticeSecs = BigInt(net.vault.notice_secs)
	await (await vault.set_notice({ secs: noticeSecs })).signAndSend()
	const notice = (await vault.notice()).result
	if (notice !== noticeSecs)
		throw new Error(`vault notice is ${notice}, expected ${noticeSecs}`)
	console.log(`vault notice set to ${noticeSecs} seconds`)

	// Set while setup is open, so a silent manager never leaves only they able
	// to seal an epoch: afterwards this changes only through the timelock.
	if (config.minEpochDuration) {
		const minEpochDurationSecs = BigInt(net.vault.min_epoch_duration_secs)
		await (
			await vault.set_min_epoch_duration({ secs: minEpochDurationSecs })
		).signAndSend()
		const minEpochDuration = (await vault.min_epoch_duration()).result
		if (minEpochDuration !== minEpochDurationSecs)
			throw new Error(
				`vault minimum epoch duration is ${minEpochDuration}, expected ${minEpochDurationSecs}`,
			)
		console.log(
			`vault minimum epoch duration set to ${minEpochDurationSecs} seconds`,
		)
	} else {
		console.log(
			"vault minimum epoch duration left unset: only the manager seals an epoch",
		)
	}

	const { Client: ShareToken } = (await import(
		clientEntry("share_token")
	)) as typeof ShareTokenModule
	const token = new ShareToken(
		clientOptions(net, contracts.share_token, governance, server),
	)
	if (config.depositCap !== undefined) {
		const decimals = (await token.decimals()).result
		const cap = units(config.depositCap, decimals)
		await (await vault.set_deposit_cap({ cap })).signAndSend()
		if ((await vault.deposit_cap()).result !== cap)
			throw new Error(`vault deposit cap is not ${cap}`)
		console.log(`vault deposit cap set to ${config.depositCap} asset units`)
	}

	if (handsOver) {
		console.log(
			"every setup left open: the owner's wallet takes governance over, then closes them",
		)
		return
	}
	await (await vault.finish_setup()).signAndSend()
	if ((await vault.setup_open()).result)
		throw new Error("the vault's setup did not finish")
	console.log("vault setup finished")

	const health = (await vault.health()).result
	console.log("health", JSON.stringify(health))
	const broken = WIRING_FLAGS.filter((flag) => !health[flag])
	if (health.setup_open || broken.length > 0)
		throw new Error(`the vault is not wired: ${broken.join(", ")}`)

	if (config.transfers === "paused") {
		await (await token.pause({ caller: governance.publicKey() })).signAndSend()
		if (!(await token.paused()).result)
			throw new Error("the share token did not pause")
		console.log("share_token paused: transfers between holders stop")
	}
}

// The feed carries no state of its own, so following the vault means naming
// it and quoting its asset and its share token: anything else is a feed
// bound to the wrong vault, including a copy deployed against one that
// happens to answer the same asset and share token.
export async function verifyFeed(
	net: Network,
	reader: Keypair,
	record: Deployment,
	server: rpc.Server,
): Promise<void> {
	const { Client: Sep40Feed } = (await import(
		clientEntry("sep40_feed")
	)) as typeof Sep40FeedModule
	const feed = new Sep40Feed(
		clientOptions(net, record.contracts.sep40_feed, reader, server),
	)
	const vault = (await feed.vault()).result
	const base = (await feed.base()).result
	const assets = (await feed.assets()).result
	const expectedBase = stellarAsset(record.asset.contract)
	const expectedAssets = [stellarAsset(record.contracts.share_token)]
	const follows =
		vault === record.contracts.async_vault &&
		JSON.stringify(base) === JSON.stringify(expectedBase) &&
		JSON.stringify(assets) === JSON.stringify(expectedAssets)
	if (!follows) {
		throw new Error(
			"sep40_feed does not name the vault, or does not quote its asset and its share token",
		)
	}
	console.log("sep40_feed follows the vault")
}

// The local network and testnet get a USDC of their own, issued by `issuer`.
async function startWithTestAsset(
	net: Network,
	accounts: Accounts,
	server: rpc.Server,
): Promise<SetStart> {
	const startLedger = (await server.getLatestLedger()).sequence
	// fund() reads "not found" as "not yet created"; it needs the plain server.
	const fundingServer = new rpc.Server(net.rpcUrl, {
		allowHttp: net.name === "local",
	})
	const keys = Object.values(accounts)
	const funded = await fund(net, fundingServer, keys)
	console.log(
		`funded ${funded} accounts; ${keys.length - funded} already existed`,
	)

	const asset = new Asset("USDC", accounts.issuer.publicKey())
	const assetContract = await ensureAssetContract(
		net,
		server,
		asset,
		accounts.issuer,
	)
	console.log("asset contract", assetContract)

	const issuer = asset.getIssuer() ?? accounts.issuer.publicKey()
	const returned = await returnToIssuer(server, keys, asset, (from, amount) =>
		pay(net, server, from, issuer, asset, amount),
	)
	console.log(
		`returned the deposit asset of ${returned} accounts to its issuer`,
	)

	return {
		startLedger,
		asset: { code: asset.getCode(), issuer, contract: assetContract },
	}
}

async function freshSet(
	net: Network,
	wasms: Record<WasmName, string>,
	provenance: Provenance,
	accounts: SetAccounts,
	start: SetStart,
	server: rpc.Server,
	onProgress?: (progress: IncompleteDeployment) => void,
): Promise<Deployment> {
	const startedAt = new Date().toISOString()
	const progress: Partial<Record<ContractName, string>> = {}
	const onDeployed = onProgress
		? (name: ContractName, id: string): void => {
				progress[name] = id
				onProgress({
					network: net.name,
					startedAt,
					complete: false,
					asset: start.asset,
					contracts: { ...progress },
				})
			}
		: undefined
	const contracts = await deployContracts(
		net,
		accounts,
		start.asset.contract,
		wasms,
		provenance.wasmHashes,
		onDeployed,
	)

	return {
		network: net.name,
		configuration: configurationOf(net).name,
		deployedAt: new Date().toISOString(),
		...provenance,
		feedCommit: provenance.commit,
		feedUncommittedChanges: provenance.uncommittedChanges,
		startLedger: start.startLedger,
		ledger: (await server.getLatestLedger()).sequence,
		asset: start.asset,
		contracts,
		accounts: publicKeysOf(accounts),
	}
}

// Random accounts, so a throwaway set leaves the kept keys and their funds alone.
const throwawayAccounts = (): Accounts =>
	Object.fromEntries(
		ACCOUNT_NAMES.map((name) => [name, Keypair.random()]),
	) as Accounts

// A full, wired vault set built from a different vault Wasm. It reuses the
// clients the main deploy generated, and nothing is written to disk.
export async function deployThrowaway(
	net: Network,
	vaultWasm: string,
	handsOver = ownerTakesOver(net),
): Promise<{ deployment: Deployment; keys: Accounts }> {
	requireWasm(vaultWasm)
	const wasms = Object.fromEntries(
		WASM_NAMES.map((name) => [name, wasmOf(name)]),
	) as Record<WasmName, string>
	wasms.async_vault = vaultWasm
	const provenance = readProvenance(REPO_ROOT, wasms)
	const keys = throwawayAccounts()
	const server = withAccountRetry(
		new rpc.Server(net.rpcUrl, { allowHttp: net.name === "local" }),
	)
	const start = await startWithTestAsset(net, keys, server)
	const deployment = await freshSet(net, wasms, provenance, keys, start, server)
	const config = configurationOf(net)
	await grantAndVerify(
		net,
		keys,
		deployment.contracts,
		server,
		handsOver,
		config,
	)
	await finishVaultSetup(
		net,
		keys,
		deployment.contracts,
		server,
		handsOver,
		config,
	)
	await verifyFeed(net, keys.outsider, deployment, server)
	return { deployment, keys }
}

async function planTestSet(net: Network, server: rpc.Server): Promise<SetPlan> {
	const { file, accounts, created } = ensureKeys(net.name, REPO_ROOT)
	console.log(
		`account keys in ${relative(REPO_ROOT, file)} (${created.length} new)`,
	)
	const start = await startWithTestAsset(net, accounts, server)
	return { accounts, reader: accounts.outsider, start }
}

/** The name and decimals of the contract at `contractId`; undefined when there is none. */
export async function stellarAssetAt(
	net: Network,
	contractId: string,
): Promise<AssetFacts | undefined> {
	const server = new rpc.Server(net.rpcUrl, { allowHttp: net.name === "local" })
	const { entries } = await server.getLedgerEntries(
		new Contract(contractId).getFootprint(),
	)
	if (entries.length === 0) return undefined
	const { Client: StellarAsset } = (await import(
		clientEntry("asset")
	)) as typeof AssetModule
	const asset = new StellarAsset({
		contractId,
		rpcUrl: net.rpcUrl,
		networkPassphrase: net.passphrase,
		allowHttp: net.name === "local",
	})
	return {
		name: (await asset.name()).result,
		decimals: (await asset.decimals()).result,
	}
}

async function deploySet(
	net: Network,
	wasms: Record<WasmName, string>,
	provenance: Provenance,
	sdkVersion: string,
	server: rpc.Server,
	{ accounts, reader, start }: SetPlan,
): Promise<void> {
	const record = await freshSet(
		net,
		wasms,
		provenance,
		accounts,
		start,
		server,
		(progress) => writeIncomplete(progress),
	)
	console.log(
		`commit ${record.commit}${record.uncommittedChanges ? " with uncommitted changes" : ""}`,
	)

	for (const name of WASM_NAMES) {
		await generateClient(
			clientDir(name),
			wasmGenerator(wasmOf(name)),
			sdkVersion,
		)
	}
	console.log("clients generated")

	const handsOver = ownerTakesOver(net)
	const config = configurationOf(net)
	await grantAndVerify(
		net,
		accounts,
		record.contracts,
		server,
		handsOver,
		config,
	)
	await finishVaultSetup(
		net,
		accounts,
		record.contracts,
		server,
		handsOver,
		config,
	)
	await verifyFeed(net, reader, record, server)

	const kept = saveDeployment(record)
	clearIncomplete(net.name)
	if (kept !== undefined)
		console.log(`kept the previous record as ${basename(kept)}`)
	console.log(`wrote deployed.${net.name}.json`)
	if (net.name === "testnet") {
		console.log(
			"updated environments.toml [staging.contracts], deployments/staging.json and the README addresses: commit all three, or the app keeps building against the previous contracts",
		)
	}
	if (net.name === "mainnet") {
		console.log(
			"updated environments.toml [production.contracts] and deployments/production.json: commit both",
		)
	}
}

async function main(): Promise<void> {
	refuseUnknownArguments(process.argv.slice(2), DEPLOY_ARGUMENTS)
	requireWasm()
	const net = network()
	const dryRun = process.argv.includes("--dry-run")
	if (dryRun && net.name !== "mainnet") {
		throw new Error(
			"--dry-run describes a mainnet deploy; on the local network and testnet, deploy without it",
		)
	}
	refuseIncomplete(net.name)
	console.log(
		`${dryRun ? "describing a deploy" : "deploying"} to ${net.name} (${net.rpcUrl})`,
	)
	const config = configurationOf(net)
	if (config.name !== "default")
		console.log(`configuration ${config.name}: ${JSON.stringify(config)}`)
	const wasms = Object.fromEntries(
		WASM_NAMES.map((name) => [name, wasmOf(name)]),
	) as Record<WasmName, string>
	const source = readProvenance(REPO_ROOT, wasms)
	const { changedPaths } = sourceCommit(REPO_ROOT)
	const mainnet = net.name === "mainnet"
	const build = buildReport(wasms, source.commit, mainnet)
	const provenance: Provenance = build.refuse
		? source
		: { ...source, wasmBuild: build.wasmBuild }
	if (!mainnet) {
		refuseUnreproducibleSource(
			net.name,
			{ ...provenance, changedPaths },
			provenance.commit,
		)
		if (build.refuse) throw new Error(build.message)
		console.log(build.message)
	}
	const sdkVersion = rootSdkVersion()
	const server = withAccountRetry(
		new rpc.Server(net.rpcUrl, { allowHttp: net.name === "local" }),
	)
	const deployWith = (plan: SetPlan) =>
		deploySet(net, wasms, provenance, sdkVersion, server, plan)
	if (!mainnet) {
		await deployWith(await planTestSet(net, server))
		return
	}
	await runMainnet({
		net,
		argv: process.argv,
		env: process.env,
		commit: provenance.commit,
		uncommittedChanges: provenance.uncommittedChanges,
		changedPaths,
		build,
		dryRun,
		readConfig: () => readMainnetConfig(),
		setupKeys: () => {
			const { file, accounts, created } = ensureKeys(
				net.name,
				REPO_ROOT,
				SETUP_KEY_NAMES,
			)
			console.log(
				`setup keys in ${relative(REPO_ROOT, file)} (${created.length} new)`,
			)
			return accounts
		},
		server: new rpc.Server(net.rpcUrl),
		assetAt: (contract) => stellarAssetAt(net, contract),
		log: (line) => console.log(line),
		deploySet: deployWith,
	})
}

const invokedDirectly =
	process.argv[1] !== undefined &&
	import.meta.url === pathToFileURL(process.argv[1]).href

if (invokedDirectly) {
	main().catch((error: unknown) => {
		if (!(error instanceof DryRunNotReadyError)) {
			console.error(error instanceof Error ? error.message : error)
		}
		process.exitCode = 1
	})
}
