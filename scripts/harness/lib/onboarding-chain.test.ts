import {
	Address,
	Asset,
	Keypair,
	nativeToScVal,
	scValToNative,
	StrKey,
	xdr,
	type rpc,
	type Transaction,
} from "@stellar/stellar-sdk"
import { describe, expect, it } from "vitest"

import { type ContractName } from "./deployment.js"
import { networkNamed } from "./network.js"
import {
	allowsTopic,
	claimEndOf,
	rpcClaimsChain,
	topError,
	verdictOf,
} from "./onboarding-chain.js"

const net = networkNamed("local")
const contractId = (seed: number) =>
	StrKey.encodeContract(Buffer.alloc(32, seed))
const C = {
	share_token: contractId(1),
	claim_topics: contractId(2),
	identity_registry: contractId(3),
	identity_verifier: contractId(4),
	compliance: contractId(5),
	nav_oracle: contractId(6),
	async_vault: contractId(7),
	claim_issuer: contractId(8),
	sep40_feed: contractId(9),
} satisfies Record<ContractName, string>
// The verifier the share token names, which is not the one in the deployment record.
const TOKEN_VERIFIER = contractId(14)
const depositAsset = new Asset("USDC", Keypair.random().publicKey())

// Errors as the testnet RPC returned them for these calls.
const IDENTITY_NOT_FOUND = "HostError: Error(Contract, #321)"
const NOT_VERIFIED = "HostError: Error(Contract, #304)"
const VERIFIER_TRAPPED = "HostError: Error(WasmVm, InvalidAction)"

describe("verdictOf", () => {
	it.each([
		["an answer", { value: undefined }, "accepted"],
		["IdentityVerificationFailed", { error: NOT_VERIFIED }, "refused"],
		["IdentityNotFound", { error: IDENTITY_NOT_FOUND }, "refused"],
		["a trapped verifier", { error: VERIFIER_TRAPPED }, "fault"],
		[
			"another contract error",
			{ error: "HostError: Error(Contract, #3040)" },
			"fault",
		],
		[
			"a refusal code found only in the event log",
			{
				error:
					"HostError: Error(Budget, ExceededLimit)\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(Contract, #304)]",
			},
			"fault",
		],
		["an error with no code", { error: "the RPC timed out" }, "fault"],
	] as const)("reads %s", (_, answer, verdict) => {
		expect(verdictOf(answer)).toBe(verdict)
	})

	it("reads the error a call ended with, not one from its event log", () => {
		expect(
			topError(
				"HostError: Error(Contract, #321)\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(Contract, #304)]",
			),
		).toBe("Error(Contract, #321)")
	})
})

// An issuer's `Pairs` value, encoded with the SDK's own constructors.
const pairs = (...entries: Array<[number, string]>) =>
	xdr.ScVal.scvVec(
		entries.map(([topic, registry]) =>
			xdr.ScVal.scvVec([
				nativeToScVal(topic, { type: "u32" }),
				new Address(registry).toScVal(),
			]),
		),
	)

describe("allowsTopic", () => {
	it("allows a key paired with the topic on this registry", () => {
		expect(allowsTopic(pairs([1, C.claim_topics]), 1, C.claim_topics)).toBe(
			true,
		)
		expect(
			allowsTopic(
				pairs([2, C.claim_topics], [1, C.claim_topics]),
				1,
				C.claim_topics,
			),
		).toBe(true)
	})

	it("refuses another topic, another registry and an empty list", () => {
		expect(allowsTopic(pairs([2, C.claim_topics]), 1, C.claim_topics)).toBe(
			false,
		)
		expect(allowsTopic(pairs([1, contractId(40)]), 1, C.claim_topics)).toBe(
			false,
		)
		expect(allowsTopic(pairs(), 1, C.claim_topics)).toBe(false)
	})
})

describe("claimEndOf", () => {
	it("reads the expiry from bytes 8 to 16 of the claim data", () => {
		const data = Buffer.concat([
			Buffer.from("0000000000000064", "hex"),
			Buffer.from("000000006cf0d2a8", "hex"),
			Buffer.from("payload"),
		])
		expect(claimEndOf(data)).toBe(0x6cf0d2a8n)
	})
})

type Answer = xdr.ScVal | { error: string }

const accountKey = (account: string) =>
	xdr.LedgerKey.account(
		new xdr.LedgerKeyAccount({
			accountId: Keypair.fromPublicKey(account).xdrAccountId(),
		}),
	)

const trustlineEntry = (account: string, balance: bigint) =>
	xdr.LedgerEntryData.trustline(
		new xdr.TrustLineEntry({
			accountId: Keypair.fromPublicKey(account).xdrAccountId(),
			asset: depositAsset.toTrustLineXDRObject(),
			balance: xdr.Int64.fromString(balance.toString()),
			limit: xdr.Int64.fromString("9223372036854775807"),
			flags: 1,
			ext: new xdr.TrustLineEntryExt(0),
		}),
	)

const trustlineKey = (account: string) =>
	xdr.LedgerKey.trustline(
		new xdr.LedgerKeyTrustLine({
			accountId: Keypair.fromPublicKey(account).xdrAccountId(),
			asset: depositAsset.toTrustLineXDRObject(),
		}),
	)

// The issuer's storage key for a signing key's pairs, stated apart from the code under test.
const pairsEntryKey = (publicKey: Buffer) =>
	xdr.LedgerKey.contractData(
		new xdr.LedgerKeyContractData({
			contract: new Address(C.claim_issuer).toScAddress(),
			key: xdr.ScVal.scvVec([
				xdr.ScVal.scvSymbol("Pairs"),
				xdr.ScVal.scvMap([
					new xdr.ScMapEntry({
						key: xdr.ScVal.scvSymbol("public_key"),
						val: xdr.ScVal.scvBytes(publicKey),
					}),
					new xdr.ScMapEntry({
						key: xdr.ScVal.scvSymbol("scheme"),
						val: nativeToScVal(101, { type: "u32" }),
					}),
				]),
			]),
			durability: xdr.ContractDataDurability.persistent(),
		}),
	)

const contractDataEntry = (key: xdr.LedgerKey, val: xdr.ScVal) =>
	xdr.LedgerEntryData.contractData(
		new xdr.ContractDataEntry({
			ext: new xdr.ExtensionPoint(0),
			contract: key.contractData().contract(),
			key: key.contractData().key(),
			durability: key.contractData().durability(),
			val,
		}),
	)

// Answers views by contract, function and arguments, and ledger entries by key.
function fakeRpc(
	views: Map<string, Answer>,
	entries: Array<[xdr.LedgerKey, xdr.LedgerEntryData]>,
) {
	const server = {
		simulateTransaction(tx: Transaction) {
			const [operation] = tx.operations
			if (operation?.type !== "invokeHostFunction")
				throw new Error("not a call")
			const call = operation.func.invokeContract()
			const key = [
				Address.fromScAddress(call.contractAddress()).toString(),
				call.functionName().toString(),
				...call
					.args()
					.map((arg) =>
						arg.switch() === xdr.ScValType.scvBytes()
							? arg.bytes().toString("hex")
							: String(scValToNative(arg)),
					),
			].join(" ")
			const answer = views.get(key)
			if (answer === undefined)
				return Promise.resolve({ error: `the fake has no view ${key}` })
			if (!(answer instanceof xdr.ScVal))
				return Promise.resolve({ error: answer.error })
			return Promise.resolve({
				result: { auth: [], retval: answer },
				latestLedger: 1,
			})
		},
		getLedgerEntries(...keys: xdr.LedgerKey[]) {
			const wanted = keys.map((key) => key.toXDR("base64"))
			return Promise.resolve({
				entries: entries
					.filter(([key]) => wanted.includes(key.toXDR("base64")))
					.map(([key, val]) => ({ key, val })),
				latestLedger: 1,
			})
		},
	}
	return server as unknown as rpc.Server
}

const claimValue = (issuer: string, validUntil: bigint) =>
	nativeToScVal(
		{
			data: Buffer.concat([
				Buffer.alloc(8),
				Buffer.from(validUntil.toString(16).padStart(16, "0"), "hex"),
				Buffer.from("harness test claim"),
			]),
			issuer: new Address(issuer).toScVal(),
			scheme: 101,
			signature: Buffer.alloc(96, 1),
			topic: 1,
			uri: "",
		},
		{
			type: {
				data: ["symbol", "bytes"],
				issuer: ["symbol", null],
				scheme: ["symbol", "u32"],
				signature: ["symbol", "bytes"],
				topic: ["symbol", "u32"],
				uri: ["symbol", "string"],
			},
		},
	)

describe("rpcClaimsChain", () => {
	const account = Keypair.random().publicKey()
	const identity = contractId(30)
	const claimId = Buffer.alloc(32, 0xc1)
	const otherClaimId = Buffer.alloc(32, 0xc2)
	const VALID_UNTIL = 1_827_605_480n

	const views = (change: Array<[string, Answer]> = []) =>
		new Map<string, Answer>([
			[
				`${C.identity_registry} stored_identity ${account}`,
				new Address(identity).toScVal(),
			],
			[`${C.share_token} is_frozen ${account}`, xdr.ScVal.scvBool(false)],
			[
				`${C.share_token} identity_verifier`,
				new Address(TOKEN_VERIFIER).toScVal(),
			],
			[`${TOKEN_VERIFIER} verify_identity ${account}`, xdr.ScVal.scvVoid()],
			[
				`${identity} get_claim_ids_by_topic 1`,
				xdr.ScVal.scvVec([
					xdr.ScVal.scvBytes(otherClaimId),
					xdr.ScVal.scvBytes(claimId),
				]),
			],
			[
				`${identity} get_claim ${otherClaimId.toString("hex")}`,
				claimValue(contractId(50), 1n),
			],
			[
				`${identity} get_claim ${claimId.toString("hex")}`,
				claimValue(C.claim_issuer, VALID_UNTIL),
			],
			...change,
		])
	const accountEntry: [xdr.LedgerKey, xdr.LedgerEntryData] = [
		accountKey(account),
		xdr.LedgerEntryData.account(
			new xdr.AccountEntry({
				accountId: Keypair.fromPublicKey(account).xdrAccountId(),
				balance: xdr.Int64.fromString("100000000"),
				seqNum: xdr.Int64.fromString("1"),
				numSubEntries: 1,
				inflationDest: null,
				flags: 0,
				homeDomain: "",
				thresholds: Buffer.from([1, 0, 0, 0]),
				signers: [],
				ext: new xdr.AccountEntryExt(0),
			}),
		),
	]
	const walletOf = (
		change: Array<[string, Answer]> = [],
		entries: Array<[xdr.LedgerKey, xdr.LedgerEntryData]> = [
			accountEntry,
			[trustlineKey(account), trustlineEntry(account, 5n)],
		],
	) =>
		rpcClaimsChain(
			net,
			fakeRpc(views(change), entries),
			C,
			depositAsset,
		).wallet(account)

	it("reads an onboarded wallet: identity, the token's verifier, freeze, the kit issuer's claim end and the trustline", async () => {
		expect(await walletOf()).toEqual({
			account,
			exists: true,
			identity,
			verdict: "accepted",
			frozen: false,
			claimValidUntil: VALID_UNTIL,
			trustline: true,
		})
	})

	it("asks the verifier the share token names, not the one in the deployment record", async () => {
		const status = await walletOf([
			[
				`${C.identity_verifier} verify_identity ${account}`,
				xdr.ScVal.scvVoid(),
			],
			[`${TOKEN_VERIFIER} verify_identity ${account}`, { error: NOT_VERIFIED }],
		])
		expect(status.verdict).toBe("refused")
	})

	it("reads a wallet never linked as no identity, refused, with no claim", async () => {
		const status = await walletOf(
			[
				[
					`${C.identity_registry} stored_identity ${account}`,
					{ error: IDENTITY_NOT_FOUND },
				],
				[
					`${TOKEN_VERIFIER} verify_identity ${account}`,
					{ error: IDENTITY_NOT_FOUND },
				],
			],
			[],
		)
		expect(status).toEqual({
			account,
			exists: false,
			identity: undefined,
			verdict: "refused",
			frozen: false,
			claimValidUntil: undefined,
			trustline: false,
		})
	})

	it("reads a frozen holder and a verifier fault as they are", async () => {
		const status = await walletOf([
			[`${C.share_token} is_frozen ${account}`, xdr.ScVal.scvBool(true)],
			[
				`${TOKEN_VERIFIER} verify_identity ${account}`,
				{ error: VERIFIER_TRAPPED },
			],
		])
		expect(status).toMatchObject({ frozen: true, verdict: "fault" })
	})

	it("fails a wallet whose registry read fails for another reason", async () => {
		await expect(
			walletOf([
				[
					`${C.identity_registry} stored_identity ${account}`,
					{ error: VERIFIER_TRAPPED },
				],
			]),
		).rejects.toThrow(`stored_identity for ${account} failed`)
	})

	it("reads a key as allowed only from its own pairs entry", async () => {
		const key = Keypair.random().rawPublicKey()
		const other = Keypair.random().rawPublicKey()
		const chain = rpcClaimsChain(
			net,
			fakeRpc(new Map(), [
				[
					pairsEntryKey(key),
					contractDataEntry(pairsEntryKey(key), pairs([1, C.claim_topics])),
				],
				[
					pairsEntryKey(other),
					contractDataEntry(pairsEntryKey(other), pairs([1, contractId(40)])),
				],
			]),
			C,
			depositAsset,
		)

		expect(await chain.keyAllowed(key)).toBe(true)
		expect(await chain.keyAllowed(other)).toBe(false)
		expect(await chain.keyAllowed(Keypair.random().rawPublicKey())).toBe(false)
	})
})
