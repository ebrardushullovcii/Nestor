export {
  buildGenericExplicitFieldPatchGroupsFromDescriptors,
} from "./profile-field-edits/profile-field-patch-groups";
export {
  type PatchOperationName,
  type FieldDescriptor,
} from "./profile-field-edits/profile-field-values";

export {
  parseNullableText,
  parseRequiredText,
  parseNullableList,
  parseNullableBoolean,
  parseNullableInteger,
  parseSalaryCurrency,
  parseTailoringMode,
  parseApprovalMode,
  valuesMatch,
} from "./profile-field-edits/profile-field-values";

export {
  type ForeignCommandFamily,
  type CommandClause,
} from "./profile-field-edits/profile-command-spans";

export { segmentCommandClauses } from "./profile-field-edits/profile-command-clauses";
