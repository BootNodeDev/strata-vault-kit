import { SorobanDataBuilder, xdr } from "@stellar/stellar-sdk"
import {
	AssembledTransaction,
	SentTransaction,
} from "@stellar/stellar-sdk/contract"
import type * as AppLib from "@stellar-scaffold/app-lib"
import { type TransactionEvent } from "@stellar-scaffold/app-lib"
import { act, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { VaultError } from "../../../app-lib/clients/async_vault/src/index"
import { asyncVaultWriter, type WriterSigner } from "../config/clients"
import { simulationError } from "../test/contractErrorCode"
import { fakeAsyncVault } from "../test/fakeClients"
import { deferred, investorAddress, renderWithWallet } from "./testSupport"
import { useContractTransaction } from "./useContractTransaction"
import { investorRequestsKey } from "./useInvestorRequests"

const { submitSignedMock } = vi.hoisted(() => ({ submitSignedMock: vi.fn() }))

vi.mock("@stellar-scaffold/app-lib", async (importOriginal) => ({
	...(await importOriginal<typeof AppLib>()),
	submitSigned: submitSignedMock,
}))

vi.mock("../config/clients", () => import("../test/fakeClients"))

const simulated = {
	id: "1",
	latestLedger: 100,
	events: [],
	_parsed: true,
	minResourceFee: "90000",
	transactionData: new SorobanDataBuilder(),
}

const restoreSimulation = {
	...simulated,
	restorePreamble: {
		minResourceFee: "2500000",
		transactionData: new SorobanDataBuilder(),
	},
}

const extraKeys = [
	["cycle", "history"],
	["vault", "figures"],
] as const

const transaction = (simulationError?: string) =>
	({
		simulation:
			simulationError === undefined ? undefined : { error: simulationError },
		signAndSend: vi.fn().mockResolvedValue({
			getTransactionResponse: { status: "SUCCESS" },
			result: 1n,
		}),
		sign: vi.fn().mockResolvedValue(undefined),
		signed: { signedBy: "wallet", hash: () => ({ toString: () => "abcd" }) },
		result: 1n,
	}) as unknown as AssembledTransaction<bigint>

const surrendered = new xdr.ContractEvent({
	ext: new xdr.ExtensionPoint(0),
	contractId: null,
	type: xdr.ContractEventType.contract(),
	body: new xdr.ContractEventBody(
		0,
		new xdr.ContractEventV0({
			topics: [xdr.ScVal.scvSymbol("redemption_surrendered")],
			data: xdr.ScVal.scvVoid(),
		}),
	),
})

const cancelDeposit = (signer: WriterSigner, epochId: bigint) =>
	asyncVaultWriter(signer).then((client) =>
		client.cancel_deposit({ holder: signer.publicKey, epoch_id: epochId }),
	)

const toRefunded = (refunded: bigint) => ({ refunded })

const renderCancelDeposit = () =>
	renderWithWallet(() => useContractTransaction(cancelDeposit, toRefunded))

const renderTransaction = (simulationError?: string) =>
	renderWithWallet(() =>
		useContractTransaction(
			async () => transaction(simulationError),
			(result: bigint) => ({ result }),
			extraKeys,
		),
	)

describe("useContractTransaction", () => {
	it("hands the confirmed transaction's contract events to its confirmation", async () => {
		const tx = {
			simulation: undefined,
			signAndSend: vi.fn().mockResolvedValue({
				getTransactionResponse: {
					status: "SUCCESS",
					events: {
						transactionEventsXdr: [],
						contractEventsXdr: [[surrendered]],
					},
				},
				result: 1n,
			}),
		} as unknown as AssembledTransaction<bigint>
		const { result } = renderWithWallet(() =>
			useContractTransaction(
				async () => tx,
				(_result: bigint, events: TransactionEvent[]) => ({
					names: events.map((event) => event.name),
				}),
			),
		)

		await act(() => result.current.submit(undefined))

		expect(result.current.status).toEqual({
			status: "confirmed",
			names: ["redemption_surrendered"],
		})
	})

	it("a simulation that asks for a restore sends the restore first", async () => {
		const vault = fakeAsyncVault("cancel_deposit")
		const sent: string[] = []
		const restoreGate = deferred<void>()
		const restoreFootprint = vi.fn(async () => {
			await restoreGate.promise
			sent.push("restore")
			return { status: "SUCCESS" }
		})
		const signAndSend = vi.fn(async () => {
			sent.push("cancel_deposit")
			return { getTransactionResponse: { status: "SUCCESS" }, result: 5n }
		})
		const signBeforeRestore = vi.fn()
		vault.cancel_deposit
			.mockResolvedValueOnce({
				simulation: restoreSimulation,
				restoreFootprint,
				signAndSend: signBeforeRestore,
			})
			.mockResolvedValueOnce({ simulation: undefined, signAndSend })
		const { result } = renderCancelDeposit()

		void result.current.submit(3n)

		await waitFor(() =>
			expect(result.current.status).toEqual({
				status: "awaiting-signature",
				restore: { kind: "first", fee: 2_500_000n },
			}),
		)
		restoreGate.resolve()
		await waitFor(() =>
			expect(result.current.status).toEqual({
				status: "confirmed",
				refunded: 5n,
			}),
		)
		expect(sent).toEqual(["restore", "cancel_deposit"])
		expect(restoreFootprint).toHaveBeenCalledWith(
			restoreSimulation.restorePreamble,
		)
		expect(signBeforeRestore).not.toHaveBeenCalled()
	})

	it.each([
		[
			"it is refused before it is sent",
			() =>
				Promise.reject(
					new AssembledTransaction.Errors.SimulationFailed("refused"),
				),
		],
		["it fails on chain", () => Promise.resolve({ status: "FAILED" })],
	])(
		"never sends the call when the restore does not go through because %s",
		async (_label, restoreFootprint) => {
			const vault = fakeAsyncVault("cancel_deposit")
			const signAndSend = vi.fn()
			vault.cancel_deposit.mockResolvedValue({
				simulation: restoreSimulation,
				restoreFootprint: vi.fn(restoreFootprint),
				signAndSend,
			})
			const { result } = renderCancelDeposit()

			await act(() => result.current.submit(3n))

			expect(result.current.status).toEqual({
				status: "failed",
				failure: { kind: "restore-failed" },
			})
			expect(vault.cancel_deposit).toHaveBeenCalledTimes(1)
			expect(signAndSend).not.toHaveBeenCalled()
		},
	)

	it.each([
		[
			"it is still pending when the wait ends",
			new SentTransaction.Errors.TransactionStillPending("still pending"),
		],
		["the connection drops after it is sent", new Error("socket hang up")],
	])(
		"reports an unknown restore, and never sends the call, when %s",
		async (_label, error) => {
			const vault = fakeAsyncVault("cancel_deposit")
			const signAndSend = vi.fn()
			vault.cancel_deposit.mockResolvedValue({
				simulation: restoreSimulation,
				restoreFootprint: vi.fn().mockRejectedValue(error),
				signAndSend,
			})
			const { result } = renderCancelDeposit()

			await act(() => result.current.submit(3n))

			expect(result.current.status).toEqual({
				status: "failed",
				failure: { kind: "unknown", during: "restore" },
			})
			expect(vault.cancel_deposit).toHaveBeenCalledTimes(1)
			expect(signAndSend).not.toHaveBeenCalled()
		},
	)

	it("reads a declined restore as a declined signature and never sends the call", async () => {
		const vault = fakeAsyncVault("cancel_deposit")
		const signAndSend = vi.fn()
		vault.cancel_deposit.mockResolvedValue({
			simulation: restoreSimulation,
			restoreFootprint: vi
				.fn()
				.mockRejectedValue(
					new AssembledTransaction.Errors.UserRejected("User declined access"),
				),
			signAndSend,
		})
		const { result } = renderCancelDeposit()

		await act(() => result.current.submit(3n))

		expect(result.current.status).toEqual({
			status: "failed",
			failure: { kind: "declined" },
		})
		expect(vault.cancel_deposit).toHaveBeenCalledTimes(1)
		expect(signAndSend).not.toHaveBeenCalled()
	})

	it("tells the signature step when the transaction restores archived data itself", async () => {
		const vault = fakeAsyncVault("cancel_deposit")
		const restoring = new SorobanDataBuilder().build()
		restoring.ext(
			new xdr.SorobanTransactionDataExt(
				1,
				new xdr.SorobanResourcesExtV0({ archivedSorobanEntries: [1] }),
			),
		)
		const signingGate = deferred<void>()
		vault.cancel_deposit.mockResolvedValue({
			simulation: {
				...simulated,
				transactionData: new SorobanDataBuilder(restoring),
			},
			signAndSend: vi.fn(async () => {
				await signingGate.promise
				return { getTransactionResponse: { status: "SUCCESS" }, result: 5n }
			}),
		})
		const { result } = renderCancelDeposit()

		void result.current.submit(3n)

		await waitFor(() =>
			expect(result.current.status).toEqual({
				status: "awaiting-signature",
				restore: { kind: "in-place" },
			}),
		)
		signingGate.resolve()
		await waitFor(() =>
			expect(result.current.status).toEqual({
				status: "confirmed",
				refunded: 5n,
			}),
		)
	})

	it("refreshes the extra query keys alongside the investor's once the transaction confirms", async () => {
		const { result, queryClient } = renderTransaction()
		const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries")

		await act(() => result.current.submit(undefined))

		expect(result.current.status).toEqual({ status: "confirmed", result: 1n })
		for (const queryKey of extraKeys) {
			expect(invalidateQueries).toHaveBeenCalledWith({ queryKey })
		}
		expect(invalidateQueries).toHaveBeenCalledWith({
			queryKey: investorRequestsKey(investorAddress),
		})
	})

	it("refreshes only the extra query keys when the contract refuses at simulation", async () => {
		const { result, queryClient } = renderTransaction(
			simulationError(VaultError, "WindDownActive"),
		)
		const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries")

		await act(() => result.current.submit(undefined))

		expect(invalidateQueries).toHaveBeenCalledTimes(extraKeys.length)
		for (const queryKey of extraKeys) {
			expect(invalidateQueries).toHaveBeenCalledWith({ queryKey })
		}
	})

	it("keeps the same submit across rerenders when no extra keys are given", () => {
		const call = async () => transaction()
		const toConfirmed = (result: bigint) => ({ result })
		const { result, rerender } = renderWithWallet(() =>
			useContractTransaction(call, toConfirmed),
		)
		const { submit } = result.current

		rerender()

		expect(result.current.submit).toBe(submit)
	})

	it("refreshes only the investor's caches when no extra keys are given", async () => {
		const { result, queryClient } = renderWithWallet(() =>
			useContractTransaction(
				async () => transaction(),
				(result: bigint) => ({ result }),
			),
		)
		const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries")

		await act(() => result.current.submit(undefined))

		expect(invalidateQueries).toHaveBeenCalledTimes(3)
	})
})

const flush = () =>
	waitFor(() => new Promise((resolve) => setTimeout(resolve, 0)))

const renderPrepared = (
	call: (signer: unknown, arg: bigint) => Promise<AssembledTransaction<bigint>>,
) =>
	renderWithWallet(() =>
		useContractTransaction(call, (result: bigint) => ({ result }), extraKeys),
	)

describe("useContractTransaction, prepared simulations", () => {
	beforeEach(() => {
		submitSignedMock.mockReset()
		submitSignedMock.mockResolvedValue({
			status: "success",
			hash: "h",
			result: 1n,
		})
	})

	afterEach(() => {
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	it("signs the prepared transaction without simulating again", async () => {
		const prepared = transaction()
		const call = vi.fn().mockResolvedValue(prepared)
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		await act(() => result.current.submit(5n))
		await flush()

		expect(call).toHaveBeenCalledTimes(1)
		expect(prepared.sign).toHaveBeenCalledTimes(1)
		expect(submitSignedMock).toHaveBeenCalledWith(prepared.signed)
		expect(result.current.status).toEqual({
			status: "confirmed",
			result: 1n,
			hash: "h",
		})
	})

	it("simulates again when the prepared transaction is 30 seconds old", async () => {
		const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000)
		const call = vi.fn(async () => transaction())
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		now.mockReturnValue(1_030_000)
		await act(() => result.current.submit(5n))
		await flush()

		expect(call).toHaveBeenCalledTimes(2)
	})

	it("simulates again when the argument differs from the prepared one", async () => {
		const call = vi.fn(async () => transaction())
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		await act(() => result.current.submit(6n))
		await flush()

		expect(call).toHaveBeenCalledTimes(2)
		expect(call).toHaveBeenLastCalledWith(expect.anything(), 6n)
	})

	it("keeps the prepared transaction when a refetch returns the same reads", async () => {
		const call = vi.fn(async () => transaction())
		const { result, queryClient } = renderPrepared(call)
		const read = () =>
			queryClient.fetchQuery({
				queryKey: [...extraKeys[0], "epoch"],
				queryFn: () => ({ epoch: 4 }),
			})
		await act(read)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		await act(() => queryClient.refetchQueries({ queryKey: extraKeys[0] }))
		await flush()
		await act(() => result.current.submit(5n))
		await flush()

		expect(call).toHaveBeenCalledTimes(1)
	})

	it("simulates again in the background when a refetch changes the reads", async () => {
		const first = transaction()
		const second = transaction()
		const call = vi
			.fn()
			.mockResolvedValueOnce(first)
			.mockResolvedValueOnce(second)
		const { result, queryClient } = renderPrepared(call)
		let epoch = 4
		const queryKey = [...extraKeys[0], "epoch"]
		await act(() =>
			queryClient.fetchQuery({ queryKey, queryFn: () => ({ epoch }) }),
		)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		epoch = 5
		await act(() => queryClient.refetchQueries({ queryKey }))
		await flush()

		expect(call).toHaveBeenCalledTimes(2)

		await act(() => result.current.submit(5n))
		await flush()

		expect(call).toHaveBeenCalledTimes(2)
		expect(first.sign).not.toHaveBeenCalled()
		expect(second.sign).toHaveBeenCalledTimes(1)
	})

	it("simulates again in the background once the prepared transaction expires", async () => {
		vi.useFakeTimers()
		const call = vi.fn(async () => transaction())
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await act(() => vi.advanceTimersByTimeAsync(0))
		await act(() => vi.advanceTimersByTimeAsync(29_999))

		expect(call).toHaveBeenCalledTimes(1)

		await act(() => vi.advanceTimersByTimeAsync(1))

		expect(call).toHaveBeenCalledTimes(2)
	})

	it("shows nothing when the background simulation fails", async () => {
		const call = vi.fn().mockRejectedValue(new Error("rpc down"))
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()

		expect(result.current.status).toEqual({ status: "idle" })

		await act(() => result.current.submit(5n))
		await flush()

		expect(call).toHaveBeenCalledTimes(2)
		expect(result.current.status).toEqual({
			status: "failed",
			failure: { kind: "interrupted" },
		})
	})

	it("confirms a reused transaction with the value the network returned", async () => {
		submitSignedMock.mockResolvedValueOnce({
			status: "success",
			hash: "h",
			result: 9n,
		})
		const call = vi.fn().mockResolvedValue(transaction())
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		await act(() => result.current.submit(5n))
		await flush()

		expect(result.current.status).toEqual({
			status: "confirmed",
			result: 9n,
			hash: "h",
		})
	})

	it("hands a reused transaction's contract events to its confirmation", async () => {
		submitSignedMock.mockResolvedValueOnce({
			status: "success",
			hash: "h",
			result: 1n,
			events: [[surrendered]],
		})
		const call = vi.fn().mockResolvedValue(transaction())
		const { result } = renderWithWallet(() =>
			useContractTransaction(
				call,
				(_result: bigint, events: TransactionEvent[]) => ({
					names: events.map((event) => event.name),
				}),
			),
		)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		await act(() => result.current.submit(5n))
		await flush()

		expect(result.current.status).toEqual({
			status: "confirmed",
			names: ["redemption_surrendered"],
			hash: "h",
		})
	})

	it("carries the signed hash while a reused transaction is in flight", async () => {
		let settle: (value: unknown) => void = () => {}
		submitSignedMock.mockReturnValueOnce(
			new Promise((resolve) => {
				settle = resolve
			}),
		)
		const call = vi.fn().mockResolvedValue(transaction())
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		await act(async () => {
			result.current.submit(5n)
			await flush()
		})

		expect(result.current.status).toEqual({ status: "submitted", hash: "abcd" })

		await act(async () => {
			settle({ status: "success", hash: "abcd", result: 1n })
			await flush()
		})
	})

	it("does not keep a background simulation the contract refused", async () => {
		const call = vi
			.fn()
			.mockResolvedValueOnce(
				transaction(simulationError(VaultError, "WindDownActive")),
			)
			.mockResolvedValueOnce(transaction())
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()

		expect(result.current.status).toEqual({ status: "idle" })

		await act(() => result.current.submit(5n))
		await flush()

		expect(call).toHaveBeenCalledTimes(2)
		expect(result.current.status).toEqual({ status: "confirmed", result: 1n })
	})

	it("asks to try again when the prepared transaction's sequence was consumed", async () => {
		submitSignedMock.mockResolvedValueOnce({
			status: "failed",
			reason: "sequence-consumed",
			hash: "h",
		})
		const call = vi
			.fn()
			.mockResolvedValueOnce(transaction())
			.mockResolvedValueOnce(transaction())
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await flush()
		await act(() => result.current.submit(5n))
		await flush()

		expect(result.current.status).toEqual({
			status: "failed",
			failure: { kind: "stale" },
			hash: "h",
		})

		await act(() => result.current.submit(5n))
		await flush()

		expect(call).toHaveBeenCalledTimes(2)
		expect(result.current.status).toEqual({ status: "confirmed", result: 1n })
	})

	it("keeps a released transaction reusable within 30 seconds", async () => {
		vi.useFakeTimers()
		const prepared = transaction()
		const call = vi.fn().mockResolvedValue(prepared)
		const { result } = renderPrepared(call)

		let release = () => {}
		act(() => {
			release = result.current.prepare(5n)
		})
		await act(() => vi.advanceTimersByTimeAsync(0))
		release()
		await act(() => vi.advanceTimersByTimeAsync(20_000))
		await act(() => result.current.submit(5n))
		await act(() => vi.advanceTimersByTimeAsync(0))

		expect(call).toHaveBeenCalledTimes(1)
		expect(prepared.sign).toHaveBeenCalledTimes(1)
	})

	it("does not refresh a released transaction once it expires", async () => {
		vi.useFakeTimers()
		const call = vi.fn(async () => transaction())
		const { result } = renderPrepared(call)

		let release = () => {}
		act(() => {
			release = result.current.prepare(5n)
		})
		await act(() => vi.advanceTimersByTimeAsync(0))
		release()
		await act(() => vi.advanceTimersByTimeAsync(30_000))

		expect(call).toHaveBeenCalledTimes(1)
	})

	it("does not refresh a released transaction when the reads change", async () => {
		const call = vi.fn(async () => transaction())
		const { result, queryClient } = renderPrepared(call)
		let epoch = 4
		const queryKey = [...extraKeys[0], "epoch"]
		await act(() =>
			queryClient.fetchQuery({ queryKey, queryFn: () => ({ epoch }) }),
		)

		let release = () => {}
		act(() => {
			release = result.current.prepare(5n)
		})
		await flush()
		release()
		epoch = 5
		await act(() => queryClient.refetchQueries({ queryKey }))
		await flush()

		expect(call).toHaveBeenCalledTimes(1)
	})

	it("does not refresh in the background while the page is hidden", async () => {
		vi.useFakeTimers()
		vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
		const call = vi.fn(async () => transaction())
		const { result } = renderPrepared(call)

		act(() => {
			result.current.prepare(5n)
		})
		await act(() => vi.advanceTimersByTimeAsync(30_000))

		expect(call).toHaveBeenCalledTimes(1)
	})
})
