import { Address, rpc, xdr, type Asset } from "@stellar/stellar-sdk"
import { type AssembledTransaction } from "@stellar/stellar-sdk/contract"

import { Client as ClaimIssuerClient } from "../../../app-lib/clients/claim_issuer/dist/index.js"
import { Client as RegistryClient } from "../../../app-lib/clients/identity_registry/dist/index.js"
import { Client as IdentityClient } from "../../../app-lib/clients/investor_identity/dist/index.js"
import { trustlineBalance } from "./balances.js"
import { ED25519_SCHEME, issuerNonce, KYC_TOPIC } from "./claims.js"
import { type ContractName } from "./deployment.js"
import {
	accountExists,
	simulateCall,
	transactionStatus,
} from "./handover-chain.js"
import { type Network } from "./network.js"
import {
	type ClaimsChain,
	type Verdict,
	type WalletStatus,
} from "./onboarding.js"

// OpenZeppelin's IdentityVerificationFailed and IdentityNotFound: the two answers the vault reads as a refusal.
const NOT_VERIFIED = "Error(Contract, #304)"
const IDENTITY_NOT_FOUND = "Error(Contract, #321)"

/** The error a failed call ended with, ahead of the event log that follows it. */
export const topError = (error: string): string | undefined =>
	/Error\(\w+, [^)]+\)/.exec(error)?.[0]

/** What the vault makes of a verifier's answer: only a refusal delists, anything else is a fault. */
export function verdictOf(
	answer: { value: unknown } | { error: string },
): Verdict {
	if (!("error" in answer)) return "accepted"
	const top = topError(answer.error)
	return top === NOT_VERIFIED || top === IDENTITY_NOT_FOUND
		? "refused"
		: "fault"
}

export function allowsTopic(
	pairs: xdr.ScVal,
	topic: number,
	registry: string,
): boolean {
	return (pairs.vec() ?? []).some((pair) => {
		const [pairTopic, pairRegistry] = pair.vec() ?? []
		return (
			pairTopic?.u32() === topic &&
			pairRegistry !== undefined &&
			Address.fromScVal(pairRegistry).toString() === registry
		)
	})
}

// The claim data starts with its creation and expiry times, each a big-endian u64.
export const claimEndOf = (data: Buffer): bigint => data.readBigUInt64BE(8)

// OpenZeppelin's claim issuer keeps, per signing key, the (topic, registry) pairs it is allowed for.
const pairsKey = (issuer: string, publicKey: Buffer): xdr.LedgerKey =>
	xdr.LedgerKey.contractData(
		new xdr.LedgerKeyContractData({
			contract: new Address(issuer).toScAddress(),
			key: xdr.ScVal.scvVec([
				xdr.ScVal.scvSymbol("Pairs"),
				xdr.ScVal.scvMap([
					new xdr.ScMapEntry({
						key: xdr.ScVal.scvSymbol("public_key"),
						val: xdr.ScVal.scvBytes(publicKey),
					}),
					new xdr.ScMapEntry({
						key: xdr.ScVal.scvSymbol("scheme"),
						val: xdr.ScVal.scvU32(ED25519_SCHEME),
					}),
				]),
			]),
			durability: xdr.ContractDataDurability.persistent(),
		}),
	)

async function unsigned(tx: AssembledTransaction<unknown>): Promise<string> {
	const { simulation } = tx
	if (simulation !== undefined && rpc.Api.isSimulationError(simulation))
		throw new Error(`the call cannot be built: ${simulation.error}`)
	return tx.toXDR()
}

/** The onboarding's reads and unsigned transactions, through one RPC server. */
export function rpcClaimsChain(
	net: Network,
	server: rpc.Server,
	contracts: Record<ContractName, string>,
	depositAsset: Asset,
): ClaimsChain {
	const options = (contractId: string, publicKey: string) => ({
		contractId,
		publicKey,
		rpcUrl: net.rpcUrl,
		networkPassphrase: net.passphrase,
		allowHttp: net.name === "local",
		server,
	})
	const read = async (contractId: string, fn: string, args: xdr.ScVal[]) => {
		const answer = await simulateCall(net, server, contractId, fn, args)
		if ("error" in answer)
			throw new Error(`${fn} on ${contractId} failed: ${answer.error}`)
		return answer.value
	}

	async function claimValidUntil(
		identity: string,
	): Promise<bigint | undefined> {
		const ids = (await read(identity, "get_claim_ids_by_topic", [
			xdr.ScVal.scvU32(KYC_TOPIC),
		])) as Buffer[]
		for (const id of ids) {
			const claim = (await read(identity, "get_claim", [
				xdr.ScVal.scvBytes(id),
			])) as { issuer: string; data: Buffer }
			if (claim.issuer === contracts.claim_issuer) return claimEndOf(claim.data)
		}
		return undefined
	}

	return {
		async passphrase() {
			return (await server.getNetwork()).passphrase
		},

		exists: (address) => accountExists(server, address),

		async keyAllowed(publicKey) {
			const [entry] = (
				await server.getLedgerEntries(
					pairsKey(contracts.claim_issuer, publicKey),
				)
			).entries
			return (
				entry !== undefined &&
				allowsTopic(
					entry.val.contractData().val(),
					KYC_TOPIC,
					contracts.claim_topics,
				)
			)
		},

		async prepareAllowKey(owner, publicKey, validSeconds) {
			const issuer = new ClaimIssuerClient(
				options(contracts.claim_issuer, owner),
			)
			return unsigned(
				await issuer.allow_key(
					{
						public_key: publicKey,
						registry: contracts.claim_topics,
						claim_topic: KYC_TOPIC,
					},
					{ timeoutInSeconds: validSeconds },
				),
			)
		},

		status: (hash) => transactionStatus(server, hash),

		async wallet(account): Promise<WalletStatus> {
			const exists = await accountExists(server, account)
			const stored = await simulateCall(
				net,
				server,
				contracts.identity_registry,
				"stored_identity",
				[new Address(account).toScVal()],
			)
			if ("error" in stored && topError(stored.error) !== IDENTITY_NOT_FOUND)
				throw new Error(
					`stored_identity for ${account} failed: ${stored.error}`,
				)
			const identity = "error" in stored ? undefined : (stored.value as string)
			const holder = [new Address(account).toScVal()]
			const frozen = (await read(
				contracts.share_token,
				"is_frozen",
				holder,
			)) as boolean
			const verifier = (await read(
				contracts.share_token,
				"identity_verifier",
				[],
			)) as string
			const verdict = verdictOf(
				await simulateCall(net, server, verifier, "verify_identity", holder),
			)
			return {
				account,
				exists,
				identity,
				verdict,
				frozen,
				claimValidUntil:
					identity === undefined ? undefined : await claimValidUntil(identity),
				trustline:
					exists &&
					(await trustlineBalance(server, account, depositAsset)) !== undefined,
			}
		},

		async ledgerTime() {
			const closeTime = Number((await server.getLatestLedger()).closeTime)
			return BigInt(
				Number.isFinite(closeTime) && closeTime > 0
					? closeTime
					: Math.floor(Date.now() / 1000),
			)
		},

		async identityAddress(account) {
			return (await read(contracts.identity_registry, "identity_address", [
				new Address(account).toScVal(),
			])) as string
		},

		nonce: (identity) =>
			issuerNonce(server, contracts.claim_issuer, identity, KYC_TOPIC),

		async prepareOnboard(account, claims, validSeconds) {
			const registry = new RegistryClient(
				options(contracts.identity_registry, account),
			)
			return unsigned(
				await registry.onboard(
					{ account, claims },
					{ timeoutInSeconds: validSeconds },
				),
			)
		},

		async prepareAddClaim(account, identity, claim, validSeconds) {
			const owned = new IdentityClient(options(identity, account))
			return unsigned(
				await owned.add_claim(claim, { timeoutInSeconds: validSeconds }),
			)
		},
	}
}
