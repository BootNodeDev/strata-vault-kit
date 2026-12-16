import { existsSync, readFileSync } from "node:fs"

import { SETUP_KEY_NAMES } from "./accounts.js"
import {
	deploymentFile,
	incompleteFile,
	PACKAGE_ROOT,
	REPO_ROOT,
	type Deployment,
} from "./deployment.js"
import { keysFile, readKeys } from "./keys.js"
import { type NetworkName } from "./network.js"

export interface SetupDirs {
	package: string
	repo: string
}

const DEFAULT_DIRS: SetupDirs = { package: PACKAGE_ROOT, repo: REPO_ROOT }

export const hasDeployed = (
	name: NetworkName,
	dirs: SetupDirs = DEFAULT_DIRS,
): boolean =>
	name === "mainnet" && existsSync(deploymentFile(name, dirs.package))

export const deployStarted = (
	name: NetworkName,
	dirs: SetupDirs = DEFAULT_DIRS,
): boolean =>
	hasDeployed(name, dirs) ||
	(name === "mainnet" && existsSync(incompleteFile(name, dirs.package)))

// Only mainnet has a hand-over that retires the setup keys; testnet keeps them.
export function setupKeysOf(
	name: NetworkName,
	dirs: SetupDirs = DEFAULT_DIRS,
): string[] {
	if (name !== "mainnet") return []
	const keys: string[] = []
	if (hasDeployed(name, dirs)) {
		const { accounts } = JSON.parse(
			readFileSync(deploymentFile(name, dirs.package), "utf8"),
		) as Deployment
		for (const account of [accounts.deployer, accounts.governance])
			if (account !== undefined) keys.push(account.public)
	}
	if (existsSync(keysFile(name, dirs.repo)))
		for (const key of Object.values(readKeys(name, dirs.repo, SETUP_KEY_NAMES)))
			keys.push(key.publicKey())
	return [...new Set(keys)]
}
