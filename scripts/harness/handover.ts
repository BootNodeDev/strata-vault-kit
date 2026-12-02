import { existsSync, rmSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"

import { rpc } from "@stellar/stellar-sdk"

import { SETUP_KEY_NAMES } from "./lib/accounts.js"
import { HANDOVER_ARGUMENTS, refuseUnknownArguments } from "./lib/arguments.js"
import { loadDeployment, REPO_ROOT } from "./lib/deployment.js"
import { rpcHandoverChain } from "./lib/handover-chain.js"
import { acknowledgedFrom } from "./lib/handover-comparison.js"
import {
	OWNER_TX_SECONDS,
	runHandover,
	type HandedOver,
} from "./lib/handover.js"
import { keysFile, readKeys } from "./lib/keys.js"
import { readMainnetConfig } from "./lib/mainnet.js"
import { network } from "./lib/network.js"
import { printoutOf } from "./lib/printout.js"
import { sourceCommit } from "./lib/provenance.js"

const POLL_MS = 5_000

function present(handed: HandedOver): Promise<void> {
	const { action } = handed
	console.log(
		printoutOf({
			...handed,
			signer: "The owner's wallet",
			what: `${action.kind} ${action.contract} (valid for ${OWNER_TX_SECONDS / 60} minutes)`,
			notes: [],
		}),
	)
	console.log("Waiting for the network to show it...")
	return Promise.resolve()
}

async function main(): Promise<void> {
	refuseUnknownArguments(process.argv.slice(2), HANDOVER_ARGUMENTS)
	const net = network()
	if (net.name === "local") {
		throw new Error(
			"a local deploy closes every setup itself; the hand-over runs on the local network in its scenario: npm run test:handover",
		)
	}
	const server = new rpc.Server(net.rpcUrl)
	const file = keysFile(net.name, REPO_ROOT)
	await runHandover({
		net,
		argv: process.argv,
		env: process.env,
		commit: sourceCommit(REPO_ROOT).commit,
		dryRun: process.argv.includes("--dry-run"),
		deleteKeys: process.argv.includes("--delete-keys"),
		acknowledged: acknowledgedFrom(process.argv),
		readConfig: () => readMainnetConfig(),
		readRecord: () => {
			const record = loadDeployment(net.name)
			const deployer = record.accounts.deployer?.public
			const governance = record.accounts.governance?.public
			if (deployer === undefined || governance === undefined)
				throw new Error(
					`deployed.${net.name}.json names no deployer or governance account`,
				)
			return {
				deployer,
				governance,
				contracts: record.contracts,
				asset: record.asset.contract,
				wasmHashes: record.wasmHashes,
				startLedger: record.startLedger,
			}
		},
		readSetupKeys: () => readKeys(net.name, REPO_ROOT, SETUP_KEY_NAMES),
		connect: (contracts) => rpcHandoverChain(net, server, contracts),
		present,
		now: () => Date.now(),
		sleep: (ms) => sleep(ms),
		pollMs: POLL_MS,
		deleteKeyFile: () => {
			if (existsSync(file)) rmSync(file)
		},
		log: (line) => console.log(line),
	})
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error)
	process.exitCode = 1
})
