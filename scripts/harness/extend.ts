import { rpc } from "@stellar/stellar-sdk"

import { describeTarget, resolveTarget } from "./lib/extend-target.js"
import { keepDeploymentAlive } from "./lib/keep-alive.js"
import { assertRpcServes } from "./lib/network.js"
import {
	DAY_LEDGERS,
	latestLedger,
	readMaxEntryTtl,
	withinLifetime,
} from "./lib/ttl.js"

// Restores, when archived, and extends each contract instance, the
// Wasm it runs, the Wasm the registry deploys investor identities from and each
// pending timelock change, so an idle deployment stays callable. Extending
// needs no authority: any funded account pays.

async function main(): Promise<void> {
	if (!process.env["STELLAR_ACCOUNT"])
		throw new Error(
			"set STELLAR_ACCOUNT to a funded account: a stellar CLI identity name or a secret key",
		)
	const target = resolveTarget(process.argv.slice(2), process.env)
	console.log(describeTarget(target))
	const server = new rpc.Server(target.rpc.rpcUrl, {
		allowHttp: target.rpc.rpcUrl.startsWith("http://"),
	})
	await assertRpcServes(server, {
		name: target.network,
		passphrase: target.rpc.passphrase,
		rpcUrl: target.rpc.rpcUrl,
	})
	withinLifetime(target.ledgers, await readMaxEntryTtl(server))
	const latest = await latestLedger(target.rpc)
	console.log(
		`extending ${target.contracts.length} contracts by ${target.ledgers / DAY_LEDGERS} days (${target.ledgers} ledgers), latest ledger ${latest}`,
	)
	await keepDeploymentAlive(
		target.rpc,
		target.contracts,
		undefined,
		undefined,
		target.ledgers,
	)
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error)
	process.exitCode = 1
})
