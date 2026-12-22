import type { TextPiece } from '../lib/hidden-chars'

/** Text the user is asked to approve, with each hidden character shown as a marker (`⟨U+202E⟩`) where it sits
 *  (lib/hidden-chars.ts). The character itself stays in place, so copying the text copies what will really run; the
 *  marker is not selectable, so it is never copied with it. Its label names the character for a screen reader.
 *
 *  Each marker and its character sit in a bidi isolate. Left in the flow, a right-to-left override would still
 *  reorder everything after it, so the line would be drawn in the order it was written to fake and the next markers
 *  would read backwards (`⟨6602+U⟩`). Inside an isolate its effect ends where the span does, and the text is drawn in
 *  the order it runs. The isolate is an inline style, not a class, so a test can see it without a stylesheet. */
export function RevealedText({ pieces }: { pieces: TextPiece[] }) {
  return (
    <>
      {pieces.map((p, i) =>
        'text' in p ? (
          p.text
        ) : (
          <span key={i} style={{ unicodeBidi: 'isolate' }}>
            <span
              dir="ltr"
              role="img"
              aria-label={`hidden character: ${p.name}, ${p.code}`}
              title={`${p.name} (${p.code})`}
              className="mx-px select-none rounded-sm border border-[color:var(--warn)] px-0.5 text-[0.85em] text-[color:var(--warn)]"
            >
              ⟨{p.code}⟩
            </span>
            {p.hidden}
          </span>
        ),
      )}
    </>
  )
}
