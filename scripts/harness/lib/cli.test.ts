import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
	Address,
	Asset,
	Keypair,
	Networks,
	type rpc,
	type xdr,
} from "@stellar/stellar-sdk"
import { describe, expect, it } from "vitest"

import { stellarAssetGenerator } from "./asset-client.js"
import {
	deployArgs,
	deployUploadedArgs,
	ensureAssetContract,
	lastWasmHash,
	pinClientSdk,
	rootSdkVersion,
	uploadArgs,
	uploadExpected,
	writeClientSources,
	type Rpc,
} from "./cli.js"
import { REPO_ROOT } from "./deployment.js"
import { type Network } from "./network.js"

const net: Rpc = {
	rpcUrl: "http://localhost:8000/rpc",
	passphrase: Networks.STANDALONE,
}

describe("deployArgs", () => {
	it("leaves out the separator when there are no constructor arguments", () => {
		expect(deployArgs("c.wasm", net, [])).not.toContain("--")
	})

	it("passes constructor arguments after the separator", () => {
		expect(deployArgs("c.wasm", net, { vault: "C1" }).slice(-3)).toEqual([
			"--",
			"--vault",
			"C1",
		])
	})
})

describe("deployUploadedArgs", () => {
	it("creates the contract from code already on the network, by its hash", () => {
		expect(deployUploadedArgs("ab".repeat(32), net, { vault: "C1" })).toEqual([
			"contract",
			"deploy",
			"--wasm-hash",
			"ab".repeat(32),
			"--rpc-url",
			net.rpcUrl,
			"--network-passphrase",
			net.passphrase,
			"--",
			"--vault",
			"C1",
		])
	})
})

describe("uploadExpected", () => {
	it("returns the hash the network got when it is the one checked", async () => {
		await expect(
			uploadExpected(
				() => Promise.resolve("ab".repeat(32)),
				"share_token",
				"ab".repeat(32),
			),
		).resolves.toBe("ab".repeat(32))
	})

	it("stops, naming the file, when the network got other code than the one checked", async () => {
		await expect(
			uploadExpected(
				() => Promise.resolve("cd".repeat(32)),
				"share_token",
				"ab".repeat(32),
			),
		).rejects.toThrow(
			`share_token: the network got Wasm ${"cd".repeat(32)}, but the deploy checked ${"ab".repeat(32)}`,
		)
	})
})

describe("uploadArgs", () => {
	it("uploads the Wasm to the given network", () => {
		expect(uploadArgs("c.wasm", net)).toEqual([
			"contract",
			"upload",
			"--wasm",
			"c.wasm",
			"--rpc-url",
			net.rpcUrl,
			"--network-passphrase",
			net.passphrase,
		])
	})
})

describe("lastWasmHash", () => {
	const hash = "ab".repeat(32)

	it("reads the hash the CLI prints last", () => {
		expect(lastWasmHash(`ℹ️ Simulating\n✅ Done\n${hash}\n`)).toBe(hash)
	})

	it("stops when the output names no hash", () => {
		expect(() => lastWasmHash("✅ Done\n")).toThrow(/no Wasm hash/)
	})
})

describe("ensureAssetContract", () => {
	it("returns the asset contract already on the network", async () => {
		const net = { passphrase: Networks.STANDALONE } as Network
		const issuer = Keypair.random()
		const asset = new Asset("USDC", issuer.publicKey())
		const id = asset.contractId(net.passphrase)
		const server = {
			getLedgerEntries(key: xdr.LedgerKey) {
				const contract = Address.fromScAddress(
					key.contractData().contract(),
				).toString()
				return Promise.resolve({
					entries: contract === id ? [{}] : [],
					latestLedger: 1,
				})
			},
		} as unknown as rpc.Server

		expect(await ensureAssetContract(net, server, asset, issuer)).toBe(id)
	})
})

describe("pinClientSdk", () => {
	it("pins a client's stellar-sdk dependency to the given version", () => {
		const pkg = {
			name: "example",
			dependencies: { "@stellar/stellar-sdk": "^14.5.0", buffer: "6.0.3" },
		}

		expect(pinClientSdk(pkg, "16.4.1")).toEqual({
			name: "example",
			dependencies: { "@stellar/stellar-sdk": "16.4.1", buffer: "6.0.3" },
		})
	})

	it("leaves a package without the dependency unchanged", () => {
		const pkg = { name: "example", dependencies: { buffer: "6.0.3" } }

		expect(pinClientSdk(pkg, "16.4.1")).toBe(pkg)
	})

	it("pins to the version the root package.json overrides", () => {
		const version = rootSdkVersion()
		const pkg = { dependencies: { "@stellar/stellar-sdk": "^14.5.0" } }

		expect(pinClientSdk(pkg, version)).toEqual({
			dependencies: { "@stellar/stellar-sdk": version },
		})
	})
})

describe("rootSdkVersion", () => {
	it("reads the stellar-sdk override from the root package.json", () => {
		const rootPkg = JSON.parse(
			readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
		) as { overrides?: Record<string, string> }

		expect(rootSdkVersion()).toBe(rootPkg.overrides?.["@stellar/stellar-sdk"])
	})
})

describe("writeClientSources", () => {
	it("writes the SDK's bindings named after the client, with its stellar-sdk pinned", async () => {
		const outDir = join(mkdtempSync(join(tmpdir(), "client-")), "asset")

		writeClientSources(outDir, await stellarAssetGenerator(), "16.4.1")

		const pkg = JSON.parse(
			readFileSync(join(outDir, "package.json"), "utf8"),
		) as { name: string; dependencies: Record<string, string> }
		expect(pkg.name).toBe("asset")
		expect(pkg.dependencies["@stellar/stellar-sdk"]).toBe("16.4.1")
		for (const file of ["index.ts", "types.ts", "client.ts"]) {
			expect(existsSync(join(outDir, "src", file))).toBe(true)
		}
	})
})
