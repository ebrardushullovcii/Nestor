/** A response whose headers already tell us there is no finite body to await. */
export function hasUnboundedOrNoBody(
  status: number,
  contentType?: string,
): boolean {
  const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
  return (
    status === 101 ||
    status === 204 ||
    status === 205 ||
    status === 304 ||
    mediaType === "text/event-stream" ||
    mediaType === "multipart/x-mixed-replace"
  );
}
