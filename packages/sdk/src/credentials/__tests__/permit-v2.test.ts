import { expect, test, vi } from "../../test-fixtures";
import { TEST_PUBLIC_KEY } from "../../test-fixtures/constants";
import type { RelayerSDK } from "../../relayer/types";
import { PermitCheckUnavailableError } from "../../errors/credential";
import { ConfigurationError } from "../../errors/relayer";

const user = "0x2b2B2B2b2B2b2B2b2B2b2B2b2B2B2b2b2B2b2B2B";
const contract = "0x2222222222222222222222222222222222222222";
const signature = `0x${"ab".repeat(5484)}` as const;
const request = { signer: user, contracts: [contract] } as const;

function enableV2(relayer: RelayerSDK) {
  relayer.createUnsignedUnifiedDecryptionPermitEip712 = async (params) => ({
    domain: {
      name: "Decryption",
      version: "1",
      chainId: BigInt(relayer.chain.id),
      verifyingContract: relayer.chain.verifyingContractAddressDecryption,
    },
    primaryType: "UserDecryptRequestVerification",
    types: { UserDecryptRequestVerification: [] },
    message: {
      userAddress: params.signerAddress,
      publicKey: TEST_PUBLIC_KEY,
      allowedContracts: [...params.contractAddresses],
      startTimestamp: String(params.startTimestamp),
      durationSeconds: String(params.durationSeconds),
      extraData: "0x02",
    },
  });
}

test("V1 and V2 self permits coexist in the same storage and only cover their own contracts", async ({
  createCredentialService,
  relayer,
  signer,
}) => {
  enableV2(relayer);
  const legacy = createCredentialService();
  const unified = createCredentialService({ permitVersion: 2 });
  const v1 = await legacy.preparePermit(request);
  expect(v1.version).toBe(1);
  await legacy.batchRegisterPermits([
    { prepared: v1, signature: await signer.signTypedData(v1.eip712) },
  ]);
  expect(await unified.hasPermit([contract])).toBe(false);
  const prepared = await unified.preparePermit(request);
  expect(prepared.version).toBe(2);
  expect(prepared.eip712.message.durationSeconds).toBe("86400");
  await unified.batchRegisterPermits([
    { prepared: JSON.parse(JSON.stringify(prepared)), signature },
  ]);
  expect(await unified.hasPermit([contract])).toBe(true);
  expect(await unified.hasPermit([user])).toBe(false);
  await unified.revokePermits([contract]);
  expect(await legacy.hasPermit([contract])).toBe(true);
  expect(await unified.hasPermit([contract])).toBe(false);
});

test("V2 never signs legacy data when the configured relayer lacks unified support", async ({
  createCredentialService,
  relayer,
  signer,
}) => {
  const service = createCredentialService({ permitVersion: 2 });
  await expect(service.preparePermit(request)).rejects.toThrow(ConfigurationError);
  await expect(service.grantPermit([contract], { signer: user })).rejects.toThrow(
    ConfigurationError,
  );
  expect(relayer.signDecryptionPermit).not.toHaveBeenCalled();
  expect(signer.signTypedData).not.toHaveBeenCalled();
});

test("V2 rejects delegation, a different signed user, wildcard scope and version changes", async ({
  createCredentialService,
  relayer,
}) => {
  enableV2(relayer);
  const service = createCredentialService({ permitVersion: 2 });
  await expect(service.preparePermit({ ...request, delegator: contract })).rejects.toThrow(
    ConfigurationError,
  );
  const prepared = await service.preparePermit(request);
  const eip712 = prepared.eip712;
  for (const change of [
    { userAddress: contract },
    { allowedContracts: [] },
    { durationSeconds: "86399" },
  ]) {
    const altered = {
      ...prepared,
      eip712: { ...eip712, message: { ...eip712.message, ...change } },
    };
    await expect(service.batchRegisterPermits([{ prepared: altered, signature }])).rejects.toThrow(
      ConfigurationError,
    );
  }
  const delegated = { ...prepared, delegatorAddress: contract };
  await expect(service.batchRegisterPermits([{ prepared: delegated, signature }])).rejects.toThrow(
    ConfigurationError,
  );
  await expect(
    createCredentialService().batchRegisterPermits([{ prepared, signature }]),
  ).rejects.toThrow(ConfigurationError);
  expect(await service.hasPermit([contract])).toBe(false);
});

test("V2 records can share the same wallet signature without replacing each other", async ({
  createCredentialService,
  relayer,
}) => {
  enableV2(relayer);
  const service = createCredentialService({ permitVersion: 2 });
  const first = await service.preparePermit(request);
  const second = await service.preparePermit({ ...request, contracts: [user] });
  const reordered = {
    ...first,
    eip712: {
      ...first.eip712,
      message: { extraData: first.eip712.message.extraData, ...first.eip712.message },
    },
  };
  await service.batchRegisterPermits(
    [first, second, reordered].map((prepared) => ({ prepared, signature: "0x" as const })),
  );
  const grant = await service.grantPermit([contract, user], { signer: user });
  expect(grant.permissions).toHaveLength(2);
  expect(await service.hasPermit([contract, user])).toBe(true);
  await service.revokePermits([contract]);
  expect(await service.hasPermit([user])).toBe(true);
  await service.revokePermits();
  expect(await service.hasPermit([user])).toBe(false);
});

test("V2 rejects a future start or a different verifier on the same chain", async ({
  createCredentialService,
  relayer,
}) => {
  enableV2(relayer);
  const service = createCredentialService({ permitVersion: 2 });
  vi.useFakeTimers();
  try {
    const prepared = await service.preparePermit(request);
    const { eip712 } = prepared;
    for (const typed of [
      {
        ...eip712,
        message: {
          ...eip712.message,
          startTimestamp: String(Number(eip712.message.startTimestamp) + 1),
        },
      },
      { ...eip712, domain: { ...eip712.domain, verifyingContract: contract } },
    ]) {
      await expect(
        service.batchRegisterPermits([{ prepared: { ...prepared, eip712: typed }, signature }]),
      ).rejects.toThrow(ConfigurationError);
    }
    await service.batchRegisterPermits([{ prepared, signature }]);
    expect(await service.hasPermit([contract])).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("an unavailable check in a multi-permit scope preserves both records on retry", async ({
  createCredentialService,
  relayer,
  signer,
}) => {
  enableV2(relayer);
  const service = createCredentialService({ permitVersion: 2 });
  const first = await service.preparePermit(request);
  const second = await service.preparePermit({ ...request, contracts: [user] });
  await service.batchRegisterPermits([first, second].map((prepared) => ({ prepared, signature })));
  const unavailable = new PermitCheckUnavailableError("Wallet RPC timed out");
  vi.mocked(relayer.parseSignedDecryptionPermit).mockRejectedValueOnce(unavailable);
  await expect(service.grantPermit([contract, user], { signer: user })).rejects.toBe(unavailable);
  const grant = await service.grantPermit([contract, user], { signer: user });
  expect(grant.permissions).toHaveLength(2);
  expect(signer.signTypedData).not.toHaveBeenCalled();
});

test("a failing unified backend does not prompt for V1", async ({
  createCredentialService,
  relayer,
}) => {
  relayer.signUnifiedDecryptionPermit = vi.fn().mockRejectedValue(new Error("Unsupported host"));
  const service = createCredentialService({ permitVersion: 2 });
  await expect(service.grantPermit([contract], { signer: user })).rejects.toThrow();
  expect(relayer.signUnifiedDecryptionPermit).toHaveBeenCalledTimes(1);
  expect(relayer.signDecryptionPermit).not.toHaveBeenCalled();
});
