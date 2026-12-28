import { z } from "zod";
import { NonEmptyStringSchema } from "../base";

export const LIVE_IMAGE_MAX_BYTES = 12 * 1024 * 1024;

/** What a turn keeps about an image. The picture itself can be saved beside it (`pictures.ts`). */
export const LiveAttachmentSchema = z.object({
  kind: z.enum(["screenshot", "image"]),
  name: NonEmptyStringSchema,
  mimeType: NonEmptyStringSchema,
  byteSize: z.number().int().positive(),
});

/** Longer than most documents; the rest would only make answers slower. */
export const LIVE_FILE_TEXT_LIMIT = 100_000;

/** The words of a file the person attached. The file itself is never kept. */
export const LiveFileSchema = z.object({
  name: z.string().trim().min(1).max(255),
  text: z.string().min(1).max(LIVE_FILE_TEXT_LIMIT),
  /** It is longer than that, and this is its beginning. */
  cut: z.boolean().optional(),
});
export type LiveFile = z.infer<typeof LiveFileSchema>;

const BytesSchema = z.custom<Uint8Array>(
  (value) => value instanceof Uint8Array,
  "Expected bytes.",
);

export const LiveImageInputSchema = z.object({
  name: z.string().trim().min(1).max(255),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  /** The camera could only capture the whole display. Show this in both drafts. */
  wholeDisplay: z.literal(true).optional(),
  // The turn that keeps it can't be read back without a size.
  bytes: BytesSchema.refine(
    ({ byteLength }) => byteLength > 0 && byteLength <= LIVE_IMAGE_MAX_BYTES,
  ),
});
export type LiveImageInput = z.infer<typeof LiveImageInputSchema>;

/** A file whose words are wanted. The windows can't read a PDF or a Word file themselves. */
export const LiveFileInputSchema = z.object({
  name: z.string().trim().min(1).max(255),
  bytes: BytesSchema.refine(
    (bytes) => bytes.byteLength <= LIVE_IMAGE_MAX_BYTES,
  ),
});
export type LiveFileInput = z.infer<typeof LiveFileInputSchema>;
