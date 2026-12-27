import { hashTypedData, verifyHash, type PublicClient, type TypedDataDefinition } from "viem";
import type { ParseSignedDecryptionPermitReturnType } from "@fhevm/sdk/actions/chain";
import type { FhevmBaseClient } from "./types";
import { PermitCheckUnavailableError } from "../errors/credential";

function unavailable(cause?: unknown): never {
  throw new PermitCheckUnavailableError("ERC-1271 check unavailable.", { cause });
}

// The backend rejects invalid proofs but forwards transport failures to KMS.
// Observe its own ERC-1271 call so an inconclusive check cannot authorize local reuse.
export function createPermitVerifier(
  host: PublicClient,
  create: (client: PublicClient) => FhevmBaseClient,
) {
  function make() {
    let busy = false;
    let verified = false;
    const base = create({
      ...host,
      async call(args) {
        const result = await host.call(args);
        if (busy && args.data?.startsWith("0x1626ba7e")) {
          verified =
            result.data?.slice(0, 10).toLowerCase() === "0x1626ba7e" && result.data.length >= 66;
        }
        return result;
      },
    });
    async function check<T extends ParseSignedDecryptionPermitReturnType>(
      run: (client: FhevmBaseClient) => Promise<T>,
    ): Promise<T> {
      // Overlapping checks must not share observations or wait on a wallet prompt.
      if (busy) {
        return make().check(run);
      }
      busy = true;
      try {
        await base.init().catch(unavailable);
        const permit = await run(base);
        if (!verified && permit.version === 2) {
          const { signature, eip712 } = permit;
          const typed: TypedDataDefinition = eip712;
          if (
            signature.length !== 132 ||
            !(await verifyHash({
              hash: hashTypedData(typed),
              signature,
              address: eip712.message.userAddress,
            }).catch(() => false))
          ) {
            unavailable();
          }
        }
        return permit;
      } finally {
        verified = false;
        busy = false;
      }
    }
    return { base, check };
  }
  return make();
}
