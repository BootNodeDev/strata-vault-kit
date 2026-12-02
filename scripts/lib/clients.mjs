import { createHash } from "node:crypto"
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs"
import { basename, join } from "node:path"

const crateNames = (dir) =>
	existsSync(dir)
		? readdirSync(dir, { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => entry.name.replaceAll("-", "_"))
		: []

// Examples (`examples/`) are third-party contracts, not kit crates, but they
// still need a generated client.
const crateClients = (root) =>
	[
		...crateNames(join(root, "contracts")),
		...crateNames(join(root, "examples")),
	].sort()

// Tests import `src/`; the type check also needs each contract client's `dist/`.
export const missingClients = (root, { compiled = false } = {}) =>
	[
		...crateClients(root).flatMap((name) => [
			`app-lib/clients/${name}/src/index.ts`,
			...(compiled ? [`app-lib/clients/${name}/dist/index.js`] : []),
		]),
		"app-lib/clients/asset/src/index.ts",
	].filter((path) => !existsSync(join(root, path)))

export const missingClientsMessage = (missing) =>
	[
		"",
		"The generated contract clients are missing:",
		"",
		...missing.map((path) => `  - ${path}`),
		"",
		"Build the contracts and generate the clients first:",
		"",
		"  stellar contract build && npm run build:clients",
		"",
	].join("\n")

export const writeClient = (dir, files) => {
	const name = basename(dir)
	mkdirSync(join(dir, "src"), { recursive: true })
	const sources = {
		"src/index.ts": files.index,
		"src/types.ts": files.types,
		"src/client.ts": files.client,
		"package.json": files.packageJson.replace(
			/"name": "[^"]+"/,
			`"name": "${name}"`,
		),
		"tsconfig.json": files.tsConfig,
	}
	for (const [path, content] of Object.entries(sources)) {
		writeFileSync(join(dir, path), content)
	}
}

const manifestPath = (environment) => `deployments/${environment}.json`

// `development` runs the contracts a local deploy built from this checkout,
// so it has nothing to check against. Every other environment needs one.
export const manifestFor = (root, environment) => {
	if (environment === "development") return undefined
	const path = manifestPath(environment)
	if (!existsSync(join(root, path))) {
		throw new Error(
			`${path} is missing. The clients for [${environment}.contracts] are checked against the manifest the harness deploy writes there; commit it with the ids.`,
		)
	}
	return JSON.parse(readFileSync(join(root, path), "utf8"))
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

const checkShippedCode = (deployed, manifest) => {
	const path = manifestPath(manifest.environment)
	for (const { name, id, wasm } of deployed) {
		if (name === "asset") {
			if (manifest.asset?.id !== id) {
				throw new Error(
					`asset is ${id}, but ${path} records ${manifest.asset?.id}. No client was written.`,
				)
			}
			// A Stellar Asset Contract runs code built into the network.
			if (wasm === undefined) continue
		}
		if (wasm === undefined) {
			throw new Error(
				`${name} at ${id} runs no Wasm: it is a Stellar Asset Contract, which only asset may be. No client was written.`,
			)
		}
		const shipped = manifest.contracts[name]
		if (shipped?.id !== id) {
			throw new Error(
				`${name} at ${id} is not in ${path}, so nothing records the code it should run. No client was written.`,
			)
		}
		const actual = sha256(wasm)
		if (actual !== shipped.wasmSha256) {
			throw new Error(
				`${name} at ${id} runs Wasm ${actual}, but ${path} records ${shipped.wasmSha256}. No client was written.`,
			)
		}
	}
}

// Checks every contract before generating any client, so a mismatch leaves
// the clients as they were.
export const writeCheckedClients = async (
	dir,
	deployed,
	manifest,
	generate,
) => {
	if (manifest !== undefined) checkShippedCode(deployed, manifest)
	const generated = await Promise.all(deployed.map(generate))
	deployed.forEach(({ name }, i) => writeClient(join(dir, name), generated[i]))
}
