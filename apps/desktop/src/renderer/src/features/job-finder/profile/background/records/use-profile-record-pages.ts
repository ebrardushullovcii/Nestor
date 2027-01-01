import type { ProofBankProjectOption } from "../proof/profile-proof-provenance";
import { useMemo } from "react";
import type { ProfileRecordCollection } from "@nestor/contracts";
import {
  useProfileRecordPage,
  useProfileExperienceRecords,
  useProfileProjectChoices,
} from "../../workspace/use-stored-profile";
import { formatProofBankExperienceOptions } from "../../editing/profile-editor";
import { editorProfile } from "../../editing/drafts/profile-edits";
import type {
  StoredProfile,
  SavedProfileRecords,
} from "../../workspace/stored-profile-types";
import type { Dispatch, SetStateAction } from "react";

type ProfileRecordPage = ReturnType<typeof useProfileRecordPage>;

export type RecordPages = Record<ProfileRecordCollection, ProfileRecordPage>;

export function useProfileRecordPages(
  section: string,
  saved: SavedProfileRecords,
) {
  const experiences = useProfileRecordPage(
      "experiences",
      section === "experience",
    ),
    education = useProfileRecordPage("education", section === "background"),
    certifications = useProfileRecordPage(
      "certifications",
      section === "background",
    ),
    links = useProfileRecordPage("links", section === "background"),
    projects = useProfileRecordPage("projects", section === "background"),
    languages = useProfileRecordPage(
      "spokenLanguages",
      section === "background",
    ),
    proof = useProfileRecordPage("proofBank", section === "background");
  const loadedExperienceRecords = useProfileExperienceRecords(
    section === "background",
  );
  const loadedProjectChoices = useProfileProjectChoices(
    section === "background",
  );
  const experienceOptions = useMemo(() => {
    const byId = new Map(
      loadedExperienceRecords.map((record) => [record.id, record]),
    );
    for (const row of saved.upsert) {
      if (row.collection !== "experiences") continue;
      if (row.record.isDraft) {
        byId.delete(row.record.id);
        continue;
      }
      byId.set(row.record.id, row.record);
    }
    for (const row of saved.remove) {
      if (row.collection === "experiences") byId.delete(row.id);
    }
    return formatProofBankExperienceOptions([...byId.values()]);
  }, [loadedExperienceRecords, saved]);
  const projectOptions = useMemo<ProofBankProjectOption[]>(() => {
    const byId = new Map(
      loadedProjectChoices.map((choice) => [choice.value, choice]),
    );
    for (const row of saved.upsert) {
      if (row.collection !== "projects") continue;
      const label = row.record.name.trim() || row.record.id;
      byId.set(row.record.id, { value: row.record.id, label });
    }
    for (const row of saved.remove) {
      if (row.collection === "projects") byId.delete(row.id);
    }
    return [...byId.values()];
  }, [loadedProjectChoices, saved]);

  return {
    pagesByCollection: {
      experiences,
      education,
      certifications,
      links,
      projects,
      spokenLanguages: languages,
      proofBank: proof,
    } satisfies RecordPages,
    experienceOptions,
    projectOptions,
  };
}

export function useProfileRecordEditor(
  overview: StoredProfile["overview"],
  pages: RecordPages,
  {
    saved,
    setSaved,
  }: {
    saved: SavedProfileRecords;
    setSaved: Dispatch<SetStateAction<SavedProfileRecords>>;
  },
) {
  const {
    experiences,
    education,
    certifications,
    links,
    projects,
    spokenLanguages: languages,
    proofBank: proof,
  } = pages;
  function changePage(collection: ProfileRecordCollection, change: () => void) {
    setSaved((previous) => ({
      upsert: previous.upsert.filter((row) => row.collection !== collection),
      remove: previous.remove.filter((row) => row.collection !== collection),
    }));
    change();
  }
  const baseRecords = useMemo(
    () => ({
      experiences: experiences.rows,
      education: education.rows,
      certifications: certifications.rows,
      links: links.rows,
      projects: projects.rows,
      spokenLanguages: languages.rows,
      proofBank: proof.rows,
    }),
    [
      experiences.rows,
      education.rows,
      certifications.rows,
      links.rows,
      projects.rows,
      languages.rows,
      proof.rows,
    ],
  );
  const records = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(baseRecords).map(([kind, rows]) => {
          const byId = new Map(rows.map((row) => [row.record.id, row]));
          for (const row of saved.upsert)
            if (row.collection === kind) byId.set(row.record.id, row);
          for (const row of saved.remove)
            if (row.collection === kind) byId.delete(row.id);
          return [kind, [...byId.values()]];
        }),
      ) as typeof baseRecords,
    [baseRecords, saved],
  );
  const profile = useMemo(
    () => (overview ? editorProfile(overview, records) : null),
    [overview, records],
  );

  return { profile, records, changePage };
}

export type ProfileEditorRecords = ReturnType<
  typeof useProfileRecordEditor
>["records"];
