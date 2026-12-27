import { MemoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet } from "@zama-fhe/sdk/chains";
import { createConfig } from "@zama-fhe/sdk/viem";
import { web } from "@zama-fhe/sdk/web";
import { type Address, createPublicClient, createWalletClient, http } from "viem";
import { bscTestnet as chain } from "viem/chains";

const account = "0x1111111111111111111111111111111111111111";
const contracts: Address[] = ["0x2222222222222222222222222222222222222222"];
const network = new URL("/wallet-rpc", location.origin).href;
const transport = http(network, { retryCount: 0 });
const walletClient = createWalletClient({ account, chain, transport });
const sdk = new ZamaSDK(
  createConfig({
    chains: [{ ...bscTestnet, network }],
    publicClient: createPublicClient({ chain, transport }),
    walletClient,
    storage: new MemoryStorage(),
    permitVersion: 2,
    runtime: { singleThread: true },
    relayers: { [chain.id]: web() },
    telemetry: false,
  }),
);

const actions = {
  async Register() {
    const prepared = await sdk.offline.preparePermit({ signer: account, contracts });
    const signature = await walletClient.request({
      method: "eth_signTypedData_v4",
      params: [account, JSON.stringify(prepared.eip712)],
    });
    await sdk.permits.registerPermit(prepared, signature);
    return "registered";
  },
  async Grant() {
    await sdk.permits.grantPermit(contracts);
    return "granted";
  },
  async Status() {
    return String(await sdk.permits.hasPermit(contracts));
  },
};

const result = document.createElement("output");
for (const [name, run] of Object.entries(actions)) {
  const button = document.createElement("button");
  button.textContent = name;
  button.onclick = async () => {
    result.textContent = "pending";
    try {
      result.textContent = await run();
    } catch (error) {
      result.textContent = error instanceof Error ? error.name : String(error);
    }
  };
  document.body.append(button);
}
document.body.append(result);
