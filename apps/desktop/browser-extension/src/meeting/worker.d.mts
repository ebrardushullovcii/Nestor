import type { JsonObject } from "../shared/protocol"
export function installMeetings(send: (id: string, payload: unknown) => boolean): void
export function meetingCommand(request: JsonObject): Promise<JsonObject>
export function stopMeeting(): void
export function meetingClick(tabId: number, url: string | undefined): boolean
