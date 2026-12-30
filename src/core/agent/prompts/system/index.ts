import type { Authorize } from '../../ptc/shared/protocol'
import core from './core.txt?raw'
import editing from './editing.txt?raw'
import skills from './skills.txt?raw'
import visualAnalysis from './visualAnalysis.txt?raw'
import execution from './execution.txt?raw'
import { visionHint } from './visionHint'

// 片段之间只保留一个换行，避免文件末尾换行和平台差异进入模型请求。
const rules = [core, editing, skills, visualAnalysis, execution]
  .map((text) => text.replace(/\r\n?/g, '\n').trimEnd())
  .join('\n')

export function buildSystemPrompt(allow: Authorize) {
  const hint = visionHint(allow)
  return hint ? rules + '\n' + hint : rules
}
