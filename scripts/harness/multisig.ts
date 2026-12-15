import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { rpc } from "@stellar/stellar-sdk"

import { MULTISIG_ARGUMENTS, refuseUnknownArguments } from "./lib/arguments.js"
import {
	deploymentFile,
	loadDeployment,
	PACKAGE_ROOT,
	REPO_ROOT,
} from "./lib/deployment.js"
import {
	confirmMainnet,
	MAINNET_CONFIG_FILE,
	readMainnetConfig,
} from "./lib/mainnet.js"
import {
	applyMultisig,
	parseMultisigFile,
	verifyAuthorities,
	type Authority,
} from "./lib/multisig.js"
import { assertRpcServes, network } from "./lib/network.js"
import { sourceCommit } from "./lib/provenance.js"

const MULTISIG_FILE = join(PACKAGE_ROOT, "multisig.json")

function optionValue(
	args: readonly string[],
	name: string,
): string | undefined {
	const at = args.indexOf(name)
	return at === -1 ? undefined : args[at + 1]
}

function setupKeysOf(name: Parameters<typeof deploymentFile>[0]): string[] {
	if (!existsSync(deploymentFile(name))) return []
	const { accounts } = loadDeployment(name)
	return [accounts.deployer?.public, accounts.governance?.public].filter(
		(key): key is string => key !== undefined,
	)
}

function saveAddress(
	file: string,
	authority: Authority,
	address: string,
): void {
	const raw = JSON.parse(readFileSync(file, "utf8")) as {
		owner?: string
		roles?: Record<string, string>
	}
	if (authority === "governance") raw.owner = address
	else raw.roles = { ...raw.roles, [authority]: address }
	writeFileSync(file, `${JSON.stringify(raw, null, "\t")}\n`)
}

async function main(): Promise<void> {
	const [command, ...args] = process.argv.slice(2)
	if (command !== "verify" && command !== "apply")
		throw new Error(
			`name verify or apply first. Use ${MULTISIG_ARGUMENTS.usage}`,
		)
	refuseUnknownArguments(args, MULTISIG_ARGUMENTS)
	const net = network()
	const server = new rpc.Server(net.rpcUrl)
	await assertRpcServes(server, net)
	const configFile = optionValue(args, "--config") ?? MAINNET_CONFIG_FILE
	const config = readMainnetConfig(configFile)
	const setupKeys = setupKeysOf(net.name)
	if (command === "verify") {
		const { lines, problems } = await verifyAuthorities(
			net,
			server,
			config,
			setupKeys,
		)
		lines.forEach((line) => console.log(line))
		if (problems.length > 0)
			throw new Error(`verify fails:\n  ${problems.join("\n  ")}`)
		console.log("verify passes")
		return
	}
	const file = parseMultisigFile(
		readFileSync(optionValue(args, "--file") ?? MULTISIG_FILE, "utf8"),
	)
	await applyMultisig({
		net,
		server,
		config,
		file,
		setupKeys,
		deployed: existsSync(deploymentFile(net.name)),
		send: args.includes("--send"),
		env: process.env,
		confirm: () =>
			confirmMainnet(
				process.argv,
				process.env,
				sourceCommit(REPO_ROOT).commit,
				"multisig setup",
			),
		saveAddress: (authority, address) =>
			saveAddress(configFile, authority, address),
		log: (line) => console.log(line),
	})
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error)
	process.exitCode = 1
})
