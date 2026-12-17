import { useAppI18n } from '@/core/composables/useI18n'
export function useTrackingText() {
  const { t } = useAppI18n()
  return (key: string, args: Record<string, string | number> = {}) =>
    t('properties.tracking.' + key, args)
}
