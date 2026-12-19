# Image lightbox (gallery dialog per post)

Clicking an image attachment opens a full-screen dialog instead of a new tab. Inside it, ← / → (keys and buttons) move among the images of the same post and stop at the ends; Esc closes and focus returns to the clicked thumbnail. Opening, loading and navigating never shift layout.

Decided with the user: full-screen layout with side arrows, counter + close on top, filename + "open original" below; no wrap at the ends; a Provider supplies the navigable images.

## Structure

| Where | What |
| --- | --- |
| `packages/ui/src/image-gallery/state.ts` | Automaton: `GalleryState = closed \| open(index)`, events `opened(index) / moved(step) / closed`, pure `transition(state, event, count)` |
| `packages/ui/src/image-gallery/index.tsx` | `ImageGalleryProvider` (owns the state, renders the lightbox), `ImageGalleryTrigger` (react-aria `Button` that opens an image by id), `GalleryImage` type |
| `packages/ui/src/image-gallery/lightbox.tsx` | Presentational lightbox: `ModalOverlay` / `Modal` / `Dialog` named by the filename, counter, close, prev / next, stage, filename, original link |
| `packages/ui/src/image-gallery/styles.css.ts` | Grid frame `auto 1fr auto` rows × `auto 1fr auto` columns, stage, data-attribute end states |
| `apps/web/src/features/attachments/attachment-list` | Maps the post's image attachments to `GalleryImage`s, wraps the list in the provider, thumbnails become triggers |

`packages/ui` stays domain-free (it gets `GalleryImage`, not `Attachment`); `apps/web` does the mapping. Exported as the `./image-gallery` subpath (no barrel).

## No layout shift

- Every `<img>` carries `width` / `height` (thumbnail and dialog), so the browser reserves the aspect ratio before the bytes arrive.
- The dialog frame is a viewport-sized grid; the stage is the `1fr` cell, so its size depends on the viewport only, never on the image. The image is `max-width / max-height: 100%` inside it, `width / height: auto`, sized from its attributes. An image without known size fills the stage with `object-fit: contain`.
- Prev / next keep their grid column at the ends: they are disabled and `visibility: hidden`, not removed, so the frame does not move.
- Scroll lock comes from react-aria's `Modal` (`usePreventScroll`), which pads the page by the scrollbar width, so opening does not shift the page behind.

## Tasks (TDD)

1. `state.test.ts` (node, table): closed + opened(i) → open(i); open(i) + moved(+1) → open(i+1) until count-1, then stays; moved(-1) stops at 0; closed from any state; opened outside [0, count) stays closed; moved while closed stays closed. Red, then `state.ts`.
2. `image-gallery.browser.test.tsx` (Red first):
   - a trigger opens a dialog named by the filename; the counter reads `1 / 3`
   - ArrowRight / the Next button move to `2 / 3`; ArrowLeft / Previous move back
   - at the last image Next is disabled and ArrowRight does nothing; same for the first
   - Escape and the Close button close it; focus returns to the trigger that opened it
   - the dialog image has width / height attributes; the stage rect is the same before and after the image loads and after moving to the next image
   - the original link points at the image's href in a new tab
3. `lightbox.tsx` + `index.tsx` + `styles.css.ts`, `package.json` export, `exports.test.ts` stays green.
4. `apps/web` `attachment-list.test.tsx`: the image is a button named `Open image: <filename>` (no link to a new tab); a post's two images open the same gallery and only images (not videos / files) are in it. Then rewire `AttachmentList`.
5. `pnpm lint && pnpm typecheck && pnpm test` (plus the ui and web browser projects), PR.
