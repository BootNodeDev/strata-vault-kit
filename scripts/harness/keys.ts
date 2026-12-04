import { relative } from "node:path"

import { ACCOUNT_NAMES } from "./lib/accounts.js"
import { REPO_ROOT } from "./lib/deployment.js"
import { ensureKeys } from "./lib/keys.js"
import { assertNotMainnet, network } from "./lib/network.js"

function main(): void {
	const net = network()
	assertNotMainnet(net, "keys")
	const { file, accounts, created } = ensureKeys(net.name, REPO_ROOT)
	console.log(
		`account keys in ${relative(REPO_ROOT, file)} (${created.length} new)`,
	)
	for (const name of ACCOUNT_NAMES) {
		const mark = created.includes(name) ? "  new" : ""
		console.log(`${name.padEnd(10)} ${accounts[name].publicKey()}${mark}`)
	}
}

try {
	main()
} catch (error: unknown) {
	console.error(error instanceof Error ? error.message : error)
	process.exitCode = 1
}
