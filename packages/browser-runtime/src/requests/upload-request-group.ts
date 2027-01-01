interface UploadLink {
  carriesFile: boolean;
  blocked: boolean;
  text: string;
  url: string;
  tokens: readonly string[];
}

/** Match direct uploads, presigned transfers and their registration requests
 * in request order. A draft save can mention a name before any upload. Its
 * response cannot describe the later transfer unless that transfer actually
 * used a key or address from the response. */
export function uploadRequestGroup<T extends UploadLink>(
  records: readonly T[],
  name: string,
  matches: (record: T) => boolean,
  mayLink: (record: T) => boolean,
) {
  const usesToken = (request: T, source: T) =>
    source.tokens.some(
      (token) => request.url.includes(token) || request.text.includes(token),
    );
  const carriers: T[] = [];
  const candidates: T[] = [];
  for (const record of records) {
    if (!record.carriesFile) {
      if (!record.blocked && name.length > 3 && record.text.includes(name)) {
        candidates.push(record);
      }
    } else if (
      matches(record) ||
      (mayLink(record) &&
        (candidates.some((source) => usesToken(record, source)) ||
          carriers.some((source) => usesToken(record, source))))
    ) {
      carriers.push(record);
    }
  }
  const first = carriers[0];
  const mentions = candidates.filter(
    (record) =>
      !first ||
      records.indexOf(record) > records.indexOf(first) ||
      carriers.some((carrier) => usesToken(carrier, record)),
  );
  const sources = new Set([...carriers, ...mentions]);
  const seen: T[] = [];
  const group = records.filter((record) => {
    if (sources.has(record)) {
      seen.push(record);
      return true;
    }
    return (
      !record.carriesFile && seen.some((source) => usesToken(record, source))
    );
  });
  return { carriers, mentions, group };
}
