import path from "node:path";
import type { JobStore } from "../shared/store";

export function profileDataDirectory(store: JobStore): string | null {
  const rows = store.sql("PRAGMA database_list").all() as {
    name: string;
    file: string;
  }[];
  const mainFile = rows.find((row) => row.name === "main")?.file;
  return mainFile ? path.dirname(mainFile) : null;
}
