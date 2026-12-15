import { Networks, type rpc } from "@stellar/stellar-sdk"

import { PRICE_SCALE } from "./amounts.js"
import { configurationFrom, withConfiguration } from "./configuration.js"

export type NetworkName = "local" | "testnet" | "mainnet"

const ENVIRONMENTS: Record<NetworkName, string> = {
	local: "development",
	testnet: "staging",
	mainnet: "production",
}

/** The network's section name in environments.toml and deployments/. */
export const environmentOf = (name: NetworkName): string => ENVIRONMENTS[name]

export const networkOfEnvironment = (
	environment: string,
): NetworkName | undefined =>
	(Object.keys(ENVIRONMENTS) as NetworkName[]).find(
		(name) => ENVIRONMENTS[name] === environment,
	)

export interface OracleConfig {
	freshness_duration: number
	cooldown_secs: number
	max_up_bps: number
	max_down_bps: number
	min_answer: string
	max_answer: string
}

export interface VaultConfig {
	notice_secs: number
	min_epoch_duration_secs: number
}

// `deployer`: the deployer holds `required` stroops and creates the other accounts.
export type Funding =
	| { kind: "root"; secret: string }
	| { kind: "friendbot"; url: string }
	| { kind: "deployer"; required: bigint; startingBalance: string }

export interface Network {
	name: NetworkName
	rpcUrl: string
	passphrase: string
	funding: Funding
	oracle: OracleConfig
	vault: VaultConfig
	// Fixed by the token's constructor: no one can rename it after the deploy.
	shareToken: ShareTokenNames
}

export interface ShareTokenNames {
	name: string
	symbol: string
}

const SHARE_TOKEN: ShareTokenNames = {
	name: "Strata Vault USDC",
	symbol: "bvUSDC",
}

// The band is the protocol's; only the two waits are the fixture's choice.
// A fall of any size lands at once, as a real loss must.
const band = {
	max_up_bps: 1000,
	max_down_bps: 10_000,
	min_answer: (PRICE_SCALE / 2n).toString(),
	max_answer: (PRICE_SCALE * 100n).toString(),
}

// The quickstart image's standalone root key. Public, and worthless off a laptop.
const QUICKSTART_ROOT =
	"SC5O7VZUXDJ6JBDSZ74DSERXL7W3Y5LTOAMRF7RQRL3TAGAPS7LUVG3L"

const LOCAL_COOLDOWN_SECS = 5
const TESTNET_COOLDOWN_SECS = 60
const MAINNET_COOLDOWN_SECS = 60

// A late-2026 estimate and mainnet upload simulations put the deploy at ~316-330 XLM; estimate again before a real deploy.
const MAINNET_DEPLOYER_STROOPS = 330n * 10_000_000n

// 1 XLM of reserve, governance's setup calls (about 0.52 XLM at mainnet's settings on 2026-11-30) and its seven offers, with room.
const MAINNET_SETUP_ACCOUNT_XLM = "5"

// The contract's own floor (MIN_EPOCH_DURATION_FLOOR): one day, so outsiders
// cannot seal a stream of tiny epochs. Every network deploys with the floor
// itself, the simplest minimum that is always in bounds.
const MIN_EPOCH_DURATION_SECS = 24 * 60 * 60

// Twice the cooldown, so a valuation attested after the close lands before the notice ends.
const vaultConfigFor = (cooldownSecs: number): VaultConfig => ({
	notice_secs: 2 * cooldownSecs,
	min_epoch_duration_secs: MIN_EPOCH_DURATION_SECS,
})

const NETWORKS: Record<NetworkName, Network> = {
	local: {
		name: "local",
		rpcUrl: process.env["HARNESS_RPC_URL"] ?? "http://localhost:8000/rpc",
		passphrase: Networks.STANDALONE,
		funding: {
			kind: "root",
			secret: process.env["HARNESS_ROOT_SECRET"] ?? QUICKSTART_ROOT,
		},
		oracle: {
			freshness_duration: 300,
			cooldown_secs: LOCAL_COOLDOWN_SECS,
			...band,
		},
		vault: vaultConfigFor(LOCAL_COOLDOWN_SECS),
		shareToken: SHARE_TOKEN,
	},
	testnet: {
		name: "testnet",
		rpcUrl:
			process.env["HARNESS_RPC_URL"] ?? "https://soroban-testnet.stellar.org",
		passphrase: Networks.TESTNET,
		funding: { kind: "friendbot", url: "https://friendbot.stellar.org" },
		oracle: {
			freshness_duration: 3600,
			cooldown_secs: TESTNET_COOLDOWN_SECS,
			...band,
		},
		vault: vaultConfigFor(TESTNET_COOLDOWN_SECS),
		shareToken: SHARE_TOKEN,
	},
	mainnet: {
		name: "mainnet",
		rpcUrl:
			process.env["HARNESS_RPC_URL"] ??
			"https://soroban-rpc.mainnet.stellar.gateway.fm",
		passphrase: Networks.PUBLIC,
		funding: {
			kind: "deployer",
			required: MAINNET_DEPLOYER_STROOPS,
			startingBalance: MAINNET_SETUP_ACCOUNT_XLM,
		},
		oracle: {
			freshness_duration: 3600,
			cooldown_secs: MAINNET_COOLDOWN_SECS,
			...band,
		},
		vault: vaultConfigFor(MAINNET_COOLDOWN_SECS),
		shareToken: SHARE_TOKEN,
	},
}

export function networkNamed(name: string): Network {
	if (!Object.hasOwn(NETWORKS, name)) {
		throw new Error(
			`unknown network ${name}; expected ${Object.keys(NETWORKS).join(" or ")}`,
		)
	}
	return NETWORKS[name as NetworkName]
}

export function network(): Network {
	return networkFrom(process.argv, process.env)
}

/** The network a command runs on; `HARNESS_NETWORK` and `--network` must agree when both are given. */
export function networkFrom(
	argv: readonly string[],
	env: Record<string, string | undefined>,
): Network {
	const argIdx = argv.indexOf("--network")
	const argVal = argIdx !== -1 ? argv[argIdx + 1] : undefined
	const fromEnv = env["HARNESS_NETWORK"]
	if (fromEnv !== undefined && argVal !== undefined && fromEnv !== argVal)
		throw new Error(
			`HARNESS_NETWORK=${fromEnv} and --network ${argVal} disagree: nothing was done. Name one network, or unset HARNESS_NETWORK`,
		)
	const wanted = fromEnv ?? argVal ?? "local"
	if (!Object.hasOwn(NETWORKS, wanted)) {
		throw new Error(
			`unknown HARNESS_NETWORK ${wanted}; expected ${Object.keys(NETWORKS).join(" or ")}`,
		)
	}
	const net = NETWORKS[wanted as NetworkName]
	return withConfiguration(net, configurationFrom(net.name, env))
}

const TEST_ACCOUNTS_ONLY =
	"it signs with the harness's test accounts, which exist only on the local network and testnet"

export const FEED_ON_MAINNET =
	"a mainnet set is deployed whole, so it always has its feed"

// Runs before the command reads any key.
export function assertNotMainnet(
	net: Network,
	command: string,
	reason = TEST_ACCOUNTS_ONLY,
): void {
	if (net.name !== "mainnet") return
	throw new Error(
		`${command} does not run on mainnet: ${reason}. On mainnet only deploy, handover, multisig, claims and extend run.`,
	)
}

/** Refuses an RPC that serves another network than the one named, before anything is read from it or sent to it. */
export async function assertRpcServes(
	server: Pick<rpc.Server, "getNetwork">,
	net: { name: string; passphrase: string; rpcUrl: string },
): Promise<void> {
	const reported = (await server.getNetwork()).passphrase
	if (reported !== net.passphrase)
		throw new Error(
			`the RPC at ${net.rpcUrl} serves "${reported}", not ${net.name}'s "${net.passphrase}": nothing was read or sent. Check HARNESS_RPC_URL.`,
		)
}
