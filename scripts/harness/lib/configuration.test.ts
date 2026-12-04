import { describe, expect, it } from "vitest"

import {
	CONFIGURATIONS,
	configurationFrom,
	recordedConfiguration,
} from "./configuration.js"
import { networkFrom } from "./network.js"

describe("configurationFrom", () => {
	it("is the default when HARNESS_CONFIGURATION is unset", () => {
		expect(configurationFrom("local", {})).toBe(CONFIGURATIONS.default)
		expect(configurationFrom("testnet", {})).toBe(CONFIGURATIONS.default)
	})

	it.each(["capped", "paused"] as const)(
		"picks %s on the local network",
		(name) => {
			expect(configurationFrom("local", { HARNESS_CONFIGURATION: name })).toBe(
				CONFIGURATIONS[name],
			)
		},
	)

	it.each(["testnet", "mainnet"] as const)(
		"refuses a configuration other than the default on %s",
		(network) => {
			expect(() =>
				configurationFrom(network, { HARNESS_CONFIGURATION: "paused" }),
			).toThrow("runs on the local network only")
		},
	)

	it("refuses a name it does not know", () => {
		expect(() =>
			configurationFrom("local", { HARNESS_CONFIGURATION: "capd" }),
		).toThrow("unknown HARNESS_CONFIGURATION capd")
	})
})

describe("a configuration's notice", () => {
	it("replaces the local network's notice", () => {
		const net = networkFrom([], { HARNESS_CONFIGURATION: "paused" })
		expect(net.vault.notice_secs).toBe(0)
	})

	it("leaves the network's own notice when it names none", () => {
		const net = networkFrom([], { HARNESS_CONFIGURATION: "capped" })
		expect(net.vault.notice_secs).toBe(2 * net.oracle.cooldown_secs)
	})

	it("leaves testnet's settings alone", () => {
		expect(() =>
			networkFrom(["--network", "testnet"], {
				HARNESS_CONFIGURATION: "paused",
			}),
		).toThrow("runs on the local network only")
	})
})

describe("recordedConfiguration", () => {
	it("reads a record from before configurations as the default", () => {
		expect(recordedConfiguration({}, "local", {}, "test:guards")).toBe(
			CONFIGURATIONS.default,
		)
	})

	it("is the record's configuration when HARNESS_CONFIGURATION names it", () => {
		expect(
			recordedConfiguration(
				{ configuration: "capped" },
				"local",
				{ HARNESS_CONFIGURATION: "capped" },
				"test:happy-path",
			),
		).toBe(CONFIGURATIONS.capped)
	})

	it("refuses a record made under another configuration than HARNESS_CONFIGURATION names", () => {
		expect(() =>
			recordedConfiguration(
				{ configuration: "paused" },
				"local",
				{},
				"test:happy-path",
			),
		).toThrow(
			"deployed.local.json was made under the paused configuration, but HARNESS_CONFIGURATION names default",
		)
	})

	it("refuses a scenario that needs another configuration than the record's", () => {
		expect(() =>
			recordedConfiguration(
				{ configuration: "capped" },
				"local",
				{ HARNESS_CONFIGURATION: "capped" },
				"test:guards",
				"default",
			),
		).toThrow(
			"test:guards runs only on a deployment made under the default configuration",
		)
	})
})
