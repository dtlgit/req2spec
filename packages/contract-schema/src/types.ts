export type { Contract, Field } from "./schema.js";
import type { z } from "zod";
import type { endpointSchema, evidenceSchema, roleSchema, sourceSchema, usageSchema } from "./schema.js";

export type Endpoint = z.infer<typeof endpointSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type Role = z.infer<typeof roleSchema>;
export type Source = z.infer<typeof sourceSchema>;
export type Usage = z.infer<typeof usageSchema>;
