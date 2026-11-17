import { z } from "zod";
import { errorBodySchema, ToolError } from "../errors.js";

export const echoInputSchema = z.strictObject({ message: z.string().max(16_384) });
export const echoOutputSchema = z.strictObject({
  message: z.string().optional(),
  error: errorBodySchema.optional(),
  traceId: z.string().uuid(),
}).refine(value => (value.message !== undefined) !== (value.error !== undefined), {
  message: "Exactly one of message/error is required",
});

export async function echo(input: unknown) {
  const result = echoInputSchema.safeParse(input);
  if (!result.success) throw new ToolError("INVALID_INPUT", "Expected message: string (maximum 16384 characters)");
  return { message: result.data.message };
}
