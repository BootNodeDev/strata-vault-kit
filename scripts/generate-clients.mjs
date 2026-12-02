#!/usr/bin/env node
// Generates a typed client per deployed contract from its on-chain spec, so a
// build needs Node and RPC access only, with no cargo or Stellar CLI.
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { BindingGenerator, rpc, xdr } from "@stellar/stellar-sdk"
import { manifestFor, writeCheckedClients } from "./lib/clients.mjs"
import {
	contractIds,
	networkOf,
	selectedEnvironment,
} from "./lib/environments.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const toml = readFileSync(resolve(repoRoot, "environments.toml"), "utf8")
const environment = selectedEnvironment(process.env)
const contracts = contractIds(toml, environment)
const manifest = manifestFor(repoRoot, environment)
const { rpcUrl, networkPassphrase, allowHttp } = networkOf(toml, environment)
const server = new rpc.Server(rpcUrl, { allowHttp })

const deployedCode = async ({ name, id }) => {
	const instance = await server.getContractInstance(id)
	const builtIn =
		instance.executable().switch() ===
		xdr.ContractExecutableType.contractExecutableStellarAsset()
	const wasm = builtIn
		? undefined
		: await server.getContractWasmByContractId(id)
	return { name, id, wasm }
}

// From the bytes just checked, so the client is the code the manifest records.
const generate = async ({ name, id, wasm }) => {
	const generator =
		wasm === undefined
			? await BindingGenerator.fromContractId(id, server)
			: BindingGenerator.fromWasm(wasm)
	return generator.generate({
		contractName: name,
		contractAddress: id,
		rpcUrl,
		networkPassphrase,
	})
}

await writeCheckedClients(
	resolve(repoRoot, "app-lib/clients"),
	await Promise.all(contracts.map(deployedCode)),
	manifest,
	generate,
)

console.log(`clients: ${contracts.length} from [${environment}.contracts]`)
