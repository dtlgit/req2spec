import { AsyncLocalStorage } from "node:async_hooks";
import { AnalysisError } from "./models.js";

const policy = new AsyncLocalStorage<boolean>();
export function offlineMode() {
  const value = process.env.MCP_OFFLINE;
  if (value !== undefined && !["0", "1", "false", "true"].includes(value)) {
    throw new AnalysisError("INVALID_INPUT", "MCP_OFFLINE must be 1, 0, true or false");
  }
  return value === "1" || value === "true" || policy.getStore() === true;
}
export function requireNetwork() {
  if (offlineMode()) throw new AnalysisError("UNSUPPORTED_INPUT", "Network access is disabled by offline privacy policy");
}
export function withOffline<T>(offline: boolean, operation: () => T): T {
  return policy.run(offline || offlineMode(), operation);
}
