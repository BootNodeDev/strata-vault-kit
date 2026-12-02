import { setTimeout as sleep } from "node:timers/promises"

import { Asset, Keypair, rpc } from "@stellar/stellar-sdk"

import { CLAIMS_ARGUMENTS, refuseUnknownArguments } from "./lib/arguments.js"
import {
	claimsRecordFile,
	readClaimsRecord,
	writeClaimsRecord,
} from "./lib/claims-record.js"
import { loadDeployment, REPO_ROOT } from "./lib/deployment.js"
import { readMainnetConfig } from "./lib/mainnet.js"
import { network } from "./lib/network.js"
import { rpcClaimsChain } from "./lib/onboarding-chain.js"
import { runClaims, type ToSign } from "./lib/onboarding.js"
import { printoutOf } from "./lib/printout.js"
import { sourceCommit } from "./lib/provenance.js"

function present(tx: ToSign): Promise<void> {
	console.log(printoutOf(tx))
	return Promise.resolve()
}

async function main(): Promise<void> {
	refuseUnknownArguments(process.argv.slice(2), CLAIMS_ARGUMENTS)
	const net = network()
	if (net.name === "local") {
		throw new Error(
			"the local network's wallets onboard in their scenarios; on the local network this runs in npm run test:handover",
		)
	}
	const server = new rpc.Server(net.rpcUrl)
	const claimsFile = claimsRecordFile(net.name)
	await runClaims({
		net,
		argv: process.argv,
		env: process.env,
		commit: sourceCommit(REPO_ROOT).commit,
		dryRun: process.argv.includes("--dry-run"),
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
				asset: record.asset,
			}
		},
		readClaims: () => readClaimsRecord(claimsFile),
		writeClaims: (record) => writeClaimsRecord(claimsFile, record),
		newKey: () => Keypair.random(),
		connect: ({ contracts, asset }) =>
			rpcClaimsChain(
				net,
				server,
				contracts,
				new Asset(asset.code, asset.issuer),
			),
		present,
		now: () => Date.now(),
		sleep: (ms) => sleep(ms),
		pollMs: 5_000,
		log: (line) => console.log(line),
	})
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error)
	process.exitCode = 1
})
