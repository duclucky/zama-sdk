import { expect, test, type Page } from "@playwright/test";
import { bscTestnet } from "@zama-fhe/sdk/chains";
import {
  toHex,
  encodeAbiParameters,
  toFunctionSelector,
  decodeFunctionData,
  erc1271Abi,
  hashTypedData,
  type Hex,
} from "viem";

async function wallet(page: Page, proof: Hex) {
  const state = { offline: false, denied: false, prompts: 0, reads: 0, proofs: [] as Hex[] };
  const versions = new Map<string, string>([
    [bscTestnet.aclContractAddress, "ACL v0.5.0"],
    [bscTestnet.kmsContractAddress, "KMSVerifier v0.4.0"],
    [bscTestnet.inputVerifierContractAddress, "InputVerifier v0.4.0"],
    [bscTestnet.protocolConfigContractAddress, "ProtocolConfig v0.2.0"],
  ]);
  let digest: Hex | undefined;
  await page.route("**/wallet-rpc", async (route) => {
    const { id, method, params } = route.request().postDataJSON();
    const reply = (result: string) => route.fulfill({ json: { id, jsonrpc: "2.0", result } });
    if (method === "eth_chainId") return reply("0x61");
    if (method === "eth_signTypedData_v4") {
      state.prompts++;
      const typed = JSON.parse(params[1]);
      expect(typed.message.allowedContracts).toEqual([
        "0x2222222222222222222222222222222222222222",
      ]);
      digest = hashTypedData(typed);
      return reply(proof);
    }
    expect(method).toBe("eth_call");
    if (params[0].data === toFunctionSelector("getVersion()")) {
      const version = versions.get(params[0].to);
      if (!version) throw Error("Unknown protocol address");
      return reply(encodeAbiParameters([{ type: "string" }], [version]));
    }
    if (params[0].data === toFunctionSelector("getCurrentKmsContextAndEpoch()")) {
      return reply(
        encodeAbiParameters(
          [{ type: "uint256" }, { type: "uint256" }],
          [(7n << 248n) + 1n, (8n << 248n) + 1n],
        ),
      );
    }
    if (
      params[0].data.startsWith(
        toFunctionSelector("getContextSignersAndThresholdFromExtraData(bytes)"),
      )
    ) {
      return reply(
        encodeAbiParameters(
          [{ type: "address[]" }, { type: "uint256" }],
          [[1, 2, 3, 4].map((n) => toHex(n, { size: 20 })), 3n],
        ),
      );
    }
    expect(params[0].to, params[0].data.slice(0, 10)).toBe(
      "0x1111111111111111111111111111111111111111",
    );
    const { args } = decodeFunctionData({ abi: erc1271Abi, data: params[0].data });
    state.reads++;
    if (state.offline) {
      return route.fulfill({
        json: { id, jsonrpc: "2.0", error: { code: 4900, message: "RPC offline" } },
      });
    }
    state.proofs.push(args[1]);
    const accepted = !state.denied && args[0] === digest && args[1] === proof;
    return reply((accepted ? "0x1626ba7e" : "0xffffffff") + "00".repeat(28));
  });
  await page.goto("/permit-v2.html");
  return state;
}

async function run(page: Page, action: string, expected: string) {
  await page.getByRole("button", { name: action }).click();
  await expect(page.getByRole("status")).toHaveText(expected);
}

test(
  "an RPC outage preserves the V2 permit across status and grant",
  { tag: "@story:S-PERMIT-11" },
  async ({ page }) => {
    const state = await wallet(page, "0x1234");
    await run(page, "Grant", "granted");
    expect(state.reads).toBe(1);
    state.offline = true;
    await run(page, "Status", "PermitCheckUnavailableError");
    await run(page, "Grant", "PermitCheckUnavailableError");
    expect(state.prompts).toBe(1);
    state.offline = false;
    await run(page, "Status", "true");
    await run(page, "Grant", "granted");
    expect(state.prompts).toBe(1);
    expect(state.proofs).toEqual(["0x1234", "0x1234", "0x1234"]);
    state.denied = true;
    await run(page, "Status", "false");
    expect(state.prompts).toBe(1);
  },
);

for (const suffix of ["00", "01"]) {
  test(
    `V2 registration and status preserve a 65-byte proof ending in ${suffix}`,
    { tag: "@story:S-PERMIT-12" },
    async ({ page }) => {
      const proof = `0x${"ab".repeat(64)}${suffix}` as const;
      const state = await wallet(page, proof);
      await run(page, "Register", "registered");
      expect(state.proofs).toEqual([proof]);
      await run(page, "Status", "true");
      expect(state.proofs).toEqual([proof, proof]);
      expect(state.prompts).toBe(1);
    },
  );
}
