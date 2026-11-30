import {
  type ControlBody,
  compactControlBodySchema,
  writeModeControlBodySchema,
} from "@meridian/contracts/threads";
import { z } from "zod";

const compactControlSchema = compactControlBodySchema
  .extend({
    instructions: z
      .string()
      .transform((value) => value.trim())
      .transform((value) => value || undefined)
      .optional(),
  })
  .strict()
  .transform(
    (control): ControlBody =>
      control.instructions
        ? { kind: control.kind, instructions: control.instructions }
        : { kind: control.kind },
  );

export const threadControlRequestSchema = z
  .object({
    id: z.string().uuid(),
    control: z.discriminatedUnion("kind", [
      compactControlSchema,
      writeModeControlBodySchema.strict(),
    ]),
  })
  .strict();
