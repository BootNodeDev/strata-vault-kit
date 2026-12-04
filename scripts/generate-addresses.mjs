#!/usr/bin/env node
// Emits the deployed addresses as a module the app can import, so a build that
// cannot reach the network still knows which contracts it talks to.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
	addressesModule,
	contractIds,
	selectedEnvironment,
} from "./lib/environments.mjs"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const source = resolve(repoRoot, "environments.toml")
const target = resolve(repoRoot, "app/src/config/addresses.ts")

const environment = selectedEnvironment(process.env)

const toml = readFileSync(source, "utf8")
const addresses = contractIds(toml, environment)

mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, addressesModule(toml, environment, addresses))

console.log(`addresses.ts: ${addresses.length} from [${environment}.contracts]`)
