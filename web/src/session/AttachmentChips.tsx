import { CheckIcon, CircleXIcon, CloseIcon } from '../ui/icons'
import { Spinner } from './Spinner'
import type { UploadItem } from './useAttachments'

// uploadWords names each chip's state for sighted readers, never a progress
// percentage: the endpoint reports none.
const uploadWords: Record<UploadItem['status'], string> = {
  pending: 'Queued',
  uploading: 'Uploading',
  done: 'Attached',
  failed: 'Failed',
}

// AttachmentChips renders the running batch's attachment chips.
export function AttachmentChips({
  uploads,
  onRemove,
}: {
  uploads: readonly UploadItem[]
  onRemove: (id: string) => void
}) {
  return (
    <ul className="composer-uploads" aria-label="Attachments">
      {uploads.map((item) => (
        <li key={item.id} className={`composer-upload ${item.status}`}>
          {/* the working glyph and the landed marks are decoration, the
              status word beside them carries the state */}
          <span className="composer-upload-icon" aria-hidden="true">
            {item.status === 'uploading' ? (
              <Spinner state="wait" />
            ) : item.status === 'done' ? (
              <CheckIcon size={14} />
            ) : item.status === 'failed' ? (
              <CircleXIcon size={14} />
            ) : null}
          </span>
          <span className="composer-upload-name" title={item.reference}>
            {item.name}
          </span>
          <span className="composer-upload-word">{uploadWords[item.status]}</span>
          {item.status === 'pending' && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => onRemove(item.id)}
              aria-label={`Remove ${item.name}`}
              title="Remove"
            >
              <CloseIcon size={14} />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}
