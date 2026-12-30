type PublicApiFieldPath = readonly string[];

type PublicApiFieldSelector = readonly PublicApiFieldPath[];

type PublicApiResponseAdapter = {
  itemsPath: PublicApiFieldPath | null;
  itemsShape?: "array" | "single";
  invalidPayloadMessage: string;
  fields: {
    sourceJobId: PublicApiFieldSelector;
    title: PublicApiFieldSelector;
    canonicalUrl: PublicApiFieldSelector;
    applicationUrl?: PublicApiFieldSelector;
    location?: PublicApiFieldSelector;
    description?: PublicApiFieldSelector;
    additionalDescription?: PublicApiFieldSelector;
    descriptionSections?: PublicApiFieldPath;
    postedAt?: PublicApiFieldSelector;
    updatedAt?: PublicApiFieldSelector;
    workplaceType?: PublicApiFieldSelector;
    employmentType?: PublicApiFieldSelector;
    department?: PublicApiFieldSelector;
    team?: PublicApiFieldSelector;
    company?: PublicApiFieldSelector;
  };
};

export type NormalizedPublicApiJobRecord = {
  sourceJobId: string | null;
  title: string | null;
  company: string | null;
  canonicalUrl: string | null;
  applicationUrl: string | null;
  location: string | null;
  description: string | null;
  workplaceType: string | null;
  postedAtValue: string | number | null;
  providerUpdatedAtValue: string | number | null;
  employmentType: string | null;
  department: string | null;
  team: string | null;
};

export const PUBLIC_API_RESPONSE_ADAPTERS = {
  greenhouse: {
    itemsPath: ["jobs"],
    invalidPayloadMessage: "Public provider API returned an invalid payload.",
    fields: {
      sourceJobId: [["id"]],
      title: [["title"]],
      canonicalUrl: [["absolute_url"]],
      applicationUrl: [["absolute_url"]],
      location: [["location", "name"]],
      description: [["content"]],
      postedAt: [["first_published"]],
      updatedAt: [["updated_at"]],
      company: [["company_name"], ["company", "name"]],
    },
  },
  lever: {
    itemsPath: null,
    invalidPayloadMessage: "Public provider API returned an invalid payload.",
    fields: {
      sourceJobId: [["id"]],
      title: [["text"]],
      canonicalUrl: [["hostedUrl"]],
      applicationUrl: [["applyUrl"], ["hostedUrl"]],
      location: [["categories", "location"]],
      description: [["descriptionPlain"], ["description"]],
      additionalDescription: [["additionalPlain"], ["additional"]],
      descriptionSections: ["lists"],
      postedAt: [["createdAt"]],
      workplaceType: [["workplaceType"]],
      employmentType: [["categories", "commitment"]],
      department: [["categories", "department"]],
      team: [["categories", "team"]],
      company: [["company"], ["company_name"]],
    },
  },
  ashby: {
    itemsPath: ["jobs"],
    invalidPayloadMessage: "Public provider API returned an invalid payload.",
    fields: {
      sourceJobId: [["id"]],
      title: [["title"]],
      canonicalUrl: [["jobUrl"]],
      applicationUrl: [["applyUrl"], ["jobUrl"]],
      location: [["location"]],
      description: [["descriptionPlain"], ["descriptionHtml"]],
      postedAt: [["publishedAt"]],
      workplaceType: [["workplaceType"]],
      employmentType: [["employmentType"]],
      department: [["department"]],
      team: [["team"]],
      company: [
        ["organizationName"],
        ["companyName"],
        ["company_name"],
        ["company", "name"],
      ],
    },
  },
  workday: {
    itemsPath: ["jobPostingInfo"],
    itemsShape: "single",
    invalidPayloadMessage: "Public provider API returned an invalid payload.",
    fields: {
      sourceJobId: [["jobReqId"]],
      title: [["title"]],
      canonicalUrl: [["externalUrl"]],
      applicationUrl: [["applyUrl"], ["externalUrl"]],
      location: [["location"]],
      description: [["jobDescription"]],
      postedAt: [["startDate"]],
      employmentType: [["timeType"]],
      company: [["companyName"], ["company", "name"]],
    },
  },
} satisfies Record<string, PublicApiResponseAdapter>;

function parseOptionalString(value: unknown): { value: string } | null {
  return typeof value === "string" ? { value } : null;
}

function parseNullableString(value: unknown): { value: string | null } | null {
  if (value == null) {
    return { value: null };
  }

  return typeof value === "string" ? { value } : null;
}

function parseNullableStringOrNumber(
  value: unknown,
): { value: string | number | null } | null {
  if (value == null) {
    return { value: null };
  }

  if (typeof value === "string") {
    return { value };
  }

  return typeof value === "number" && Number.isFinite(value) ? { value } : null;
}

function getValueAtPath(
  value: unknown,
  path: readonly string[] | null,
): unknown {
  if (path == null) {
    return value;
  }

  let current: unknown = value;
  for (const segment of path) {
    if (!current || typeof current !== "object") {
      return undefined;
    }

    current = (current as Record<string, unknown>)[segment];
  }

  return current;
}

function getFirstValueAtPaths(
  record: Record<string, unknown>,
  selectors: PublicApiFieldSelector | undefined,
): unknown {
  if (!selectors) {
    return undefined;
  }

  for (const path of selectors) {
    const value = getValueAtPath(record, path);
    if (value !== undefined) {
      return value;
    }
  }

  return undefined;
}

type ParsedPublicApiRecordArray = {
  records: Record<string, unknown>[];
  skippedMalformedCount: number;
};

/**
 * Parses the provider item collection one entry at a time: isolated malformed
 * records are skipped and counted so a single bad entry cannot hide an entire
 * board, while a wrong payload shape (or a payload where nothing usable
 * remains) still fails loudly. No partial-skip threshold is applied beyond
 * that; any number of usable records is worth returning.
 */
function parsePublicApiRecordArray(
  value: unknown,
  adapter: PublicApiResponseAdapter,
): ParsedPublicApiRecordArray {
  const itemsValue = getValueAtPath(value, adapter.itemsPath);
  if (itemsValue == null) {
    // A missing feed (for example a JSON error response) is not an empty list.
    throw new Error(adapter.invalidPayloadMessage);
  }

  if (adapter.itemsShape === "single") {
    if (
      !itemsValue ||
      typeof itemsValue !== "object" ||
      Array.isArray(itemsValue)
    ) {
      throw new Error(adapter.invalidPayloadMessage);
    }
    return {
      records: [itemsValue as Record<string, unknown>],
      skippedMalformedCount: 0,
    };
  }

  if (!Array.isArray(itemsValue)) {
    throw new Error(adapter.invalidPayloadMessage);
  }

  const records: Record<string, unknown>[] = [];
  let skippedMalformedCount = 0;
  for (const item of itemsValue) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skippedMalformedCount += 1;
      continue;
    }

    records.push(item as Record<string, unknown>);
  }

  if (records.length === 0 && skippedMalformedCount > 0) {
    throw new Error(adapter.invalidPayloadMessage);
  }

  return { records, skippedMalformedCount };
}

export function parsePublicApiJobRecords(
  value: unknown,
  adapter: PublicApiResponseAdapter,
): {
  records: NormalizedPublicApiJobRecord[];
  skippedMalformedCount: number;
} {
  const { records, skippedMalformedCount } = parsePublicApiRecordArray(
    value,
    adapter,
  );
  const topLevelCompany =
    value && typeof value === "object" && !Array.isArray(value)
      ? (parseNullableString(
          getFirstValueAtPaths(value as Record<string, unknown>, [
            ["organizationName"],
            ["companyName"],
            ["company_name"],
            ["company", "name"],
            ["organization", "name"],
          ]),
        )?.value ?? null)
      : null;

  return {
    records: records.map((record) => {
      const sourceJobIdValue = getFirstValueAtPaths(
        record,
        adapter.fields.sourceJobId,
      );
      const sourceJobId =
        typeof sourceJobIdValue === "string" ||
        typeof sourceJobIdValue === "number"
          ? String(sourceJobIdValue)
          : null;

      const descriptionParts = [
        parseNullableString(
          getFirstValueAtPaths(record, adapter.fields.description),
        )?.value ?? null,
        parseNullableString(
          getFirstValueAtPaths(record, adapter.fields.additionalDescription),
        )?.value ?? null,
        ...parsePublicApiDescriptionSections(
          getValueAtPath(record, adapter.fields.descriptionSections ?? null),
        ),
      ].filter((part): part is string => Boolean(part?.trim()));

      const recordCompany =
        parseNullableString(
          getFirstValueAtPaths(record, adapter.fields.company),
        )?.value ?? topLevelCompany;

      return {
        sourceJobId,
        title:
          parseOptionalString(
            getFirstValueAtPaths(record, adapter.fields.title),
          )?.value ?? null,
        company: recordCompany,
        canonicalUrl:
          parseOptionalString(
            getFirstValueAtPaths(record, adapter.fields.canonicalUrl),
          )?.value ?? null,
        applicationUrl:
          parseNullableString(
            getFirstValueAtPaths(record, adapter.fields.applicationUrl),
          )?.value ?? null,
        location:
          parseNullableString(
            getFirstValueAtPaths(record, adapter.fields.location),
          )?.value ?? null,
        description: descriptionParts.join("\n\n") || null,
        ...parseJobMetadata(record, adapter),
      };
    }),
    skippedMalformedCount,
  };
}

function parsePublicApiDescriptionSections(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") {
      return [];
    }

    const record = entry as Record<string, unknown>;
    const heading = typeof record.text === "string" ? record.text.trim() : "";
    const contentValue =
      typeof record.contentPlain === "string"
        ? record.contentPlain
        : typeof record.content === "string"
          ? record.content
          : "";
    const content = contentValue.trim();
    if (!heading && !content) {
      return [];
    }

    return [[heading, content].filter(Boolean).join("\n")];
  });
}

function parseJobMetadata(
  record: Record<string, unknown>,
  adapter: PublicApiResponseAdapter,
) {
  return {
    workplaceType:
      parseNullableString(
        getFirstValueAtPaths(record, adapter.fields.workplaceType),
      )?.value ?? null,
    postedAtValue:
      parseNullableStringOrNumber(
        getFirstValueAtPaths(record, adapter.fields.postedAt),
      )?.value ?? null,
    providerUpdatedAtValue:
      parseNullableStringOrNumber(
        getFirstValueAtPaths(record, adapter.fields.updatedAt),
      )?.value ?? null,
    employmentType:
      parseNullableString(
        getFirstValueAtPaths(record, adapter.fields.employmentType),
      )?.value ?? null,
    department:
      parseNullableString(
        getFirstValueAtPaths(record, adapter.fields.department),
      )?.value ?? null,
    team:
      parseNullableString(getFirstValueAtPaths(record, adapter.fields.team))
        ?.value ?? null,
  };
}
