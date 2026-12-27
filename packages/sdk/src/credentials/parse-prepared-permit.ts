import { ConfigurationError } from "../errors/relayer";
import { parseSchema } from "../validation";
import { PreparedPermitSchema } from "./schemas";
import type { PreparedPermit } from "./types";

/**
 * Validates the permit shape before registration checks the signature and expiry.
 *
 * @throws if a V2 permit has `delegatorAddress` at the top level or in the signed message.
 *   {@link ConfigurationError}
 */
export function parsePreparedPermit(value: unknown): PreparedPermit {
  const permit = parseSchema(PreparedPermitSchema, value);
  if (
    permit.version === 2 &&
    ("delegatorAddress" in (value as object) || "delegatorAddress" in permit.eip712.message)
  ) {
    throw new ConfigurationError("V2 forbids delegation.");
  }
  return permit;
}
