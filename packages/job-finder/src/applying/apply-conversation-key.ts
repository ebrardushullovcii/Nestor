export function applyingConversationKey(profile: { id: string }): string {
  return `applying:${profile.id}`;
}
