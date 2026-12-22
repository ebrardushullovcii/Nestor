import { useEffect, useState } from "react";

/** An address for a local picture, for as long as it is shown. */
export function useObjectUrl(source: Blob) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const next = URL.createObjectURL(source);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [source]);
  return url;
}
