import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { rpc } from "@stellar/stellar-sdk"

import {
	MULTISIG_APPLY_ARGUMENTS,
	MULTISIG_VERIFY_ARGUMENTS,
	refuseUnknownArguments,
} from "./lib/arguments.js"
import { PACKAGE_ROOT, REPO_ROOT } from "./lib/deployment.js"
import {
	confirmMainnet,
	MAINNET_CONFIG_FILE,
	readMainnetConfig,
} from "./lib/mainnet.js"
import { deployStarted, setupKeysOf } from "./lib/multisig-setup.js"
import {
	applyMultisig,
	rolesFileFor,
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
	console.log(`${authority}: wrote ${address} to ${file}`)
}

async function main(): Promise<void> {
	const [command, ...args] = process.argv.slice(2)
	if (command !== "verify" && command !== "apply")
		throw new Error(
			`name verify or apply first. Use ${MULTISIG_APPLY_ARGUMENTS.usage}`,
		)
	refuseUnknownArguments(
		args,
		command === "verify" ? MULTISIG_VERIFY_ARGUMENTS : MULTISIG_APPLY_ARGUMENTS,
	)
	const net = network()
	const server = new rpc.Server(net.rpcUrl, {
		allowHttp: net.name === "local",
	})
	await assertRpcServes(server, net)
	const configFile = rolesFileFor(
		net.name,
		optionValue(args, "--config"),
		MAINNET_CONFIG_FILE,
	)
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
		deployed: deployStarted(net.name),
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
