import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import {
	contractIds,
	networkOf,
	selectedEnvironment,
} from "../../lib/environments.mjs"

import { type Rpc } from "./cli.js"
import { REPO_ROOT } from "./deployment.js"
import {
	networkNamed,
	networkOfEnvironment,
	type NetworkName,
} from "./network.js"
import { extendLedgers } from "./ttl.js"

export interface ExtendTarget {
	network: string
	source: string
	rpc: Rpc
	contracts: Array<[string, string]>
	// How far each entry's live-until ledger is moved ahead of the latest ledger.
	ledgers: number
}

interface DeploymentRecord {
	network?: unknown
	contracts?: unknown
	asset?: unknown
}

const USAGE =
	"npm run extend -w scripts/harness -- --config <record> [--days <days>]"

interface ParsedFlags {
	config?: string
	env?: string
	days?: string
}

const FLAGS = ["--config", "--env", "--days"] as const

/**
 * Without the `--` separator, npm swallows `--config`/`--env` on its own,
 * silently handing the script whatever is left over. Accept only the two
 * known flags, each immediately followed by its value.
 */
function parseArgv(argv: readonly string[]): ParsedFlags {
	const flags: ParsedFlags = {}
	for (let at = 0; at < argv.length; at += 2) {
		const flag = argv[at]
		if (!FLAGS.some((known) => known === flag))
			throw new Error(`unexpected argument "${flag}"; use ${USAGE}`)
		const value = argv[at + 1]
		if (value === undefined || value.startsWith("--"))
			throw new Error(`${flag} needs a value; use ${USAGE}`)
		if (flag === "--config") flags.config = value
		else if (flag === "--env") flags.env = value
		else flags.days = value
	}
	return flags
}

function assetContract(asset: unknown): string | undefined {
	if (typeof asset !== "object" || asset === null) return undefined
	const contract = (asset as Record<string, unknown>)["contract"]
	return typeof contract === "string" ? contract : undefined
}

function recordContracts(
	record: DeploymentRecord,
	source: string,
): Array<[string, string]> {
	const raw = record.contracts
	if (typeof raw !== "object" || raw === null || Array.isArray(raw))
		throw new Error(`${source} lists no contracts`)

	const contracts: Array<[string, string]> = []
	for (const [name, id] of Object.entries(raw)) {
		if (typeof id !== "string")
			throw new Error(
				`${source} has a contract id that is not a string: ${name}`,
			)
		contracts.push([name, id])
	}
	if (record.asset !== undefined) {
		const contract = assetContract(record.asset)
		if (contract === undefined)
			throw new Error(`${source} has a contract id that is not a string: asset`)
		contracts.push(["asset", contract])
	}
	if (contracts.length === 0) throw new Error(`${source} lists no contracts`)
	return contracts
}

export function resolveTarget(
	argv: readonly string[],
	env: Record<string, string | undefined>,
	readFile: (path: string) => string = (p) => readFileSync(p, "utf8"),
): ExtendTarget {
	const { config, env: envFlag, days } = parseArgv(argv)
	if (days !== undefined && !/^[1-9]\d*$/.test(days))
		throw new Error(`--days takes a whole number of days above 0, not ${days}`)
	const toml = () => readFile(join(REPO_ROOT, "environments.toml"))
	const reach = (network: NetworkName) =>
		extendLedgers(network, days === undefined ? undefined : Number(days))
	const networkOfName = (environment: string): NetworkName => {
		const network = networkOfEnvironment(environment)
		if (network === undefined)
			throw new Error(`environment ${environment} has no harness network`)
		return network
	}

	if (config === undefined) {
		const name = envFlag ?? selectedEnvironment(env)
		const network = networkOfName(name)
		// Extending spends real XLM on mainnet: an exported ADDRESSES_ENV alone never reaches it.
		if (network === "mainnet" && envFlag === undefined)
			throw new Error(
				`ADDRESSES_ENV=${name} points extend at mainnet, where it spends real XLM: name it on the command line with --env ${name}, or pass a mainnet record with --config`,
			)
		const ledgers = reach(network)
		const { rpcUrl, networkPassphrase } = networkOf(toml(), name)
		return {
			network: name,
			source: "environments.toml",
			rpc: { rpcUrl, passphrase: networkPassphrase },
			contracts: contractIds(toml(), name).map(
				({ name: contract, id }) => [contract, id] as [string, string],
			),
			ledgers,
		}
	}

	// npm runs workspace scripts from the workspace; resolve from where it was called.
	const path = resolve(env["INIT_CWD"] ?? process.cwd(), config)
	let parsed: unknown
	try {
		parsed = JSON.parse(readFile(path))
	} catch (cause) {
		throw new Error(`${config} is not valid JSON (${String(cause)})`)
	}
	if (typeof parsed !== "object" || parsed === null)
		throw new Error(`${config} is not a JSON object`)
	const record = parsed as DeploymentRecord
	if (
		record.network !== "local" &&
		record.network !== "testnet" &&
		record.network !== "mainnet"
	)
		throw new Error(`${config} has no network of local, testnet or mainnet`)
	const contracts = recordContracts(record, config)

	if (envFlag === undefined) {
		const ledgers = reach(record.network)
		const { rpcUrl, passphrase } = networkNamed(record.network)
		return {
			network: record.network,
			source: `record ${config}`,
			rpc: { rpcUrl, passphrase },
			contracts,
			ledgers,
		}
	}

	const ledgers = reach(networkOfName(envFlag))
	const { rpcUrl, networkPassphrase } = networkOf(toml(), envFlag)
	return {
		network: envFlag,
		source: `--env, overriding the record's ${record.network}`,
		rpc: { rpcUrl, passphrase: networkPassphrase },
		contracts,
		ledgers,
	}
}

export function describeTarget(target: ExtendTarget): string {
	return `using network ${target.network} (${target.source}), RPC ${target.rpc.rpcUrl}`
}
