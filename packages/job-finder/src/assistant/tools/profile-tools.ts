import { readProfileTool } from "./read-profile";
import { editProfileTool } from "./edit-profile";
import {
  finishProfileSetupTool,
  reviewImportSuggestionsTool,
} from "./profile-setup-tools";
import { undoChangeTool } from "./undo-profile-change";
import {
  listDocumentsTool,
  readDocumentTool,
  importResumeTool,
} from "./profile-document-tools";

export const profileTools = [
  readProfileTool,
  editProfileTool,
  finishProfileSetupTool,
  undoChangeTool,
  reviewImportSuggestionsTool,
];

export const fileTools = [
  listDocumentsTool,
  readDocumentTool,
  importResumeTool,
];
