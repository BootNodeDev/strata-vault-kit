import { Networks } from "@stellar/stellar-sdk"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
	assertNotMainnet,
	assertRpcServes,
	environmentOf,
	FEED_ON_MAINNET,
	networkFrom,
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

	it("has no faucet: the deployer must hold 330 XLM before a deploy starts", () => {
		expect(networkNamed("mainnet").funding).toMatchObject({
			kind: "deployer",
			required: 3_300_000_000n,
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
			"deploy:feed does not run on mainnet: a mainnet set is deployed whole, so it always has its feed. On mainnet only deploy, handover, multisig, claims and extend run.",
		)
	})

	it.each(["local", "testnet"] as const)(
		"lets a scenario run on %s",
		(name) => {
			expect(() => assertNotMainnet(networkNamed(name), "seed")).not.toThrow()
		},
	)
})

describe("networkFrom", () => {
	const args = (name: string) => ["node", "deploy.ts", "--network", name]

	it("refuses a --network that disagrees with HARNESS_NETWORK, naming both", () => {
		expect(() =>
			networkFrom(args("mainnet"), { HARNESS_NETWORK: "testnet" }),
		).toThrow(
			"HARNESS_NETWORK=testnet and --network mainnet disagree: nothing was done",
		)
		expect(() =>
			networkFrom(args("testnet"), { HARNESS_NETWORK: "mainnet" }),
		).toThrow("HARNESS_NETWORK=mainnet and --network testnet disagree")
	})

	it("takes either one alone, or both when they agree", () => {
		expect(networkFrom(args("mainnet"), {}).name).toBe("mainnet")
		expect(
			networkFrom(["node", "deploy.ts"], { HARNESS_NETWORK: "testnet" }).name,
		).toBe("testnet")
		expect(
			networkFrom(args("mainnet"), { HARNESS_NETWORK: "mainnet" }).name,
		).toBe("mainnet")
		expect(networkFrom(["node", "deploy.ts"], {}).name).toBe("local")
	})
})

describe("assertRpcServes", () => {
	const mainnet = {
		name: "mainnet",
		passphrase: Networks.PUBLIC,
		rpcUrl: "https://rpc.example",
	}
	const serving = (passphrase: string) => ({
		getNetwork: () => Promise.resolve({ passphrase }),
	})

	it("passes an RPC that serves the named network", async () => {
		await expect(
			assertRpcServes(serving(Networks.PUBLIC) as never, mainnet),
		).resolves.toBeUndefined()
	})

	it("refuses one that serves another, naming both and the variable to check", async () => {
		await expect(
			assertRpcServes(serving(Networks.TESTNET) as never, mainnet),
		).rejects.toThrow(
			`the RPC at https://rpc.example serves "${Networks.TESTNET}", not mainnet's "${Networks.PUBLIC}": nothing was read or sent. Check HARNESS_RPC_URL.`,
		)
	})
})
