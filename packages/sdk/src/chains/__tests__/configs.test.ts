import { describe, expect, test } from "vitest";
import { zeroAddress } from "viem";
import { chains } from "../configs";
import { assertKeyVerification, keyVerificationChain } from "../key-verification";
import { toFhevmChain } from "../to-fhevm-chain";

describe("chain presets", () => {
  test.each(Object.values(chains).map((chain) => [chain.id, chain] as const))(
    "preset %i is frozen",
    (_id, chain) => {
      expect(Object.isFrozen(chain)).toBe(true);
    },
  );

  test("the chains map is frozen", () => {
    expect(Object.isFrozen(chains)).toBe(true);
  });

  test.each(Object.values(chains).map((chain) => [chain.id, chain] as const))(
    "preset %i resolves a nonzero ProtocolConfig for host discovery",
    (_id, chain) => {
      expect(toFhevmChain(chain).fhevm.contracts.protocolConfig.address).not.toBe(zeroAddress);
    },
  );

  test.each(
    Object.values(chains)
      .filter((chain) => chain.relayerUrl !== "")
      .map((chain) => [chain.id, chain] as const),
  )("FHE preset %i names a KMSGeneration contract to verify keys against", (_id, chain) => {
    expect(() => assertKeyVerification(chain)).not.toThrow();
    const verifier = keyVerificationChain(chain) ?? chain;
    expect(toFhevmChain(verifier).fhevm.contracts.kmsGeneration?.address).toMatch(/^0x/);
  });
});
