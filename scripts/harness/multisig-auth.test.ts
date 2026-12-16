import {
	Address,
	Asset,
	BASE_FEE,
	Contract,
	Keypair,
	Operation,
	TransactionBuilder,
	authorizeEntry,
	nativeToScVal,
	rpc,
	xdr,
} from "@stellar/stellar-sdk"
import { beforeAll, describe, expect, it } from "vitest"

import { fund, submit } from "./lib/accounts.js"
import { type MainnetConfig } from "./lib/mainnet.js"
import { applyMultisig, readPolicy } from "./lib/multisig.js"
import { assertNotMainnet, network } from "./lib/network.js"

const net = network()
assertNotMainnet(net, "test:multisig")

const server = new rpc.Server(net.rpcUrl, { allowHttp: true })
const authority = Keypair.random()
const submitter = Keypair.random()
const signers = [Keypair.random(), Keypair.random(), Keypair.random()]
const XLM = Asset.native().contractId(net.passphrase)

const config = (owner: string): MainnetConfig => ({
	depositAsset: { code: "USDC", issuer: Keypair.random().publicKey() },
	owner,
	leftoverTo: Keypair.random().publicKey(),
	wallets: [],
	roles: {
		manager: Keypair.random().publicKey(),
		treasury: Keypair.random().publicKey(),
		guardian: Keypair.random().publicKey(),
		compliance: Keypair.random().publicKey(),
		"compliance-backup": Keypair.random().publicKey(),
		attester: Keypair.random().publicKey(),
		custodian: Keypair.random().publicKey(),
		"kyc-provider": Keypair.random().publicKey(),
	},
})

// Each signer signs its own copy of the entry; the signatures are merged in public key order.
async function signedBy(
	entry: xdr.SorobanAuthorizationEntry,
	who: Keypair[],
	validUntil: number,
): Promise<xdr.SorobanAuthorizationEntry> {
	const copies = await Promise.all(
		who.map((signer) =>
			authorizeEntry(entry, signer, validUntil, net.passphrase),
		),
	)
	const publicKeyOf = (item: xdr.ScVal): Buffer => {
		const field = item
			.map()
			?.find((pair) => pair.key().sym().toString() === "public_key")
		return Buffer.from(field?.val().bytes() ?? [])
	}
	const signatures = copies
		.flatMap((copy) => copy.credentials().address().signature().vec() ?? [])
		.sort((a, b) => Buffer.compare(publicKeyOf(a), publicKeyOf(b)))
	const [first] = copies
	if (first === undefined) throw new Error("no signer")
	first.credentials().address().signature(xdr.ScVal.scvVec(signatures))
	return first
}

// Moves 1 XLM out of the authority's account, authorized by `who`.
async function transfer(
	who: Keypair[],
): Promise<{ accepted: true } | { accepted: false; error: string }> {
	const call = new Contract(XLM).call(
		"transfer",
		new Address(authority.publicKey()).toScVal(),
		new Address(submitter.publicKey()).toScVal(),
		nativeToScVal(10_000_000n, { type: "i128" }),
	)
	const build = async (auth?: xdr.SorobanAuthorizationEntry[]) => {
		const account = await server.getAccount(submitter.publicKey())
		const builder = new TransactionBuilder(account, {
			fee: BASE_FEE,
			networkPassphrase: net.passphrase,
		})
		if (auth === undefined) builder.addOperation(call)
		else
			builder.addOperation(
				Operation.invokeHostFunction({
					func: call.body().invokeHostFunctionOp().hostFunction(),
					auth,
				}),
			)
		return builder.setTimeout(60).build()
	}
	const recording = await server.simulateTransaction(await build())
	if (rpc.Api.isSimulationError(recording)) throw new Error(recording.error)
	const validUntil = (await server.getLatestLedger()).sequence + 100
	const auth = await Promise.all(
		(recording.result?.auth ?? []).map((entry) =>
			signedBy(entry, who, validUntil),
		),
	)
	const tx = await build(auth)
	const enforced = await server.simulateTransaction(tx)
	if (rpc.Api.isSimulationError(enforced))
		return { accepted: false, error: enforced.error }
	const ready = rpc.assembleTransaction(tx, enforced).build()
	ready.sign(submitter)
	await submit(server, ready)
	return { accepted: true }
}

describe("a 2-of-3 authority", () => {
	beforeAll(async () => {
		await fund(net, server, [authority, submitter])
		await applyMultisig({
			net,
			server,
			config: config(authority.publicKey()),
			file: {
				governance: {
					account: authority.publicKey(),
					signers: signers.map((signer) => ({
						address: signer.publicKey(),
						weight: 1,
					})),
					thresholds: { low: 2, medium: 2, high: 2 },
				},
			},
			setupKeys: [],
			deployed: false,
			send: true,
			env: { MULTISIG_SECRET_GOVERNANCE: authority.secret() },
			confirm: () => undefined,
			saveAddress: () => undefined,
			log: () => undefined,
		})
	})

	it("has no master key and the thresholds it was given", async () => {
		const policy = await readPolicy(server, authority.publicKey())

		expect(policy).toMatchObject({
			masterWeight: 0,
			low: 2,
			medium: 2,
			high: 2,
		})
		expect(policy?.signers).toHaveLength(3)
	})

	it("fails a contract require_auth with one signature", async () => {
		const [first] = signers
		const result = await transfer(first === undefined ? [] : [first])

		expect(result).toMatchObject({
			accepted: false,
			error: expect.stringContaining("InvalidAction"),
		})
	})

	it("fails with the master key alone", async () => {
		const result = await transfer([authority])

		expect(result).toMatchObject({
			accepted: false,
			error: expect.stringContaining("InvalidAction"),
		})
	})

	it("passes a contract require_auth with two signatures", async () => {
		const result = await transfer(signers.slice(0, 2))

		expect(result).toEqual({ accepted: true })
	})
})
