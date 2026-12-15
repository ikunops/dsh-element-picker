# Sidebar browser element picker

Front-end work on a page already open in the sidebar browser usually starts with
naming the element you mean. This plugin turns one click into that naming.

## Install

This is a DeepSeek Harness Desktop plugin — it is not an npm package, so put the
folder in the profile by path. It targets DSH `^0.3.0-rc.1` (declared in
`engines.dsh`). In `~/.dsh/profiles/desktop`:

1. Clone this repo somewhere, for example `C:/src/dsh-element-picker`.
2. Add it to `dependencies` in that profile's `package.json`:
   `"dsh-element-picker": "link:C:/src/dsh-element-picker"`
3. Add `"dsh-element-picker"` to `dsh.profile.bundles` in the same file.
4. Run `pnpm install` in the profile folder, then restart DSH.

## Use

1. Open a page in the right sidebar **Browser** tab.
2. Click **Pick element** under the composer. In a New Session (before the
   first message is sent) the composer dock is not shown, so the button sits
   in the New Session row above the composer instead — the same button.
3. Click the element in the page. It is added to the draft as a quote chip, and
   the picker stays armed, so you can add several elements.
4. Press `Esc`, or click **Pick element** again, to stop.

The draft is not sent; edit around the quotes and send when ready.

When the sidebar is widened and the composer dock runs short of room, the
picker button keeps its icon and shortens its label with an ellipsis, just like
the two statistics pills beside it — the text never stacks vertically.

**Alt+click** reaches the next layer down at the cursor. Pages that stack a
bitmap or a transparent overlay over real markup show only the top layer to a
normal click.

The hint is offered only where it does something. Every element sits inside some
wrapper, so the label does not advertise Alt for a plain parent container — it
would appear on every label on every page and teach nothing. When a real second
layer is stacked at the point (a bitmap, a transparent overlay, a
`pointer-events: none` label), the label says so and names the shortcut. The key
keeps working either way; only the prompt is withheld.

If the point is a drawing the page hid from hit testing, the label reads
`canvas` — a plain click there gives the canvas and its painted text, and an
Alt+click walks out through the layers over it.

## The overlay that swallows the whole page

The first thing anyone tries on a dashboard — click the number you want to
change — is also the thing that used to fail worst. A dashboard lays its
readouts over the drawing with `pointer-events: none` so that dragging reaches
the canvas underneath, and hit testing honours that: it skips every label and
reports the stage frame, so *every point on the screen resolved to one
container*. The whole page looked like a single element.

Two rules fix it, and both are about seeing what the eye sees:

- **Text is found by the caret, not by the hit test.** `caretPositionFromPoint`
  ignores `pointer-events` entirely — it answers "where is text", not "what is
  clickable" — so it lands on the label under the pointer even when the browser
  refuses to route a click to it. It is also one call against the whole tree,
  cheap enough to run on every mouse move. The caret only says where to look,
  though: it returns the *nearest* text, so pointing at the gap between two
  chips gets the chip beside it. The answer is therefore settled by boxes — the
  smallest element that owns text and actually contains the point — searched in
  the caret's neighbourhood. A label is preferred over the hit stack only when
  every step up to the nearest hit node switches `pointer-events` off, i.e. only
  when the page deliberately hid it; a normally clickable label was already
  reachable and the hit test has the better answer.
- **A hidden drawing is put back for one hit test.** A page hides its backdrop
  canvas the same way, so a click on the picture never reached the canvas at
  all, and the painted-text recovery could never fire on these pages. Each
  candidate canvas is given `pointer-events: auto` for a single
  `elementsFromPoint`, then restored in the same task — nothing is dispatched or
  repainted in between. What sits ahead of it in that stack decides the answer:
  anything that *fills* its box with paint covers the drawing, while a
  transparent frame does not — which is why a full-screen canvas behind a
  `section` that exists only to hold a HUD is still what a person is aiming at.

## Pages that are one big drawing

A `<canvas>` is a single bitmap: no matter what it draws, the DOM has one node
there. Dashboards, charts, and 3D scenes are all like this, so a plain DOM
picker on such a page can only ever pick the canvas — which is what makes it
feel like "only one element can be selected".

Three things make those pages pickable:

- **Shadow roots are entered.** A page that mounts its screen in a shadow root
  retargets every event to the host, so a document-level hit test sees one
  `<div>` covering the whole viewport. The picker hit-tests through each open
  root instead and picks the innermost node, and writes the selector as
  `div#host-screen >> canvas#scene`.
- **The painted text at the point is recorded.** While picking, `fillText` is
  wrapped to remember the device-space position of every string each 2D canvas
  draws; the proxy is restored when picking ends and never changes what is
  rendered. A pick on a canvas then carries the location on it and the labels
  drawn nearest the click, so the model can find the drawing code behind that
  number or bar rather than guessing at a picture.
- **GPU-drawn canvases are named from what is laid over them.** A WebGL/three.js
  scene is painted by the GPU, so `fillText` never sees a single string and the
  canvas would come back anonymous. Its labels are usually still real DOM text
  placed over the canvas with `pointer-events: none`: unreachable by hit testing,
  but present with a real box. The picker scans every open root at the click
  point and reports the text whose box contains it (`text over it`), or, for the
  empty space between labelled nodes, the nearest captions (`labels nearby`).
  The canvas's own `aria-label`/`title` is carried as well, which is the drawing's
  only self-description. Such labels are also *pickable in their own right* —
  clicking one gives that readout's own selector, which is usually what a
  front-end change actually needs to edit.
- **Alt+click descends.** When a canvas or overlay sits over the real card, the
  click reaches the card underneath, and the record names it — as a layer under
  it, or, when the next node is merely the box the element already sits in, as
  its outer container.
- **A `pointer-events: none` overlay no longer collapses the page.** See the
  section above: the label under the pointer wins, and the canvas behind a
  transparent frame is still reachable.

What none of this can do: a canvas exposes no per-shape DOM, so there is no
selector for "the third bar". Picking a bar point gives its coordinates and the
text near it — enough to find the source, not enough to address the shape. A
WebGL scene whose geometry is *not* accompanied by DOM labels is the worst case:
the pick can only name the canvas, the percentage on it, and its `aria-label`.
Recovering a sprite's own text would need three.js hooks installed before the
page builds its scene, which the picker (injected when picking starts) is too
late for.

### When the labels are there but switched off

A responsive screen rearranges itself for the viewport it is given, and the usual
way is `display: none` on the whole label layer: the drawing stays, its captions
leave layout, and a pick can only name the bitmap. The sidebar's default width is
narrow enough to trigger that on a wide dashboard — measured on one such page, a
760×736 sidebar had 352 of its labels switched off and painted no caption at the
click point, while the same page at 1600×900 reported `A05 · DATA_OPS` and
`A08 · DEPLOY` right away.

That case now says so instead of looking broken: when a canvas pick finds no
label at all and the page keeps a caption layer switched off next to that canvas,
the record carries `隐藏标签 352 · …` / `labels hidden 352 · …` and names the
width as the cause. The fix is the window, not the picker — widen the sidebar
(around 800px was enough on the page tested) and pick again.

## What each pick records

The record exists for one purpose: let the model know exactly which piece of the
page is meant. So it is short — five lines for a typical element:

````
页面元素 `section#orders > div.card:nth-of-type(2) > button#save.btn` · 120×36 @ (320,480) · https://example.com/orders
css background-color: rgb(36, 123, 191) · padding: 8px 16px · border-radius: 6px · font-size: 14px
```html
<button id="save" class="btn" type="button">Save changes</button>
```
````

- **The identity line** carries the CSS selector, the box size and viewport
  position, and the page address. The selector is verified against the live DOM
  and keeps prepending ancestors until it matches that element and nothing else,
  so a page with duplicate ids still yields a usable selector.
- **The styles line** lists only the properties that distinguish the element, in
  the order a person would describe it: paint, border, typography, spacing,
  layout, effects. It drops `width`/`height` (already in the identity line) and
  computed defaults — `display: block`, `position: static`, `opacity: 1`,
  `font-weight: 400`, `border: 0px none`, all-zero spacing, a transparent
  background — because those are what the browser applies when the page says
  nothing. At most eight pairs.
- **The markup block** is fenced, so the model sees the node it will edit. Visible
  text is shown separately only when the markup does not already contain it, which
  is the case for icon-only or wrapper elements.
- **The painted-text line** appears only for a canvas pick, and only when that
  canvas draws text near the click. It lists at most four strings, nearest first.
- **The drawing line** carries a canvas's `aria-label` or `title`; **text over
  it** lists the DOM labels whose box covers the click; **labels nearby** lists
  the closest ones (at most three, within 160px) when nothing covers it.
- **The hidden-labels line** appears only when a canvas pick found no label at
  all and the page keeps a caption layer switched off beside that canvas: it
  counts them and names the width as the cause. See the section above.
- **The second-layer line** appears when there is a node below the pick, and says
  which of the two things it is: `外层容器` / `outer container` when it is the box
  the element already sits in, `被遮挡的下层` / `layer under it` when it is a
  separate layer stacked at the same pixel. Naming a wrapper as "under" is what
  made the record read wrong, so the two are never merged.

The composer shows a one-line chip. The sent message carries the record as a
quote, so the model reads the element exactly where it belongs in your
instruction.

## Limits

- **Desktop only.** In a `dsh web` page the sidebar browser is a sandboxed
  cross-origin iframe. No plugin can read its DOM, so the button stays disabled.
- **A narrow sidebar can hide a page's labels.** A responsive page may switch its
  caption layer off at that width; the pick then names the canvas and says
  `隐藏标签 N` / `labels hidden N`. Widen the sidebar and pick again.
- The picker runs inside the page you are browsing. It suppresses the picked
  element's default action, but a page's own capture handler can still act.
- The record is a snapshot; it does not follow later page changes. Ancestors,
  XPath, and per-property style dumps were dropped on purpose: they cost lines and
  added nothing to identifying the element.
- The markup is truncated at 600 characters, ending in `…`.
- Picking stops on navigation, when the element cannot be described, or when the
  draft refuses an insert because a submission is in flight.

## License

Dual-licensed, pick one:

- **AGPL-3.0-only** — free, if you keep the source open, including when you serve
  a modified version over a network. Full text in [`LICENSE`](LICENSE).
- **Commercial license** — paid, if you want to keep your changes closed. See
  [`COMMERCIAL.md`](COMMERCIAL.md).

Commercial-license contact: **308492886@qq.com**, or open an issue titled
`commercial license` in this repository.

Copyright (c) 2026 ikunops.
