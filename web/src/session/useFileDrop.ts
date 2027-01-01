import { useState } from 'react'
import type { DragEvent } from 'react'

interface FileDropOptions {
  // enabled is read at event time, so a drop decides with the state of that
  // instant rather than the last render
  enabled: () => boolean
  onDrop: (files: FileList) => void
}

// carriesFiles reports whether a drag payload holds files: session drags and
// text selections ride other types and keep their default handling.
function carriesFiles(ev: DragEvent): boolean {
  return Array.from(ev.dataTransfer.types).includes('Files')
}

// useFileDrop turns a surface into a file drop target. Only a payload carrying
// files claims a drop: a session drag belongs to its session surface's group
// drop, a text drag keeps the textarea's own insertion. A file drop is always
// cancelled whatever the surface's state, or the browser would open the file
// in the tab, and only lands while enabled holds. dragDepth counts enter and
// leave pairs, so moving over a child element never flickers the target off.
export function useFileDrop({ enabled, onDrop }: FileDropOptions) {
  const [dragDepth, setDragDepth] = useState(0)

  const dragEnterProps = {
    onDragEnter: (ev: DragEvent<HTMLElement>) => {
      if (carriesFiles(ev)) setDragDepth((depth) => depth + 1)
    },
  }

  const dragOverProps = {
    onDragOver: (ev: DragEvent<HTMLElement>) => {
      if (!carriesFiles(ev)) return
      ev.preventDefault() // an uncancelled dragover never delivers the drop
      ev.dataTransfer.dropEffect = 'copy'
    },
  }

  const dragLeaveProps = {
    onDragLeave: (ev: DragEvent<HTMLElement>) => {
      if (carriesFiles(ev)) setDragDepth((depth) => Math.max(0, depth - 1))
    },
  }

  const dropProps = {
    onDrop: (ev: DragEvent<HTMLElement>) => {
      if (!carriesFiles(ev)) return
      ev.preventDefault()
      setDragDepth(0)
      if (enabled()) onDrop(ev.dataTransfer.files)
    },
  }

  return { dragging: dragDepth > 0, dragEnterProps, dragOverProps, dragLeaveProps, dropProps }
}
