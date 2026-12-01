import { type Health } from "@stellar-scaffold/app-lib"

export type MonitoringCheck = "V2" | "V3" | "C6" | "P13"

export type HealthRow = {
	flag: keyof Health
	label: string
	ok: boolean
	check: MonitoringCheck
}

const MONITORING_PLAN_URL =
	"https://github.com/BootNodeDev/strata-vault-kit/blob/main/docs/MONITORING_PLAN.md"

const CHECK_ANCHORS: Record<MonitoringCheck, string> = {
	V2: "v2-feed-not-valid",
	V3: "v3-reports-expire-before-the-notice-ends",
	C6: "c6-the-open-epoch-runs-long",
	P13: "p13-wiring-drift",
}

export const monitoringCheckUrl = (check: MonitoringCheck): string =>
	`${MONITORING_PLAN_URL}#${CHECK_ANCHORS[check]}`

type FlagCopy = { label: string; failingLabel?: string; check: MonitoringCheck }

const FLAGS: Record<keyof Health, FlagCopy> = {
	setup_open: {
		label: "Setup finished",
		failingLabel: "Setup still open",
		check: "P13",
	},
	token_bound: { label: "Share token bound to the vault", check: "P13" },
	oracle_bound: { label: "Oracle bound to the vault", check: "P13" },
	sole_token_manager: {
		label: "Vault is the token's only manager",
		check: "P13",
	},
	allowlisted: { label: "Token's verifier passes the vault", check: "P13" },
	identity_ready: { label: "Identity checks ready", check: "P13" },
	vault_unfrozen: { label: "Vault not frozen on the token", check: "P13" },
	compliance_bound: { label: "Compliance bound to the token", check: "P13" },
	compliance_governed: {
		label: "Governance administers compliance",
		check: "P13",
	},
	decimals_match: { label: "Asset and share decimals match", check: "P13" },
	addresses_distinct: {
		label: "Asset, token, oracle and vault are distinct",
		check: "P13",
	},
	custodian_set: { label: "Custodian set", check: "P13" },
	feed_answers: { label: "Oracle answers", check: "P13" },
	feed_valid: { label: "Price report valid", check: "V2" },
	freshness_covers_notice: { label: "Reports outlast the notice", check: "V3" },
	min_epoch_duration_set: {
		label: "Minimum epoch duration set (only the manager can seal while unset)",
		check: "C6",
	},
}

export const healthRows = (health: Health): HealthRow[] =>
	(Object.keys(FLAGS) as (keyof Health)[]).map((flag) => {
		const { label, failingLabel, check } = FLAGS[flag]
		const ok = flag === "setup_open" ? !health[flag] : health[flag]
		return { flag, label: ok ? label : (failingLabel ?? label), ok, check }
	})
