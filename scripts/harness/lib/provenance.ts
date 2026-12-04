import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"

import {
	CONTAINER_STAMP,
	type ContainerBuildStatus,
} from "../../lib/wasm-hashes.mjs"
import { type WasmBuild, type WasmName } from "./deployment.js"

export function wasmHash(file: string): string {
	return createHash("sha256").update(readFileSync(file)).digest("hex")
}

// `git status --porcelain -z` entries; a rename or copy is followed by its old path.
function changedPathsOf(status: string): string[] {
	const fields = status.split("\0")
	const paths: string[] = []
	for (let i = 0; i < fields.length; i++) {
		const entry = fields[i] ?? ""
		if (entry === "") continue
		paths.push(entry.slice(3))
		if (entry[0] === "R" || entry[0] === "C") i++
	}
	return paths
}

export function sourceCommit(dir: string): {
	commit: string
	uncommittedChanges: boolean
	changedPaths: string[]
} {
	const git = (...args: string[]): string => {
		try {
			return execFileSync("git", ["-C", dir, ...args], {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
			})
		} catch (error) {
			// Default stdio forwards the child's stderr to ours; capture it instead.
			const stderr =
				error instanceof Error && "stderr" in error
					? String((error as { stderr?: unknown }).stderr).trim()
					: ""
			throw new Error(
				`git ${args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`,
			)
		}
	}

	const commit = git("rev-parse", "HEAD").trim()
	const changedPaths = changedPathsOf(
		git("status", "--porcelain", "-z", "--untracked-files=no"),
	)
	return { commit, uncommittedChanges: changedPaths.length > 0, changedPaths }
}

export interface Provenance {
	commit: string
	uncommittedChanges: boolean
	wasmHashes: Record<WasmName, string>
	wasmBytes: Record<WasmName, number>
	wasmBuild?: WasmBuild
}

// Reads the checkout and the wasm files, nothing else; safe to call before
// any network action, so a deploy outside a checkout fails before it starts.
export function readProvenance(
	dir: string,
	wasms: Record<WasmName, string>,
): Provenance {
	const { commit, uncommittedChanges } = sourceCommit(dir)
	const wasmHashes = Object.fromEntries(
		Object.entries(wasms).map(([name, file]) => [name, wasmHash(file)]),
	) as Record<WasmName, string>
	const wasmBytes = Object.fromEntries(
		Object.entries(wasms).map(([name, file]) => [name, statSync(file).size]),
	) as Record<WasmName, number>
	return { commit, uncommittedChanges, wasmHashes, wasmBytes }
}

const RECORD = `target/wasm32v1-none/release/${CONTAINER_STAMP}`
const REBUILD = "npm run build:reproducible -- --compare <reference> --install"

export type BuildReport =
	| { refuse: true; message: string }
	| { refuse: false; message: string; wasmBuild: WasmBuild }

// Says only what the record proves; refuses a mix of builds on every network.
export function containerBuildReport(
	status: ContainerBuildStatus,
	requireComparison: boolean,
): BuildReport {
	switch (status.kind) {
		case "compared":
			return {
				refuse: false,
				message: `wasm from the container build of commit ${status.commit}, compared equal with ${status.reference} (sha256 ${status.referenceSha256})`,
				wasmBuild: {
					kind: "container",
					comparedWith: status.reference,
					comparedWithSha256: status.referenceSha256,
				},
			}
		case "none":
			return requireComparison
				? {
						refuse: true,
						message: `the wasm was built on this machine and not compared with any reference; build and compare it first with \`${REBUILD}\``,
					}
				: {
						refuse: false,
						message:
							"wasm built on this machine, not compared with any reference",
						wasmBuild: { kind: "native" },
					}
		case "uncompared":
			return {
				refuse: true,
				message: `${RECORD} records no comparison, so the wasm is not known to equal any reference; run \`${REBUILD}\` again, or delete that file to deploy this machine's build`,
			}
		case "differs":
			return {
				refuse: true,
				message: `these files differ from the container build listed in ${RECORD}: ${status.names.join(", ")}; run \`${REBUILD}\` again, or delete that file to deploy this machine's build`,
			}
		case "other-commit":
			return {
				refuse: true,
				message: `the container build in ${RECORD} is of commit ${status.built}, but the checkout is at ${status.checkedOut}; run \`${REBUILD}\` again`,
			}
	}
}
