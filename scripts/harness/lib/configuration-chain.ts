import { units } from "./amounts.js"
import {
	complianceContract,
	shareToken,
	vault,
	type Connected,
} from "./clients.js"
import { FAILING_MODULE_HOOKS } from "./configuration.js"

const HOOKS = ["Transferred", "Created", "Destroyed"] as const

/** The settings a configuration changes, as the chain shows them. */
export interface ConfiguredSettings {
	notice: bigint
	minEpochDuration: bigint | undefined
	depositCap: bigint | undefined
	tokenPaused: boolean
	modules: Record<(typeof HOOKS)[number], string[]>
}

export async function settingsOnChain(
	c: Connected,
): Promise<ConfiguredSettings> {
	const reader = vault(c, c.keys.outsider)
	const rules = complianceContract(c, c.keys.outsider)
	const modules = {} as ConfiguredSettings["modules"]
	for (const tag of HOOKS) {
		const hook = { tag, values: undefined }
		modules[tag] = (await rules.get_modules_for_hook({ hook })).result
	}
	return {
		notice: (await reader.notice()).result,
		minEpochDuration: (await reader.min_epoch_duration()).result ?? undefined,
		depositCap: (await reader.deposit_cap()).result ?? undefined,
		tokenPaused: (await shareToken(c, c.keys.outsider).paused()).result,
		modules,
	}
}

/** What the deployment record's configuration should have set. */
export function settingsOf(c: Connected, decimals: number): ConfiguredSettings {
	const config = c.configuration
	const failing = config.failingModule
		? [c.deployment.contracts.claim_topics]
		: []
	return {
		notice: BigInt(c.net.vault.notice_secs),
		minEpochDuration: config.minEpochDuration
			? BigInt(c.net.vault.min_epoch_duration_secs)
			: undefined,
		depositCap:
			config.depositCap === undefined
				? undefined
				: units(config.depositCap, decimals),
		tokenPaused: config.transfers === "paused",
		modules: Object.fromEntries(
			HOOKS.map((tag) => [
				tag,
				(FAILING_MODULE_HOOKS as readonly string[]).includes(tag)
					? failing
					: [],
			]),
		) as ConfiguredSettings["modules"],
	}
}
