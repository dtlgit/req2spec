import { randomUUID } from "node:crypto";

export type LogSink = (line: string) => void;
export type Logger = ReturnType<typeof createLogger>;

export function createLogger(sink: LogSink = line => { process.stderr.write(`${line}\n`); }) {
  function log(level: "info" | "error", event: string, traceId: string, details: Record<string, unknown> = {}) {
    // Never log tool arguments or document contents.
    sink(JSON.stringify({ ...details, timestamp: new Date().toISOString(), level, event, traceId }));
  }
  return {
    info: (event: string, traceId: string, details?: Record<string, unknown>) => log("info", event, traceId, details),
    error: (event: string, traceId: string, details?: Record<string, unknown>) => log("error", event, traceId, details),
  };
}

export const newTraceId = () => randomUUID();
