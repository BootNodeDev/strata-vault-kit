import { existsSync, statSync } from "node:fs"
import { basename } from "node:path"
import { pathToFileURL } from "node:url"

import { buildReport, verifyFeed, wasmOf } from "./deploy.js"
import { deployUploaded, uploadExpected, uploadWasm } from "./lib/cli.js"
import { connectOn } from "./lib/clients.js"
import {
	refuseUnreproducibleSource,
	REPO_ROOT,
	saveDeployment,
	withFeed,
} from "./lib/deployment.js"
import { assertNotMainnet, FEED_ON_MAINNET, network } from "./lib/network.js"
import { sourceCommit, wasmHash } from "./lib/provenance.js"

// Adds a feed to a vault set deployed before the feed existed. It reads every
// other contract in the record; it deploys and writes nothing else.
async function main(): Promise<void> {
	const net = network()
	assertNotMainnet(net, "deploy:feed", FEED_ON_MAINNET)
	const feedWasm = wasmOf("sep40_feed")
	if (!existsSync(feedWasm)) {
		throw new Error(
			"no wasm for sep40_feed; run `stellar contract build` first",
		)
	}
	const c = connectOn(net)
	if (c.deployment.contracts.sep40_feed !== undefined) {
		throw new Error("the deployment already has a sep40_feed")
	}
	const source = sourceCommit(REPO_ROOT)
	refuseUnreproducibleSource(c.net.name, source, c.deployment.commit)
	const build = buildReport({ sep40_feed: feedWasm }, source.commit, false)
	if (build.refuse) throw new Error(build.message)
	console.log(build.message)
	const wasm = { hash: wasmHash(feedWasm), bytes: statSync(feedWasm).size }
	console.log(`deploying the feed to ${c.net.name} (${c.net.rpcUrl})`)

	const uploaded = await uploadExpected(
		() => uploadWasm(c.net, feedWasm, c.keys.deployer),
		"sep40_feed",
		wasm.hash,
	)
	const id = await deployUploaded(c.net, uploaded, c.keys.deployer, {
		vault: c.deployment.contracts.async_vault,
	})
	console.log("sep40_feed", id)

	const record = withFeed(c.deployment, id, wasm, source)
	console.log(
		`feed built at ${record.feedCommit}${record.feedUncommittedChanges ? " with uncommitted changes" : ""}`,
	)
	await verifyFeed(c.net, c.keys.outsider, record, c.server)

	const kept = saveDeployment(record)
	if (kept !== undefined)
		console.log(`kept the previous record as ${basename(kept)}`)
	console.log(`wrote deployed.${c.net.name}.json`)
	if (c.net.name === "testnet") {
		console.log(
			"updated environments.toml [staging.contracts], deployments/staging.json and the README addresses: commit all three, or the app keeps building against the previous contracts",
		)
	}
}

const invokedDirectly =
	process.argv[1] !== undefined &&
	import.meta.url === pathToFileURL(process.argv[1]).href

if (invokedDirectly) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : error)
		process.exitCode = 1
	})
}
