import { useAppI18n } from '@/core/composables/useI18n'

export function useMaskText() {
  const { t } = useAppI18n()
  return (key: string, args: Record<string, string | number> = {}) =>
    t('properties.segmentation.' + key, args)
}
