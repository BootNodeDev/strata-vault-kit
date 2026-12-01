import { Networks } from "@stellar/stellar-sdk"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
	assertNotMainnet,
	environmentOf,
	FEED_ON_MAINNET,
	network,
	networkNamed,
} from "./network.js"

afterEach(() => {
	vi.unstubAllEnvs()
})

describe("network", () => {
	it.each(["local", "testnet", "mainnet"] as const)(
		"%s sets the vault notice to twice the oracle cooldown",
		(name) => {
			vi.stubEnv("HARNESS_NETWORK", name)
			const net = network()
			expect(net.vault.notice_secs).toBe(2 * net.oracle.cooldown_secs)
			expect(net.vault.notice_secs).toBeGreaterThan(0)
		},
	)

	it.each(["local", "testnet", "mainnet"] as const)(
		"%s sets the vault's minimum epoch duration to one day",
		(name) => {
			vi.stubEnv("HARNESS_NETWORK", name)
			const net = network()
			// MIN_EPOCH_DURATION_FLOOR in contracts/async-vault/src/lib.rs: the
			// contract refuses anything shorter.
			expect(net.vault.min_epoch_duration_secs).toBe(24 * 60 * 60)
		},
	)

	it("names each network's environment in environments.toml", () => {
		expect(environmentOf("local")).toBe("development")
		expect(environmentOf("testnet")).toBe("staging")
		expect(environmentOf("mainnet")).toBe("production")
	})
})

describe("mainnet", () => {
	it("is the public network", () => {
		expect(networkNamed("mainnet").passphrase).toBe(Networks.PUBLIC)
	})

	it("has no faucet: the deployer must hold 350 XLM before a deploy starts", () => {
		expect(networkNamed("mainnet").funding).toMatchObject({
			kind: "deployer",
			required: 3_500_000_000n,
		})
	})
})

describe("assertNotMainnet", () => {
	it.each(["seed", "test:queue", "test:guards", "test:happy-path"])(
		"a scenario refuses mainnet before reading a key: %s",
		(command) => {
			expect(() => assertNotMainnet(networkNamed("mainnet"), command)).toThrow(
				`${command} does not run on mainnet`,
			)
		},
	)

	it("deploy:feed refuses mainnet, whose sets always have their feed", () => {
		expect(() =>
			assertNotMainnet(networkNamed("mainnet"), "deploy:feed", FEED_ON_MAINNET),
		).toThrow(
			"deploy:feed does not run on mainnet: a mainnet set is deployed whole, so it always has its feed. On mainnet only deploy, handover, claims and extend run.",
		)
	})

	it.each(["local", "testnet"] as const)(
		"lets a scenario run on %s",
		(name) => {
			expect(() => assertNotMainnet(networkNamed(name), "seed")).not.toThrow()
		},
	)
})
