import { z } from "zod";
import { NonEmptyStringSchema } from "../base";
import type { LiveImageInput } from "./attachments";

/** How long pictures sent to the AI stay on this computer after a call. */
export const LiveKeepPicturesSchema = z.enum(["never", "week", "call"]);
export type LiveKeepPictures = z.infer<typeof LiveKeepPicturesSchema>;
export const LIVE_PICTURE_DAYS = 7;

/** A picture saved with a call. Its bytes are a file of their own, read by id. */
export interface LiveCallPicture {
  readonly id: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly name: string;
  readonly mimeType: LiveImageInput["mimeType"];
  readonly byteSize: number;
  readonly createdAt: string;
  /** Stays after the other pictures go. */
  readonly kept: boolean;
  /** What it showed, in the AI's words. It outlives the picture. */
  readonly shows: string;
  /** The file is gone; only `shows` is left. */
  readonly gone: boolean;
}

export const LiveKeepPictureSchema = z.object({
  id: NonEmptyStringSchema,
  kept: z.boolean(),
});
export type LiveKeepPicture = z.infer<typeof LiveKeepPictureSchema>;

export interface LivePictureBridge {
  /** Null when the file is gone. */
  readPicture(id: string): Promise<LiveImageInput | null>;
  keepPicture(input: LiveKeepPicture): Promise<void>;
  deletePicture(id: string): Promise<void>;
  /** Asks where, and writes a copy there. */
  savePictureAs(id: string): Promise<void>;
  picturesUsed(): Promise<{ count: number; bytes: number }>;
  /** Every saved picture of every call, kept ones too. */
  deletePictures(): Promise<void>;
  openPictureFolder(): Promise<void>;
}
