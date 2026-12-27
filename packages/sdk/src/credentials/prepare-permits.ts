import type { ChainRouter } from "../chains/router";
import { ConfigurationError } from "../errors/relayer";
import { checksum } from "../schemas/primitives";
import { parseSchema } from "../validation";
import type { TransportKeyPairVault } from "./keypair-vault";
import { Eip712Schema, PermitTTLSchema } from "./schemas";
import type { PreparedPermit, PreparePermitRequest } from "./types";
import { chunkContracts } from "./permissions";
import { normalizeAddresses, nowSeconds, SECONDS_PER_DAY, toJsonSafeEip712 } from "./utils";

export async function preparePermits(
  request: PreparePermitRequest,
  router: ChainRouter,
  vault: TransportKeyPairVault,
  version: 1 | 2,
  permitTTL: number,
): Promise<PreparedPermit[]> {
  const signerAddress = checksum(request.signer);
  const contracts = normalizeAddresses(request.contracts);
  if (contracts.length === 0) {
    throw new ConfigurationError("request.contracts must not be empty.");
  }
  if (version === 2 && request.delegator !== undefined) {
    throw new ConfigurationError("V2 supports direct self permits only.");
  }
  const delegatorAddress = request.delegator ? checksum(request.delegator) : undefined;
  if (delegatorAddress !== undefined && delegatorAddress === signerAddress) {
    throw new ConfigurationError(
      "request.delegator must differ from request.signer: self-delegation is not allowed.",
    );
  }
  // PermitTTLSchema caps at MAX_V1_PERMIT_DURATION_DAYS, so an explicit
  // request.durationDays is bounded here, and the permitTTL fallback
  // is bounded the same way at config-build time: no separate check needed.
  const durationDays =
    request.durationDays !== undefined
      ? parseSchema(PermitTTLSchema, request.durationDays)
      : permitTTL;

  // Snapshot the relayer before the first await: a chain switch mid-flight
  // must not let the EIP-712 domain get built against a relayer bound to a
  // different chain than the one active when this call started.
  const relayer = router.relayer;

  // Strict persistence: an out-of-process signing ceremony can take hours or
  // days, so a key pair that fails to persist here must fail immediately
  // instead of silently binding `eip712` to a key `registerPermit` will later
  // fail to find (surfacing only as a confusing `TransportKeyPairChangedError`
  // after the ceremony completes).
  const keypair = await vault.getOrCreate(signerAddress, { strict: true });
  const transportKeyPair = await relayer.parseTransportKeyPair(keypair);
  const startTimestamp = nowSeconds();
  return Promise.all(
    chunkContracts(contracts).map(async (chunk) => {
      const input = {
        transportKeyPair,
        contractAddresses: chunk,
        startTimestamp,
        durationSeconds: durationDays * SECONDS_PER_DAY,
      };
      let typed;
      if (version === 2) {
        if (!relayer.createUnsignedUnifiedDecryptionPermitEip712) {
          throw new ConfigurationError("V2 permits unavailable.");
        }
        typed = await relayer.createUnsignedUnifiedDecryptionPermitEip712({
          ...input,
          signerAddress,
        });
      } else {
        typed = await relayer.createUnsignedLegacyDecryptionPermitEip712({
          ...input,
          ...(delegatorAddress && { delegatorAddress }),
        });
      }
      return { version, eip712: toJsonSafeEip712(Eip712Schema.parse(typed)), signerAddress };
    }),
  );
}
