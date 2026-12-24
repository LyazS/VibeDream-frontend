import { computed, shallowRef } from 'vue'
import type { Drawing, Stroke } from './ink'
import type { Note } from './location'

/** 已完成的笔画与注释不可变。历史记录只共享引用，永远不复制底图或写入工程。 */
export function createDoodleHistory() {
  const drawing = shallowRef<Drawing>({ strokes: [], notes: [] })
  const undo = shallowRef<Drawing[]>([])
  const redo = shallowRef<Drawing[]>([])
  function commit(next: Drawing) {
    undo.value = [...undo.value, drawing.value]
    drawing.value = next
    redo.value = []
  }

  function step(back: boolean) {
    const from = back ? undo : redo
    const to = back ? redo : undo
    const next = from.value.at(-1)
    if (!next) return
    to.value = [...to.value, drawing.value]
    drawing.value = next
    from.value = from.value.slice(0, -1)
  }

  function updateNote(note: Note, remove = false) {
    const notes = drawing.value.notes.filter((item) => item.id !== note.id)
    if (!remove) notes.push(note)
    commit({ ...drawing.value, notes: notes.sort((a, b) => a.id - b.id) })
  }

  return {
    drawing,
    canUndo: computed(() => !!undo.value.length),
    canRedo: computed(() => !!redo.value.length),
    hasContent: computed(() => !!(drawing.value.notes.length || drawing.value.strokes.length)),
    nextId: () => (drawing.value.notes.at(-1)?.id ?? 0) + 1,
    addStroke: (stroke: Stroke) =>
      commit({ ...drawing.value, strokes: [...drawing.value.strokes, stroke] }),
    updateNote,
    step,
    clear: () => commit({ strokes: [], notes: [] }),
  }
}
export type DoodleHistory = ReturnType<typeof createDoodleHistory>
