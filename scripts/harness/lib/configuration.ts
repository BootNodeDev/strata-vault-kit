import { type Network, type NetworkName } from "./network.js"

export type ConfigurationName = "default" | "capped" | "paused"

/** What a named configuration changes in a local deploy. */
export interface Configuration {
	name: ConfigurationName
	// Undefined keeps the network's notice.
	noticeSecs?: number
	// False leaves it unset, so only the manager may seal an epoch.
	minEpochDuration: boolean
	// Whole units of the deposit asset; undefined sets no cap.
	depositCap?: number
	// "paused" is the share token's pause: transfers between holders stop, exits go on.
	transfers: "open" | "paused"
	// A contract with no module interface, on the hooks a transfer and a burn call.
	failingModule: boolean
}

// The hooks a holder's transfer, a share return and a burn call; not a mint.
export const FAILING_MODULE_HOOKS = ["Transferred", "Destroyed"] as const

// A share move the failing module stops fails in the host: the module has no hook function.
export const FAILING_MODULE = /^failed: .*Error\(WasmVm, MissingValue\)/s

export const CONFIGURATIONS: Record<ConfigurationName, Configuration> = {
	default: {
		name: "default",
		minEpochDuration: true,
		transfers: "open",
		failingModule: false,
	},
	capped: {
		name: "capped",
		minEpochDuration: true,
		depositCap: 500,
		transfers: "open",
		failingModule: true,
	},
	paused: {
		name: "paused",
		noticeSecs: 0,
		minEpochDuration: false,
		transfers: "paused",
		failingModule: true,
	},
}

/** The configuration `HARNESS_CONFIGURATION` names; any but the default runs on the local network only. */
export function configurationFrom(
	network: NetworkName,
	env: Record<string, string | undefined>,
): Configuration {
	const wanted = env["HARNESS_CONFIGURATION"] ?? "default"
	if (!Object.hasOwn(CONFIGURATIONS, wanted)) {
		throw new Error(
			`unknown HARNESS_CONFIGURATION ${wanted}; expected ${Object.keys(CONFIGURATIONS).join(", ")}`,
		)
	}
	if (wanted !== "default" && network !== "local") {
		throw new Error(
			`HARNESS_CONFIGURATION=${wanted} runs on the local network only: ${network} always deploys the default settings`,
		)
	}
	return CONFIGURATIONS[wanted as ConfigurationName]
}

export const configurationOf = (net: Network): Configuration =>
	configurationFrom(net.name, process.env)

/**
 * The configuration a deployment record names; a record from before
 * configurations has none and was the default. Refuses one that differs from
 * `HARNESS_CONFIGURATION`, whose notice the scenario's settings carry, or from
 * the one the scenario needs.
 */
export function recordedConfiguration(
	record: { configuration?: ConfigurationName },
	network: NetworkName,
	env: Record<string, string | undefined>,
	command: string,
	needs?: ConfigurationName,
): Configuration {
	const made = record.configuration ?? "default"
	const named = configurationFrom(network, env).name
	if (made !== named) {
		throw new Error(
			`deployed.${network}.json was made under the ${made} configuration, but HARNESS_CONFIGURATION names ${named}: set HARNESS_CONFIGURATION=${made} for ${command}, or deploy again`,
		)
	}
	if (needs !== undefined && made !== needs) {
		throw new Error(
			`${command} runs only on a deployment made under the ${needs} configuration, and deployed.${network}.json was made under ${made}: deploy again under ${needs}`,
		)
	}
	return CONFIGURATIONS[made]
}

/** The network's settings with the configuration's notice in place. */
export function withConfiguration(
	net: Network,
	config: Configuration,
): Network {
	if (config.noticeSecs === undefined) return net
	return { ...net, vault: { ...net.vault, notice_secs: config.noticeSecs } }
}
