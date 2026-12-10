'use client';
import { useApi } from '@/lib/ui';
/** Whether an Anthropic key is set, so "(credits)" AI buttons are shown. */
export function useAiAvailable(): boolean {
  const { data } = useApi<any>('/settings/ai');
  return !!data?.key_configured;
}
