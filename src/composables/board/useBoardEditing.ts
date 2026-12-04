import { ref, nextTick, type Ref } from 'vue'
import { usePickerClickOutside } from '@/composables/usePickerClickOutside'
import { useDropdownPosition } from '@/composables/useDropdownPosition'
import { useDocStore } from '@/stores/doc'
import { getBody, combineText } from '@/lib/text-utils'
import type { Node } from '@/types'

/** Grow a textarea to fit its wrapped text. */
function autoSize(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  el.style.height = el.scrollHeight + 'px'
}

export function useBoardEditing(isDragging: Ref<boolean>, editingCardId: Ref<string | null>) {
  const store = useDocStore()

  const editInputRef = ref<HTMLTextAreaElement | null>(null)

  function onCardClick(node: Node) {
    if (isDragging.value) return
    store.selectNode(node.id)
  }

  function onCardDblClick(node: Node) {
    if (isDragging.value) return
    editingCardId.value = node.id
    nextTick(() => {
      const input = Array.isArray(editInputRef.value) ? editInputRef.value[0] : editInputRef.value
      if (input) {
        input.focus()
        const len = input.value.length
        input.setSelectionRange(len, len)
        autoSize(input)
      }
    })
  }

  function onCardInput(e: Event, node: Node) {
    const field = e.target as HTMLTextAreaElement
    // A title is one logical line: pasted line breaks become spaces
    const newTitle = field.value.replace(/\r?\n/g, ' ')
    if (newTitle !== field.value) field.value = newTitle
    autoSize(field)
    store.updateText(node.id, combineText(newTitle, getBody(node.text)))
  }

  function onCardEditBlur() {
    editingCardId.value = null
  }

  function onCardEditKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' || e.key === 'Enter') {
      editingCardId.value = null
      e.preventDefault()
    }
  }

  // Context menu
  const ctxMenu = ref<{ nodeId: string; x: number; y: number } | null>(null)
  const columnCtxMenu = ref<{ statusId: string; x: number; y: number } | null>(null)

  function onCardContextMenu(e: MouseEvent, node: Node) {
    e.preventDefault()
    e.stopPropagation()
    store.selectNode(node.id)
    ctxMenu.value = { nodeId: node.id, x: e.clientX, y: e.clientY }
    columnCtxMenu.value = null
  }

  function onColumnContextMenu(e: MouseEvent, statusId: string) {
    e.preventDefault()
    ctxMenu.value = null
    columnCtxMenu.value = { statusId, x: e.clientX, y: e.clientY }
  }

  function closeContextMenu() {
    ctxMenu.value = null
  }

  function closeColumnContextMenu() {
    columnCtxMenu.value = null
  }

  // Tag and date pickers
  const editingTagsCardId = ref<string | null>(null)
  const editingDateCardId = ref<string | null>(null)
  const tagPickerPos = useDropdownPosition({ dropHeight: 120, dropWidth: 220 })
  const datePickerPos = useDropdownPosition({ dropHeight: 120, dropWidth: 220 })

  function onTagsClick(e: Event, nodeId: string) {
    e.stopPropagation()
    editingTagsCardId.value = nodeId
    const card = (e.currentTarget as HTMLElement).closest('[data-card-id]') as HTMLElement | null
    // The card re-renders when the picker replaces its tag chips, so measure after that
    if (card) nextTick(() => tagPickerPos.update(card))
  }

  function onDateClick(e: MouseEvent, nodeId: string) {
    e.stopPropagation()
    editingDateCardId.value = nodeId
    const trigger = e.currentTarget as HTMLElement
    datePickerPos.update(trigger)
  }

  function onTagPickerClickOutside(e: MouseEvent) {
    const target = e.target as HTMLElement
    if (!target.closest('[data-tag-picker]')) {
      editingTagsCardId.value = null
    }
  }

  function onDatePickerClickOutside(e: MouseEvent) {
    const target = e.target as HTMLElement
    if (!target.closest('[data-date-picker]')) {
      editingDateCardId.value = null
    }
  }

  usePickerClickOutside(editingTagsCardId, onTagPickerClickOutside)
  usePickerClickOutside(editingDateCardId, onDatePickerClickOutside)

  return {
    editingCardId,
    editInputRef,
    onCardClick,
    onCardDblClick,
    onCardInput,
    onCardEditBlur,
    onCardEditKeydown,
    ctxMenu,
    columnCtxMenu,
    onCardContextMenu,
    onColumnContextMenu,
    closeContextMenu,
    closeColumnContextMenu,
    editingTagsCardId,
    editingDateCardId,
    datePickerPos: datePickerPos.style,
    tagPickerPos: tagPickerPos.style,
    onTagsClick,
    onDateClick,
  }
}
