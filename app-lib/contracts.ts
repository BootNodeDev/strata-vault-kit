import {
	AssembledTransaction,
	type MethodOptions,
	type SignTransaction,
} from "@stellar/stellar-sdk/contract"
import { network, networkPassphrase, rpcUrl } from "./env"
import { server } from "./rpc"
import { Client as AssetApi } from "./clients/asset/src/index"
import {
	Client as AsyncVaultApi,
	type DepositRequest,
	type EpochInfo,
	type EpochStatus,
	type Health,
	type RedeemRequest,
	type VaultChange,
	type VaultPendingChange,
	type WindDownInfo,
} from "./clients/async_vault/src/index"
import { Client as ComplianceApi } from "./clients/compliance/src/index"
import { Client as IdentityRegistryApi } from "./clients/identity_registry/src/index"
import { Client as IdentityVerifierApi } from "./clients/identity_verifier/src/index"
import {
	Client as NavOracleApi,
	type NavReport,
	type OracleChange,
	type OraclePendingChange,
	type OracleState,
} from "./clients/nav_oracle/src/index"
import {
	Client as ShareTokenApi,
	type TokenChange,
	type TokenPendingChange,
} from "./clients/share_token/src/index"

export type {
	AssetApi,
	AsyncVaultApi,
	DepositRequest,
	EpochInfo,
	EpochStatus,
	Health,
	IdentityRegistryApi,
	IdentityVerifierApi,
	NavOracleApi,
	NavReport,
	OracleChange,
	OraclePendingChange,
	OracleState,
	RedeemRequest,
	ShareTokenApi,
	TokenChange,
	TokenPendingChange,
	VaultChange,
	VaultPendingChange,
	WindDownInfo,
}

export interface Signer {
	publicKey: string
	signTransaction: SignTransaction
}

export type ConnectOptions = Pick<MethodOptions, "timeoutInSeconds">

const clientOptions = (
	contractId: string,
	signer?: Signer,
	options?: ConnectOptions,
) => ({
	contractId,
	rpcUrl,
	networkPassphrase,
	allowHttp: network.id === "local",
	publicKey: signer?.publicKey,
	signTransaction: signer?.signTransaction,
	timeoutInSeconds: options?.timeoutInSeconds,
	server,
})

export const connectAsyncVault = async (
	contractId: string,
	signer?: Signer,
	options?: ConnectOptions,
): Promise<AsyncVaultApi> =>
	new AsyncVaultApi(clientOptions(contractId, signer, options))

// The spec is embedded in the generated client; building one calls no contract.
export const generatedSpecs = () => {
	const options = clientOptions("")
	return [
		new AssetApi(options).spec,
		new AsyncVaultApi(options).spec,
		new ComplianceApi(options).spec,
		new IdentityVerifierApi(options).spec,
		new NavOracleApi(options).spec,
		new ShareTokenApi(options).spec,
	]
}

export const isUserRejection = (error: unknown): boolean =>
	error instanceof AssembledTransaction.Errors.UserRejected

export const connectNavOracle = async (
	contractId: string,
	signer?: Signer,
	options?: ConnectOptions,
): Promise<NavOracleApi> =>
	new NavOracleApi(clientOptions(contractId, signer, options))

export const connectIdentityVerifier = async (
	contractId: string,
	signer?: Signer,
	options?: ConnectOptions,
): Promise<IdentityVerifierApi> =>
	new IdentityVerifierApi(clientOptions(contractId, signer, options))

export const connectIdentityRegistry = async (
	contractId: string,
	signer?: Signer,
	options?: ConnectOptions,
): Promise<IdentityRegistryApi> =>
	new IdentityRegistryApi(clientOptions(contractId, signer, options))

export const connectShareToken = async (
	contractId: string,
	signer?: Signer,
	options?: ConnectOptions,
): Promise<ShareTokenApi> =>
	new ShareTokenApi(clientOptions(contractId, signer, options))

export const connectAsset = async (contractId: string): Promise<AssetApi> =>
	new AssetApi(clientOptions(contractId))
