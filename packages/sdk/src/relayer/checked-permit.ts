import {
  BaseError,
  encodeFunctionData,
  erc1271Abi,
  ExecutionRevertedError,
  hashTypedData,
  verifyHash,
  type TypedDataDefinition,
  type Hex,
  type PublicClient,
} from "viem";
import type { ParseSignedDecryptionPermitReturnType } from "@fhevm/sdk/actions/chain";
import { PermitCheckUnavailableError } from "../errors/credential";
import { ConfigurationError } from "../errors/relayer";

// The backend forwards inconclusive ERC-1271 checks to the KMS. Stored
// credentials need a definitive answer before we report or update coverage.
export async function checkedPermit<T extends ParseSignedDecryptionPermitReturnType>(
  client: Pick<PublicClient, "call">,
  permit: T,
): Promise<T> {
  if (permit.version !== 2) {
    return permit;
  }
  const { signature, eip712 } = permit;
  const { userAddress } = eip712.message;
  const typed: TypedDataDefinition = eip712;
  const hash = hashTypedData(typed);
  if (
    signature.length === 132 &&
    (await verifyHash({ hash, signature, address: userAddress }).catch(() => false))
  ) {
    return permit;
  }
  let data: Hex | undefined;
  try {
    ({ data } = await client.call({
      to: userAddress,
      data: encodeFunctionData({
        abi: erc1271Abi,
        functionName: "isValidSignature",
        args: [hash, signature],
      }),
      gas: 250000n,
    }));
  } catch (error) {
    if (!(error instanceof BaseError && error.walk((e) => e instanceof ExecutionRevertedError))) {
      throw new PermitCheckUnavailableError("ERC-1271 check unavailable.");
    }
  }
  if (!data || data.length < 66 || data.slice(0, 10).toLowerCase() !== "0x1626ba7e") {
    throw new ConfigurationError("Wallet rejected permit.");
  }
  return permit;
}
