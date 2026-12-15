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
    editOfTurnId: z.string().uuid().optional(),
  })
  .strict()
  .transform(
    (control): ControlBody => ({
      kind: control.kind,
      ...(control.instructions ? { instructions: control.instructions } : {}),
      ...(control.editOfTurnId ? { editOfTurnId: control.editOfTurnId } : {}),
    }),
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
