import { createHash } from "node:crypto"
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"
import {
	missingClients,
	manifestFor,
	missingClientsMessage,
	writeCheckedClients,
	writeClient,
} from "./clients.mjs"

const repo = (contracts, clients, { unbuilt = [], examples = [] } = {}) => {
	const root = mkdtempSync(join(tmpdir(), "clients-"))
	for (const name of contracts) {
		mkdirSync(join(root, "contracts", name), { recursive: true })
	}
	for (const name of examples) {
		mkdirSync(join(root, "examples", name), { recursive: true })
	}
	for (const name of clients) {
		const client = join(root, "app-lib", "clients", name)
		mkdirSync(join(client, "src"), { recursive: true })
		writeFileSync(join(client, "src", "index.ts"), "export {}\n")
		if (unbuilt.includes(name)) continue
		mkdirSync(join(client, "dist"), { recursive: true })
		writeFileSync(join(client, "dist", "index.js"), "export {}\n")
	}
	return root
}

const source = (name) => `app-lib/clients/${name}/src/index.ts`
const compiled = (name) => `app-lib/clients/${name}/dist/index.js`

describe("missingClients", () => {
	it("finds none when every contract and the asset have a client", () => {
		const root = repo(
			["async-vault", "nav-oracle"],
			["async_vault", "nav_oracle", "asset"],
		)

		expect(missingClients(root)).toEqual([])
		expect(missingClients(root, { compiled: true })).toEqual([])
	})

	it("names each contract without a client, in its underscored form", () => {
		const root = repo(["async-vault", "nav-oracle"], ["async_vault", "asset"])

		expect(missingClients(root)).toEqual([source("nav_oracle")])
	})

	it("needs a client for the asset, which has no crate", () => {
		const root = repo(["async-vault"], ["async_vault"])

		expect(missingClients(root)).toEqual([source("asset")])
	})

	it("passes the test guard with sources alone, since the tests import src", () => {
		const root = repo(["async-vault"], ["async_vault", "asset"], {
			unbuilt: ["async_vault", "asset"],
		})

		expect(missingClients(root)).toEqual([])
	})

	it("fails the typecheck guard without each contract client's dist, which the harness imports", () => {
		const root = repo(["async-vault"], ["async_vault", "asset"], {
			unbuilt: ["async_vault", "asset"],
		})

		const missing = missingClients(root, { compiled: true })

		expect(missing).toEqual([compiled("async_vault")])
		expect(missingClientsMessage(missing)).toContain("npm run build:clients")
	})

	it("needs a client for each example contract too", () => {
		const root = repo(["async-vault"], ["async_vault", "asset"], {
			examples: ["sep40-consumer"],
		})

		expect(missingClients(root)).toEqual([source("sep40_consumer")])
	})

	it("names them all when the clients folder is empty", () => {
		const root = repo(["async-vault", "share-token"], [])
		mkdirSync(join(root, "app-lib", "clients"), { recursive: true })

		expect(missingClients(root, { compiled: true })).toEqual([
			source("async_vault"),
			compiled("async_vault"),
			source("share_token"),
			compiled("share_token"),
			source("asset"),
		])
	})
})

describe("missingClientsMessage", () => {
	it("lists each missing path and the command that generates them", () => {
		const message = missingClientsMessage([source("asset")])

		expect(message).toContain(source("asset"))
		expect(message).toContain("stellar contract build && npm run build:clients")
	})
})

const files = {
	index: "export * from './client.js'\n",
	types: "export {}\n",
	client: "export class Client {}\n",
	packageJson: '{\n  "name": "generated-name",\n  "version": "0.0.1"\n}\n',
	tsConfig: "{}\n",
}

describe("writeClient", () => {
	it("writes the generated sources where the app imports them", () => {
		const root = repo(["async-vault"], [])

		writeClient(join(root, "app-lib", "clients", "async_vault"), files)

		const src = join(root, "app-lib", "clients", "async_vault", "src")
		expect(readFileSync(join(src, "index.ts"), "utf8")).toBe(files.index)
		expect(readFileSync(join(src, "types.ts"), "utf8")).toBe(files.types)
		expect(readFileSync(join(src, "client.ts"), "utf8")).toBe(files.client)
	})

	it("names the package after the client", () => {
		const root = repo([], [])

		writeClient(join(root, "app-lib", "clients", "nav_oracle"), files)

		const pkg = JSON.parse(
			readFileSync(
				join(root, "app-lib", "clients", "nav_oracle", "package.json"),
				"utf8",
			),
		)
		expect(pkg).toEqual({ name: "nav_oracle", version: "0.0.1" })
	})
})

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

const vaultWasm = Buffer.from("vault code")
const oracleWasm = Buffer.from("oracle code")

const deployed = [
	{ name: "async_vault", id: "CVAULT", wasm: vaultWasm },
	{ name: "nav_oracle", id: "CORACLE", wasm: oracleWasm },
	{ name: "asset", id: "CASSET" },
]

const shipped = (name, id, wasm) => ({
	[name]: { id, wasmSha256: sha256(wasm), wasmBytes: wasm.length },
})

const manifest = (contracts, asset = "CASSET") => ({
	environment: "staging",
	networkPassphrase: "Test SDF Network ; September 2015",
	commit: "0123456789abcdef0123456789abcdef01234567",
	startLedger: 100,
	contracts,
	code: {},
	asset: { id: asset },
})

const bothShipped = () => ({
	...shipped("async_vault", "CVAULT", vaultWasm),
	...shipped("nav_oracle", "CORACLE", oracleWasm),
})

describe("writeCheckedClients", () => {
	it("writes every client when each Wasm matches the manifest", async () => {
		const clients = join(repo([], []), "app-lib", "clients")

		await writeCheckedClients(
			clients,
			deployed,
			manifest(bothShipped()),
			async () => files,
		)

		for (const name of ["async_vault", "nav_oracle", "asset"]) {
			expect(existsSync(join(clients, name, "src", "index.ts"))).toBe(true)
		}
	})

	it("reads a manifest that says how its Wasm was built", async () => {
		const clients = join(repo([], []), "app-lib", "clients")

		await writeCheckedClients(
			clients,
			deployed,
			{
				...manifest(bothShipped()),
				wasmBuild: {
					kind: "container",
					comparedWith: "ci-hashes.log",
					comparedWithSha256: "ab".repeat(32),
				},
			},
			async () => files,
		)

		expect(existsSync(join(clients, "async_vault", "src", "index.ts"))).toBe(
			true,
		)
	})

	it("a Wasm that does not match the manifest stops client generation and names the contract", async () => {
		const clients = join(repo([], []), "app-lib", "clients")
		const recorded = "ab".repeat(32)
		const generate = vi.fn(async () => files)

		const written = writeCheckedClients(
			clients,
			deployed,
			manifest({
				...shipped("async_vault", "CVAULT", vaultWasm),
				nav_oracle: { id: "CORACLE", wasmSha256: recorded, wasmBytes: 1 },
			}),
			generate,
		)

		await expect(written).rejects.toThrow(
			`nav_oracle at CORACLE runs Wasm ${sha256(oracleWasm)}, but deployments/staging.json records ${recorded}`,
		)
		expect(generate).not.toHaveBeenCalled()
		expect(existsSync(clients)).toBe(false)
	})

	it("a contract missing from the manifest stops it too", async () => {
		const clients = join(repo([], []), "app-lib", "clients")
		const generate = vi.fn(async () => files)
		const vault = shipped("async_vault", "CVAULT", vaultWasm)

		await expect(
			writeCheckedClients(clients, deployed, manifest(vault), generate),
		).rejects.toThrow(
			"nav_oracle at CORACLE is not in deployments/staging.json",
		)
		await expect(
			writeCheckedClients(
				clients,
				deployed,
				manifest({ ...vault, ...shipped("nav_oracle", "COTHER", oracleWasm) }),
				generate,
			),
		).rejects.toThrow(
			"nav_oracle at CORACLE is not in deployments/staging.json",
		)
		expect(generate).not.toHaveBeenCalled()
		expect(existsSync(clients)).toBe(false)
	})

	it("a recorded contract whose id points at an asset contract stops generation", async () => {
		const clients = join(repo([], []), "app-lib", "clients")
		const generate = vi.fn(async () => files)
		const oracleAtTheAsset = [
			deployed[0],
			{ name: "nav_oracle", id: "CASSET" },
			deployed[2],
		]

		await expect(
			writeCheckedClients(
				clients,
				oracleAtTheAsset,
				manifest(bothShipped()),
				generate,
			),
		).rejects.toThrow("nav_oracle at CASSET runs no Wasm")
		expect(generate).not.toHaveBeenCalled()
		expect(existsSync(clients)).toBe(false)
	})

	it("an asset id that differs from the manifest stops generation", async () => {
		const clients = join(repo([], []), "app-lib", "clients")
		const generate = vi.fn(async () => files)

		await expect(
			writeCheckedClients(
				clients,
				deployed,
				manifest(bothShipped(), "COTHERASSET"),
				generate,
			),
		).rejects.toThrow(
			"asset is CASSET, but deployments/staging.json records COTHERASSET",
		)
		expect(generate).not.toHaveBeenCalled()
		expect(existsSync(clients)).toBe(false)
	})

	it("checks nothing for ids a local deploy registered, which have no manifest", async () => {
		const clients = join(repo([], []), "app-lib", "clients")

		await writeCheckedClients(clients, deployed, undefined, async () => files)

		expect(existsSync(join(clients, "nav_oracle", "src", "index.ts"))).toBe(
			true,
		)
	})
})

describe("manifestFor", () => {
	it("reads the environment's manifest from deployments/", () => {
		const root = repo([], [])
		mkdirSync(join(root, "deployments"))
		writeFileSync(
			join(root, "deployments", "staging.json"),
			JSON.stringify(manifest({})),
		)

		expect(manifestFor(root, "staging")).toEqual(manifest({}))
	})

	it("names the file it needs when the environment has none", () => {
		expect(() => manifestFor(repo([], []), "staging")).toThrow(
			"deployments/staging.json",
		)
	})

	it("needs one for any environment but development, however its ids are written", () => {
		expect(() => manifestFor(repo([], []), "testing")).toThrow(
			"deployments/testing.json",
		)
	})

	it("has none for development, whose contracts a local deploy built", () => {
		expect(manifestFor(repo([], []), "development")).toBeUndefined()
	})
})
