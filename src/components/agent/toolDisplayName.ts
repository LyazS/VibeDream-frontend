import type { ToolCallView } from '@/core/agent/types'

export function toolDisplayName(
  { tool_name, args }: ToolCallView,
  t: (key: string, fallback: string) => string,
) {
  if (tool_name === 'run_js' && typeof args.description === 'string' && args.description.trim()) {
    return args.description
  }
  return t(`aiPanel.tools.${tool_name}`, tool_name)
}
