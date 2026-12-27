import { ConfigurationError } from "../errors/relayer";
import { parseSchema } from "../validation";
import { PreparedPermitSchema } from "./schemas";
import type { PreparedPermit } from "./types";

/** Validates a prepared permit's shape; signature and expiry checks run during registration. */
export function parsePreparedPermit(value: unknown): PreparedPermit {
  const permit = parseSchema(PreparedPermitSchema, value);
  if (
    permit.version === 2 &&
    ("delegatorAddress" in (value as object) || "delegatorAddress" in permit.eip712.message)
  ) {
    throw new ConfigurationError("V2 supports direct self permits only.");
  }
  return permit;
}
