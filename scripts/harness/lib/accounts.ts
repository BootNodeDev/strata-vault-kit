import { setTimeout as sleep } from "node:timers/promises"

import {
	BASE_FEE,
	Keypair,
	Operation,
	TransactionBuilder,
	rpc,
	xdr,
	type Asset,
	type Transaction,
} from "@stellar/stellar-sdk"

import { classicAmount } from "./balances.js"
import { type Network } from "./network.js"

export const ACCOUNT_NAMES = [
	"deployer",
	"governance",
	"manager",
	"treasury",
	"guardian",
	"compliance",
	"compliance-backup",
	"attester",
	"custodian",
	"issuer",
	"kyc-provider",
	"holder-1",
	"holder-2",
	"holder-3",
	"outsider",
] as const

export type AccountName = (typeof ACCOUNT_NAMES)[number]
export type Accounts = Record<AccountName, Keypair>

// The only keys the harness holds on mainnet: both sign during the deploy.
export const SETUP_KEY_NAMES = ["deployer", "governance"] as const
export type SetupKeyName = (typeof SETUP_KEY_NAMES)[number]
export type SetupKeys = Pick<Accounts, SetupKeyName>

// Roles the deploy only names; on mainnet, addresses (kyc-provider owns the claim issuer).
export const ROLE_NAMES = [
	"manager",
	"treasury",
	"guardian",
	"compliance",
	"compliance-backup",
	"attester",
	"custodian",
	"kyc-provider",
] as const
export type RoleName = (typeof ROLE_NAMES)[number]

export type SetAccounts = Pick<Accounts, SetupKeyName | RoleName>

export async function submit(
	server: Pick<rpc.Server, "sendTransaction" | "pollTransaction">,
	tx: Transaction,
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
	const sent = await server.sendTransaction(tx)
	if (sent.status !== "PENDING") {
		const code = sent.errorResult?.result().switch().name ?? ""
		throw new Error(
			`transaction refused: ${sent.status} ${code} ${sent.errorResult?.toXDR("base64") ?? ""}`,
		)
	}
	const done = await server.pollTransaction(sent.hash, { attempts: 30 })
	if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
		throw new Error(`transaction ${sent.hash} ended ${done.status}`)
	}
	return done
}

const STARTING_BALANCE = "10000"

type Sender = Pick<
	rpc.Server,
	"getAccount" | "sendTransaction" | "pollTransaction"
>

async function createFrom(
	net: Network,
	server: Sender,
	source: Keypair,
	keys: readonly Keypair[],
	startingBalance: string,
): Promise<void> {
	const account = await server.getAccount(source.publicKey())
	const builder = new TransactionBuilder(account, {
		fee: BASE_FEE,
		networkPassphrase: net.passphrase,
	})
	for (const key of keys) {
		builder.addOperation(
			Operation.createAccount({
				destination: key.publicKey(),
				startingBalance,
			}),
		)
	}
	const tx = builder.setTimeout(60).build()
	tx.sign(source)
	await submit(server, tx)
}

async function fundFromFriendbot(
	url: string,
	keys: readonly Keypair[],
): Promise<void> {
	for (const key of keys) {
		let ok = false
		let last = ""
		for (let attempt = 1; attempt <= 5 && !ok; attempt += 1) {
			try {
				const response = await fetch(`${url}?addr=${key.publicKey()}`)
				ok = response.ok
				last = `${response.status} ${response.statusText}`
			} catch (error) {
				last = error instanceof Error ? error.message : String(error)
			}
			if (!ok) await sleep(attempt * 2_000)
		}
		if (!ok)
			throw new Error(`friendbot did not fund ${key.publicKey()}: ${last}`)
	}
}

async function awaitVisible(
	server: Pick<rpc.Server, "getAccount">,
	publicKey: string,
): Promise<void> {
	const attempts = 5
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		try {
			await server.getAccount(publicKey)
			return
		} catch (error) {
			if (attempt === attempts) throw error
			await sleep(2_000)
		}
	}
}

export async function exists(
	server: Pick<rpc.Server, "getAccount">,
	publicKey: string,
): Promise<boolean> {
	try {
		await server.getAccount(publicKey)
		return true
	} catch {
		return false
	}
}

// `deployer` pays for the others where the network has no faucet.
export async function fund(
	net: Network,
	server: Sender,
	keys: readonly Keypair[],
	deployer?: Keypair,
): Promise<number> {
	const missing: Keypair[] = []
	for (const key of keys) {
		if (!(await exists(server, key.publicKey()))) missing.push(key)
	}
	if (missing.length === 0) return 0
	const { funding } = net
	if (funding.kind === "root") {
		const root = Keypair.fromSecret(funding.secret)
		await createFrom(net, server, root, missing, STARTING_BALANCE)
	} else if (funding.kind === "friendbot") {
		await fundFromFriendbot(funding.url, missing)
	} else {
		if (deployer === undefined) {
			throw new Error(`${net.name} has no faucet: name the deployer`)
		}
		if (!(await exists(server, deployer.publicKey()))) {
			throw new Error(
				`the deployer ${deployer.publicKey()} has no account on ${net.name}: pay it first, it creates the others`,
			)
		}
		await createFrom(net, server, deployer, missing, funding.startingBalance)
	}
	for (const key of missing) await awaitVisible(server, key.publicKey())
	return missing.length
}

async function operate(
	net: Network,
	server: rpc.Server,
	signer: Keypair,
	operation:
		| ReturnType<typeof Operation.changeTrust>
		| ReturnType<typeof Operation.payment>,
): Promise<void> {
	const account = await server.getAccount(signer.publicKey())
	const tx = new TransactionBuilder(account, {
		fee: BASE_FEE,
		networkPassphrase: net.passphrase,
	})
		.addOperation(operation)
		.setTimeout(60)
		.build()
	tx.sign(signer)
	await submit(server, tx)
}

export function trustline(
	net: Network,
	server: rpc.Server,
	holder: Keypair,
	asset: Asset,
) {
	return operate(net, server, holder, Operation.changeTrust({ asset }))
}

export function pay(
	net: Network,
	server: rpc.Server,
	from: Keypair,
	to: string,
	asset: Asset,
	amount: string,
) {
	return operate(
		net,
		server,
		from,
		Operation.payment({ destination: to, asset, amount }),
	)
}

// Both submit's message and the SDK's send error carry this result code as text.
const SHORT_OF_FEES = /txInsufficientBalance/

/** When `send` failed for lack of fees, says what each named account holds and what to do next. */
export async function withBalanceNote<T>(
	server: Pick<rpc.Server, "getLedgerEntries">,
	accounts: ReadonlyArray<readonly [name: string, address: string]>,
	next: string,
	send: () => Promise<T>,
): Promise<T> {
	try {
		return await send()
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error)
		if (!SHORT_OF_FEES.test(reason)) throw error
		const holdings: string[] = []
		for (const [name, address] of accounts) {
			const key = xdr.LedgerKey.account(
				new xdr.LedgerKeyAccount({
					accountId: Keypair.fromPublicKey(address).xdrAccountId(),
				}),
			)
			const [entry] = (await server.getLedgerEntries(key)).entries
			const holds =
				entry === undefined
					? 0n
					: BigInt(entry.val.account().balance().toString())
			holdings.push(
				`the ${name} account ${address} holds ${classicAmount(holds)} XLM`,
			)
		}
		throw new Error(
			`${holdings.join("; ")}: the account that sent this transaction could not pay its fee. Pay it a few XLM from any wallet, then ${next}\n${reason}`,
		)
	}
}
