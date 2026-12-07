// Types for clients.mjs, which the harness imports from TypeScript.
import type { BindingGenerator } from "@stellar/stellar-sdk"

import type { DeploymentManifest } from "../harness/lib/deployment.js"

export function missingClients(
	root: string,
	options?: { compiled?: boolean },
): string[]

export function missingClientsMessage(missing: string[]): string

export function writeClient(
	dir: string,
	files: ReturnType<BindingGenerator["generate"]>,
): void

// A Stellar Asset Contract has no `wasm`.
export interface DeployedContract {
	name: string
	id: string
	wasm?: Uint8Array
}

export function manifestFor(
	root: string,
	environment: string,
): DeploymentManifest | undefined

export function writeCheckedClients(
	dir: string,
	deployed: DeployedContract[],
	manifest: DeploymentManifest | undefined,
	generate: (
		contract: DeployedContract,
	) => Promise<ReturnType<BindingGenerator["generate"]>>,
): Promise<void>
