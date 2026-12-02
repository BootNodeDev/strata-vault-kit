// Types for wasm-hashes.mjs, which the harness imports from TypeScript.
export const CONTAINER_STAMP: string

export function wasmHashes(dir: string): Record<string, string>

export function formatHashes(hashes: Record<string, string>): string

export function expectedHashes(file: string): Record<string, string>

export function compareHashes(
	built: Record<string, string>,
	expected: Record<string, string>,
): {
	equal: string[]
	different: string[]
	missing: string[]
	unchecked: string[]
}

export function installBuild(
	fromDir: string,
	releaseDir: string,
	comparison: {
		commit: string
		reference: string | undefined
		referenceName?: string
	},
): string[]

export type ContainerBuildStatus<Name extends string = string> =
	| { kind: "none" }
	| { kind: "uncompared" }
	| { kind: "differs"; names: Name[] }
	| { kind: "other-commit"; built: string; checkedOut: string }
	| {
			kind: "compared"
			commit: string
			reference: string
			referenceSha256: string
	  }

export function containerBuildStatus<Name extends string>(
	releaseDir: string,
	files: Record<Name, string>,
	commit: string,
): ContainerBuildStatus<Name>
