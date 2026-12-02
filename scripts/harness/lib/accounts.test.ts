import {
	Account,
	Keypair,
	Networks,
	rpc,
	xdr,
	type Operation,
	type Transaction,
} from "@stellar/stellar-sdk"
import { afterEach, describe, expect, it, vi } from "vitest"

import { fund, submit, withBalanceNote } from "./accounts.js"
import { type Funding, type Network } from "./network.js"

const networkWith = (funding: Funding): Network => ({
	name: "local",
	rpcUrl: "http://localhost:8000/rpc",
	passphrase: Networks.STANDALONE,
	funding,
	oracle: {
		freshness_duration: 300,
		cooldown_secs: 5,
		max_up_bps: 1000,
		max_down_bps: 10_000,
		min_answer: "1",
		max_answer: "2",
	},
	vault: { notice_secs: 10, min_epoch_duration_secs: 86_400 },
	shareToken: { name: "Strata Vault USDC", symbol: "bvUSDC" },
})

// Knows which accounts exist, and creates the ones a transaction creates.
function fakeServer(existing: Set<string>) {
	const created: string[][] = []
	const server = {
		getAccount(publicKey: string): Promise<Account> {
			if (!existing.has(publicKey))
				return Promise.reject(new Error(`Account not found: ${publicKey}`))
			return Promise.resolve(new Account(publicKey, "1"))
		},
		sendTransaction(tx: Transaction) {
			const destinations = tx.operations.map(
				(op) => (op as Operation.CreateAccount).destination,
			)
			created.push(destinations)
			for (const destination of destinations) existing.add(destination)
			return Promise.resolve({ status: "PENDING", hash: "hash" })
		},
		pollTransaction() {
			return Promise.resolve({
				status: rpc.Api.GetTransactionStatus.SUCCESS,
			})
		},
	}
	return { server: server as unknown as rpc.Server, created }
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe("fund from the root account", () => {
	const root = Keypair.random()
	const net = networkWith({ kind: "root", secret: root.secret() })

	it("creates only the accounts that do not exist yet", async () => {
		const [known, fresh1, fresh2] = [0, 1, 2].map(() => Keypair.random())
		const { server, created } = fakeServer(
			new Set([root.publicKey(), known!.publicKey()]),
		)

		const funded = await fund(net, server, [known!, fresh1!, fresh2!])

		expect(funded).toBe(2)
		expect(created).toEqual([[fresh1!.publicKey(), fresh2!.publicKey()]])
	})

	it("sends nothing when every account exists", async () => {
		const keys = [Keypair.random(), Keypair.random()]
		const { server, created } = fakeServer(
			new Set([root.publicKey(), ...keys.map((key) => key.publicKey())]),
		)

		expect(await fund(net, server, keys)).toBe(0)
		expect(created).toEqual([])
	})
})

describe("fund from friendbot", () => {
	const url = "https://friendbot.example"
	const net = networkWith({ kind: "friendbot", url })

	it("asks only for the accounts that do not exist yet", async () => {
		const [known, fresh] = [Keypair.random(), Keypair.random()]
		const existing = new Set([known.publicKey()])
		const { server } = fakeServer(existing)
		const asked: string[] = []
		vi.stubGlobal("fetch", (request: string) => {
			const address = new URL(request).searchParams.get("addr") ?? ""
			asked.push(address)
			existing.add(address)
			return Promise.resolve(new Response("{}"))
		})

		const funded = await fund(net, server, [known, fresh])

		expect(funded).toBe(1)
		expect(asked).toEqual([fresh.publicKey()])
	})
})

describe("fund from the deployer", () => {
	const deployer = Keypair.random()
	const net: Network = {
		...networkWith({
			kind: "deployer",
			required: 3_500_000_000n,
			startingBalance: "5",
		}),
		name: "mainnet",
		passphrase: Networks.PUBLIC,
	}

	it("mainnet has no faucet: the other accounts are created from the deployer", async () => {
		const governance = Keypair.random()
		const { server, created } = fakeServer(new Set([deployer.publicKey()]))
		const sent: Transaction[] = []
		const send = server.sendTransaction.bind(server)
		server.sendTransaction = (tx) => {
			sent.push(tx as Transaction)
			return send(tx)
		}
		vi.stubGlobal("fetch", () => {
			throw new Error("mainnet has no faucet")
		})

		const funded = await fund(net, server, [deployer, governance], deployer)

		expect(funded).toBe(1)
		expect(created).toEqual([[governance.publicKey()]])
		expect(sent.map((tx) => tx.source)).toEqual([deployer.publicKey()])
		expect(
			sent.flatMap((tx) =>
				tx.operations.map(
					(op) => (op as Operation.CreateAccount).startingBalance,
				),
			),
		).toEqual(["5.0000000"])
	})

	it("refuses a deployer that has no account yet", async () => {
		const { server, created } = fakeServer(new Set())

		await expect(
			fund(net, server, [deployer, Keypair.random()], deployer),
		).rejects.toThrow(`the deployer ${deployer.publicKey()} has no account`)
		expect(created).toEqual([])
	})
})

// A sending error as the network reports a source that cannot pay.
const insufficient = () =>
	new xdr.TransactionResult({
		feeCharged: xdr.Int64.fromString("0"),
		result: xdr.TransactionResultResult.txInsufficientBalance(),
		ext: new xdr.TransactionResultExt(0),
	})

describe("a transaction its source cannot pay for", () => {
	const account = Keypair.random().publicKey()
	const ledgerWith = (stroops: bigint) =>
		({
			getLedgerEntries: () =>
				Promise.resolve({
					entries: [
						{
							val: {
								account: () => ({
									balance: () => xdr.Int64.fromString(stroops.toString()),
								}),
							},
						},
					],
				}),
		}) as unknown as Parameters<typeof withBalanceNote>[0]

	it("names the network's result code when a send is refused", async () => {
		const server = {
			sendTransaction: () =>
				Promise.resolve({ status: "ERROR", errorResult: insufficient() }),
			pollTransaction: () => Promise.reject(new Error("not reached")),
		} as unknown as Parameters<typeof submit>[0]

		await expect(submit(server, {} as Transaction)).rejects.toThrow(
			"transaction refused: ERROR txInsufficientBalance",
		)
	})

	it("reports the account's balance and how to top it up", async () => {
		await expect(
			withBalanceNote(
				ledgerWith(1_234_567n),
				[["governance", account]],
				"run the hand-over again",
				() =>
					Promise.reject(
						new Error("transaction refused: ERROR txInsufficientBalance"),
					),
			),
		).rejects.toThrow(
			`the governance account ${account} holds 0.1234567 XLM: the account that sent this transaction could not pay its fee. Pay it a few XLM from any wallet, then run the hand-over again`,
		)
	})

	it("passes any other failure through unchanged", async () => {
		const other = new Error("simulation failed: Error(Contract, #1)")

		await expect(
			withBalanceNote(
				ledgerWith(0n),
				[["governance", account]],
				"run the hand-over again",
				() => Promise.reject(other),
			),
		).rejects.toBe(other)
	})
})
