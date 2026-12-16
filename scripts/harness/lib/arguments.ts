/** What a command accepts: flags stand alone, options take the next argument as their value. */
export interface KnownArguments {
	usage: string
	flags: readonly string[]
	options: readonly string[]
}

export const DEPLOY_ARGUMENTS: KnownArguments = {
	usage:
		"npm run deploy -w scripts/harness -- [--network <local|testnet|mainnet>] [--dry-run]",
	flags: ["--dry-run"],
	options: ["--network"],
}

export const HANDOVER_ARGUMENTS: KnownArguments = {
	usage:
		"npm run handover -w scripts/harness -- --network mainnet [--dry-run] [--delete-keys] [--accept-report <price>@<accepted at>] [--accept-cleared <price>@<cleared at>]",
	flags: ["--dry-run", "--delete-keys"],
	options: ["--network", "--accept-report", "--accept-cleared"],
}

export const CLAIMS_ARGUMENTS: KnownArguments = {
	usage: "npm run claims -w scripts/harness -- --network mainnet [--dry-run]",
	flags: ["--dry-run"],
	options: ["--network"],
}

export const EXTEND_ARGUMENTS: KnownArguments = {
	usage:
		"npm run extend -w scripts/harness -- --config <record> | --env <environment> [--days <days>]",
	flags: [],
	options: ["--config", "--env", "--days"],
}

export const MULTISIG_VERIFY_ARGUMENTS: KnownArguments = {
	usage:
		"npm run multisig -w scripts/harness -- verify [--network <local|testnet|mainnet>] [--config <roles file, required off mainnet>]",
	flags: [],
	options: ["--network", "--config"],
}

export const MULTISIG_APPLY_ARGUMENTS: KnownArguments = {
	usage:
		"npm run multisig -w scripts/harness -- apply [--network <local|testnet|mainnet>] [--config <roles file, required off mainnet>] [--file <multisig.json>] [--send]",
	flags: ["--send"],
	options: ["--network", "--config", "--file"],
}

// A mistyped --dry-run must never pass for a real run, so anything unknown stops the command first.
export function refuseUnknownArguments(
	args: readonly string[],
	known: KnownArguments,
): void {
	for (let at = 0; at < args.length; at += 1) {
		const arg = args[at] ?? ""
		if (known.flags.includes(arg)) continue
		if (known.options.includes(arg)) {
			const value = args[at + 1]
			if (value === undefined || value.startsWith("--"))
				throw new Error(`${arg} needs a value; use ${known.usage}`)
			at += 1
			continue
		}
		throw new Error(
			`unknown argument "${arg}": nothing was done. Use ${known.usage}`,
		)
	}
}
