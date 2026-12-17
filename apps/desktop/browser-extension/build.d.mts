export interface CompanionBuildInfoFile {
  readonly buildId: string
  readonly extensionVersion: string
  readonly capabilities: string[]
}

export const COMPANION_CAPABILITIES: readonly string[]
export function computeCompanionBuildInfo(extensionRoot?: string): Promise<CompanionBuildInfoFile>
