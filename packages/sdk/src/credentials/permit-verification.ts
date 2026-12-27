import type {
  ParseSignedDecryptionPermitReturnType,
  ParseTransportKeyPairReturnType,
} from "@fhevm/sdk/actions/chain";
import { InvalidTransportKeyPairError, PermitCheckUnavailableError } from "../errors/credential";
import type { RelayerSDK } from "../relayer/types";
import { ConfigurationError } from "../errors/relayer";
import { checksum } from "../schemas/primitives";
import { isInvalidTransportKeyPairMessage } from "../utils/error";
import type { PermissionScope } from "./storage-keys";
import type { Permission, SerializedPermit, StoredTransportKeyPair } from "./types";
import {
  normalizeAddresses,
  nowSeconds,
  SECONDS_PER_DAY,
  MAX_V1_PERMIT_DURATION_DAYS,
} from "./utils";

/** A permit whose signature the FHE backend checked, with everything read from its signed message. */
export interface VerifiedSignedPermit {
  signedPermit: ParseSignedDecryptionPermitReturnType;
  scope: PermissionScope;
  coverage: Omit<Permission, "serializedPermit">;
}

/**
 * Check the signature of `serializedPermit` for `transportKeyPair` through the FHE backend.
 * A V2 smart account can require an ERC-1271 RPC read on every check.
 *
 * @throws if the backend returns another version or an unsupported scope. {@link ConfigurationError}
 * @throws if the permit is malformed, is bound to another transport key, or its signature
 *   does not verify.
 */
export async function verifySignedPermit(
  relayer: RelayerSDK,
  serializedPermit: SerializedPermit,
  transportKeyPair: ParseTransportKeyPairReturnType,
): Promise<VerifiedSignedPermit> {
  const signedPermit = await relayer.parseSignedDecryptionPermit({
    serializedPermit,
    transportKeyPair,
  });
  if (signedPermit.version !== serializedPermit.version) {
    throw new ConfigurationError("Unexpected signed permit version.");
  }
  const { message } = signedPermit.eip712;
  const signerAddress = checksum(signedPermit.signerAddress);
  const delegatorAddress = checksum(signedPermit.encryptedDataOwnerAddress);
  const startTimestamp = Number(message.startTimestamp);
  const unified = "allowedContracts" in message;
  const durationDays = unified
    ? Number(message.durationSeconds) / SECONDS_PER_DAY
    : Number(message.durationDays);
  if (
    unified !== (signedPermit.version === 2) ||
    (unified &&
      (signedPermit.isDelegated ||
        startTimestamp > nowSeconds() ||
        checksum(signedPermit.eip712.domain.verifyingContract) !==
          checksum(relayer.chain.verifyingContractAddressDecryption) ||
        delegatorAddress !== signerAddress ||
        signerAddress !== serializedPermit.signerAddress ||
        checksum(message.userAddress) !== signerAddress ||
        !message.allowedContracts.length ||
        !Number.isSafeInteger(durationDays) ||
        durationDays < 1 ||
        durationDays > MAX_V1_PERMIT_DURATION_DAYS ||
        !Number.isSafeInteger(startTimestamp)))
  ) {
    throw new ConfigurationError("Invalid V2 self permit.");
  }
  return {
    signedPermit,
    scope: {
      signerAddress,
      chainId: relayer.chain.id,
      delegatorAddress,
      version: signedPermit.version,
    },
    coverage: {
      keypairPublicKey: message.publicKey,
      contractAddresses: normalizeAddresses(
        unified ? message.allowedContracts : message.contractAddresses,
      ),
      startTimestamp,
      durationDays,
    },
  };
}

function sameScope(a: PermissionScope, b: PermissionScope): boolean {
  return (
    (a.version ?? 1) === (b.version ?? 1) &&
    a.signerAddress === b.signerAddress &&
    a.chainId === b.chainId &&
    a.delegatorAddress === b.delegatorAddress
  );
}

/**
 * Parse `keypair` through the FHE backend, typing a rejection of the key pair itself.
 *
 * @throws if the FHE backend rejects `keypair`. {@link InvalidTransportKeyPairError}
 */
export async function parseStoredTransportKeyPair(
  relayer: RelayerSDK,
  keypair: StoredTransportKeyPair,
): Promise<ParseTransportKeyPairReturnType> {
  try {
    return await relayer.parseTransportKeyPair(keypair);
  } catch (error) {
    if (error instanceof Error && isInvalidTransportKeyPairMessage(error.message)) {
      throw new InvalidTransportKeyPairError(error.message, { cause: error });
    }
    throw error;
  }
}

/**
 * Stored permits of `scope` whose signature checks out for `keypair` and whose signed message
 * names `scope`, with coverage read from that message. Permits that fail are left out.
 *
 * @throws if the FHE backend rejects `keypair`. {@link InvalidTransportKeyPairError}
 * @throws if the FHE backend cannot run the check. {@link PermitCheckUnavailableError}
 */
export async function checkStoredPermits(
  relayer: RelayerSDK,
  scope: PermissionScope,
  keypair: StoredTransportKeyPair,
  permissions: readonly Permission[],
): Promise<Permission[]> {
  if (permissions.length === 0) {
    return [];
  }
  if (relayer.chain.id !== scope.chainId) {
    throw new PermitCheckUnavailableError(
      `Cannot check chain ${scope.chainId} permits on chain ${relayer.chain.id}.`,
    );
  }
  let transportKeyPair: ParseTransportKeyPairReturnType;
  try {
    // Init must settle before the checks below, so a rejection from one is about its permit.
    [, transportKeyPair] = await Promise.all([
      relayer.initPermitVerification(),
      relayer.parseTransportKeyPair(keypair),
    ]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (isInvalidTransportKeyPairMessage(reason)) {
      throw new InvalidTransportKeyPairError(reason, { cause: error });
    }
    throw new PermitCheckUnavailableError(`Permit check unavailable: ${reason}`, { cause: error });
  }
  const results = await Promise.all(
    permissions.map(async ({ serializedPermit }): Promise<Permission | null> => {
      try {
        const signed = await verifySignedPermit(relayer, serializedPermit, transportKeyPair);
        return sameScope(signed.scope, scope) ? { serializedPermit, ...signed.coverage } : null;
      } catch (error) {
        if (error instanceof PermitCheckUnavailableError) {
          throw error;
        }
        return null;
      }
    }),
  );
  return results.filter((p) => p !== null);
}
