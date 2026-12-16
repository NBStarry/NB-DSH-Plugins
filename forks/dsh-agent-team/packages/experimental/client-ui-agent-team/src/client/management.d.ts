import type { ReactElement } from 'react'

export function PolicyConfig(props: { view: string; form?: unknown; t: (key: ManagementKey) => string }): ReactElement

export type ManagementKey =
  | 'save'
  | 'saving'
  | 'policySummary'
  | 'policyTogglesHeading'
  | 'policyPromptsHeading'
  | 'defaultTeamEnabled'
  | 'defaultTeamEnabledDesc'
  | 'unifiedBoardMessaging'
  | 'unifiedBoardMessagingDesc'
  | 'managementEnabled'
  | 'managementEnabledDesc'
  | 'managementDisabledNote'
  | 'policyMode'
  | 'coordinator'
  | 'balanced'
  | 'coordinatorPrompt'
  | 'balancedPrompt'
  | 'memberPrompt'
  | 'policyHint'
  | 'policyGuard'
  | 'policyReset'
  | 'policyDiscard'
  | 'policyUnavailable'
  | 'policyConflict'
  | 'policyFailed'
  | 'policySaved'

export const managementZh: Record<ManagementKey, string>
export const managementEn: Record<ManagementKey, string>
