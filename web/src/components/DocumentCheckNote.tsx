import { useState } from 'react'
import { ml } from '../lib/resources'
import type { DocumentCheck } from '../lib/types'
import { AlertTriangleIcon } from './icons'

/**
 * What Automated Document Verification found on one uploaded file.
 *
 * ── It warns; it never blocks ──────────────────────────────────────────────
 *
 * The file is already on the filing when this renders. The applicant gets two
 * honest choices: replace it (the Remove beside the file, then upload again —
 * this note does not add a second way to do what that row already does), or
 * keep it. Keeping is recorded, so the officer can tell "flagged and kept"
 * from "flagged and never seen". Nothing here can stop a filing from going
 * forward: the model is wrong sometimes, and a real document must never be
 * held back by it.
 *
 * Amber, never red: red means stop (DESIGN.md), and this is not a stop. The
 * text says what was found, so the colour is never the only signal.
 *
 * `readOnly` is the officer's view: the same finding, plus whether the
 * applicant chose to keep the file, and no button.
 */
export function DocumentCheckNote({
  check,
  documentId,
  filename,
  readOnly = false,
}: {
  check: DocumentCheck | null | undefined
  documentId: number
  filename: string
  readOnly?: boolean
}) {
  const [keptAt, setKeptAt] = useState<string | null>(check?.kept_at ?? null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!check || check.status !== 'warn' || check.issues.length === 0) return null

  async function keep() {
    // aria-disabled does not stop a click the way `disabled` would, so the
    // second press while the first is saving is refused here.
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      const doc = await ml.keepDocument(documentId)
      setKeptAt(doc.document_check?.kept_at ?? new Date().toISOString())
    } catch {
      setError('Could not save that. Try again.')
    } finally {
      setSaving(false)
    }
  }

  if (readOnly) {
    return (
      <p className="mt-1 flex items-start gap-1.5 text-xs text-s-orange-ink">
        <AlertTriangleIcon size={14} className="mt-px shrink-0" aria-hidden="true" />
        <span>
          Automatic check: {check.issues.map((i) => issueSummary(i.code)).join('; ')}.{' '}
          {keptAt ? 'The applicant saw this and kept the file.' : 'The applicant has not responded to it.'}
        </span>
      </p>
    )
  }

  if (keptAt) {
    return (
      <p className="mt-1.5 text-xs text-ink-secondary">
        You kept this file. The office will see the note about it.
      </p>
    )
  }

  return (
    <div role="status" className="mt-2 rounded-md bg-s-orange-tint px-3 py-2.5 text-sm text-s-orange-ink">
      <p className="flex items-start gap-2">
        <AlertTriangleIcon size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>
          {check.issues.map((issue) => (
            <span key={issue.code} className="block">
              {issue.message}
            </span>
          ))}
          <span className="mt-1 block text-xs text-ink-secondary">
            To replace it, remove it and upload another. If it is the right file, you can keep it.
          </span>
        </span>
      </p>
      <div className="mt-2 flex items-center gap-3 pl-6">
        <button
          type="button"
          onClick={() => void keep()}
          aria-disabled={saving}
          aria-label={`Keep ${filename} anyway`}
          className="rounded-md border border-s-orange-ink px-2.5 py-1 text-xs font-semibold text-s-orange-ink hover:bg-white/60 aria-disabled:opacity-60"
        >
          {saving ? 'Saving…' : 'Keep this file'}
        </button>
        {error && <span className="text-xs text-s-red">{error}</span>}
      </div>
    </div>
  )
}

/**
 * The officer's short form of each issue. A switch, not a two-way ternary:
 * when `no_text` arrived, the ternary's "anything else" branch would have told
 * the officer a blank picture "may not be the document asked for", which is
 * a different finding from the one the applicant was shown.
 */
function issueSummary(code: DocumentCheck['issues'][number]['code']): string {
  switch (code) {
    case 'unreadable':
      return 'may be hard to read'
    case 'no_text':
      return 'no text found'
    case 'wrong_document':
      return 'may not be the document asked for'
  }
}

export default DocumentCheckNote
