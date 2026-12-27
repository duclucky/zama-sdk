import { expect, test, type Page } from "@playwright/test";
import { openPermitWallet } from "../fixtures/permit-wallet";

async function run(page: Page, action: string, expected: string) {
  await page.getByRole("button", { name: action }).click();
  await expect(page.getByRole("status")).toHaveText(expected);
}

test(
  "an RPC outage preserves the V2 permit across status and grant",
  { tag: "@story:S-PERMIT-11" },
  async ({ page }) => {
    const state = await openPermitWallet(page, "0x1234");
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
      const state = await openPermitWallet(page, proof);
      await run(page, "Register", "registered");
      expect(state.proofs).toEqual([proof]);
      await run(page, "Status", "true");
      expect(state.proofs).toEqual([proof, proof]);
      expect(state.prompts).toBe(1);
    },
  );
}
