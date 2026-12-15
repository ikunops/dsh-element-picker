window.__ModuleLoader__.load({
  id: 'dsh-element-picker',
  factory(require) {
    const React = require('react')

    const NS = 'elementPicker'
    // The Desktop shell's own preload identifies sidebar browser guests with this
    // attribute; it is the only stable handle a plugin has on a guest document.
    const WEBVIEW_SELECTOR = 'webview[data-sidebar-browser-frame]'
    const PICK_TIMEOUT_MS = 180000
    const STYLE_ID = 'dsh-element-picker-styles'

    const en = {
      button: 'Pick element',
      buttonArmed: 'Picking…',
      hintArmed: 'Click an element in the sidebar browser. When a second layer sits at the point, Alt+click reaches it. Esc stops picking.',
      noBrowser: 'Open a page in the sidebar browser first.',
      composerBusy: 'The draft is not editable right now.',
      failed: 'That element could not be read.',
      quoteLabel: 'Element',
      modelTitle: 'Element',
      modelText: 'text',
      modelLabel: 'drawing',
      modelPainted: 'painted',
      modelOverlay: 'text over it',
      modelNear: 'labels nearby',
      modelLabelsHidden: 'labels hidden',
      modelLabelsHiddenHint: 'the page switched its text labels off at this width — widen the sidebar (about 800px was enough here) and pick again',
      modelBelowOuter: 'outer container',
      modelBelowLayer: 'layer under it',
      modelSize: 'size',
      modelStyles: 'css',
      deeper: 'Alt+click for the layer under it',
    }

    const zh = {
      button: '选取元素',
      buttonArmed: '选取中…',
      hintArmed: '点击右侧浏览器中的元素；标签上带“Alt”提示时，说明这一点还压着另一层，按住 Alt 再点即可选它；按 Esc 结束选取。',
      noBrowser: '请先在右侧浏览器中打开一个页面。',
      composerBusy: '输入框当前不可编辑。',
      failed: '无法读取该元素。',
      quoteLabel: '页面元素',
      modelTitle: '页面元素',
      modelText: '文本',
      modelLabel: '图示',
      modelPainted: '绘制文本',
      modelOverlay: '其上文字',
      modelNear: '附近标签',
      modelLabelsHidden: '隐藏标签',
      modelLabelsHiddenHint: '页面在当前宽度下把文字标签层关掉了——把侧栏拉宽（这里 800px 就够）再选一次，标签就会回来',
      modelBelowOuter: '外层容器',
      modelBelowLayer: '被遮挡的下层',
      modelSize: '尺寸',
      modelStyles: 'css',
      deeper: 'Alt+点击选下层',
    }

    let translate = key => key

    function createStore(initial) {
      let state = initial
      const listeners = new Set()
      const store = {
        get: () => state,
        set(patch) {
          const next = { ...state, ...patch }
          let changed = false
          for (const key of Object.keys(patch)) {
            if (state[key] !== next[key]) {
              changed = true
              break
            }
          }
          if (!changed) return
          state = next
          for (const listener of [...listeners]) {
            try {
              listener()
            } catch (error) {
              console.error('[element-picker] listener failed', error)
            }
          }
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      }
      return store
    }

    const store = createStore({ armed: false, notice: null, browserReady: false })
    const session = { controller: undefined }

    function visibleWebviews() {
      const found = []
      for (const element of document.querySelectorAll(WEBVIEW_SELECTOR)) {
        if (!element.isConnected) continue
        let rect
        try {
          rect = element.getBoundingClientRect()
        } catch {
          continue
        }
        // Desktop keeps a guest mounted while its tab is hidden, so a mounted
        // element is not proof that the user can see or click it.
        if (rect.width < 8 || rect.height < 8) continue
        if (typeof element.checkVisibility === 'function' && !element.checkVisibility()) continue
        found.push(element)
      }
      return found
    }

    /**
     * Guest document picker. Serialized with `toString()` and evaluated inside
     * the sidebar browser guest, so it must not close over anything here.
     */
    function pickerMain(options) {
      const KEY = '__dshElementPicker__'
      const previous = window[KEY]
      if (previous !== undefined && typeof previous.dispose === 'function') {
        try {
          previous.dispose()
        } catch (error) {
          void error
        }
      }

      function selectorFor(element) {
        const parts = []
        let node = element
        let guard = 0
        while (node !== null && node.nodeType === 1 && guard < 8) {
          guard += 1
          let part = node.tagName.toLowerCase()
          if (node.id !== '') {
            parts.unshift(part + '#' + (window.CSS.escape ? window.CSS.escape(node.id) : node.id))
            break
          }
          const classes = []
          for (const name of node.classList) {
            if (/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(name) && classes.length < 3) classes.push(name)
          }
          if (classes.length > 0) {
            part += '.' + classes.map(name => (window.CSS.escape ? window.CSS.escape(name) : name)).join('.')
          }
          const parent = node.parentElement
          if (parent !== null) {
            const siblings = []
            for (const sibling of parent.children) {
              if (sibling.tagName === node.tagName) siblings.push(sibling)
            }
            if (siblings.length > 1) part += ':nth-of-type(' + String(siblings.indexOf(node) + 1) + ')'
          }
          parts.unshift(part)
          node = node.parentElement
        }
        return parts.join(' > ')
      }

      /**
       * A page can split itself into shadow roots, and an id or class inside one
       * is invisible to `document.querySelector`. Everything that resolves a
       * selector therefore runs against the node's own root, not the document.
       */
      function rootOf(node) {
        const root = node.getRootNode ? node.getRootNode() : document
        return root !== null && root !== undefined && root.nodeType === 11 ? root : document
      }

      function scopeMatches(root, selector) {
        try {
          return root.querySelectorAll(selector)
        } catch (error) {
          void error
          return null
        }
      }

      /**
       * A selector the model can act on must name that one element, not the
       * neighbourhood around it. `selectorFor` stops early at an id or after a
       * few levels; when that still matches several nodes, keep prepending
       * ancestors until the match is unique. Class names that fail to parse
       * (unusual characters, generated hashes) fall back to tag chains.
       */
      function uniqueSelectorFor(element) {
        const root = rootOf(element)
        let selector = selectorFor(element)
        const found = scopeMatches(root, selector)
        if (found !== null && found.length === 1 && found[0] === element) return selector
        let node = element
        let guard = 0
        while (node !== null && node.nodeType === 1 && node.parentElement !== null && guard < 24) {
          guard += 1
          node = node.parentElement
          const prefix = selectorFor(node)
          const candidate = prefix === '' ? selector : prefix + ' > ' + selector
          const hit = scopeMatches(root, candidate)
          if (hit !== null && hit.length === 1 && hit[0] === element) return candidate
          selector = candidate
        }
        return selector
      }

      /**
       * The selector a person would paste into a script has to reach across the
       * root boundary too, so a node inside a shadow root is named by its own
       * chain plus its host's: `div#host-screen >> canvas#scene`. `>>` is the
       * usual shorthand for "descend into the open shadow root above this node".
       */
      function piercingSelectorFor(element) {
        const segments = []
        let node = element
        let guard = 0
        while (node !== null && node !== undefined && node.nodeType === 1 && guard < 6) {
          guard += 1
          const root = rootOf(node)
          segments.unshift(uniqueSelectorFor(node))
          if (root === document) break
          node = root.host
        }
        return segments.join(' >> ')
      }

      const STYLE_KEYS = [
        'display', 'position', 'flex-direction', 'justify-content', 'align-items', 'gap',
        'grid-template-columns', 'width', 'height', 'margin', 'padding', 'border', 'border-radius',
        'background-color', 'background-image', 'color', 'font-family', 'font-size', 'font-weight',
        'line-height', 'letter-spacing', 'text-align', 'overflow', 'z-index', 'opacity',
        'box-shadow', 'transform', 'cursor',
      ]

      function stylesFor(element) {
        const computed = window.getComputedStyle(element)
        const styles = {}
        for (const key of STYLE_KEYS) {
          const value = computed.getPropertyValue(key)
          if (typeof value === 'string' && value !== '' && value !== 'none' && value !== 'normal' && value !== 'auto') {
            styles[key] = value
          }
        }
        return styles
      }

      function clip(text, limit) {
        const value = String(text === null || text === undefined ? '' : text)
          .replace(/[ \t]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
        return value.length > limit ? value.slice(0, limit) + '…' : value
      }

      // A one-line field must not smuggle newlines into the record: the whole
      // point of the format is that each line is one fact.
      function flat(text, limit) {
        return clip(String(text === null || text === undefined ? '' : text).replace(/\s+/g, ' '), limit)
      }

      function describe(element, extra) {
        const rect = element.getBoundingClientRect()
        const round = value => Math.round(value * 100) / 100
        const record = {
          url: location.href,
          title: document.title,
          tag: element.tagName.toLowerCase(),
          id: element.id,
          classes: Array.from(element.classList).slice(0, 12),
          selector: uniqueSelectorFor(element),
          rect: [round(rect.left), round(rect.top), round(rect.width), round(rect.height)],
          text: clip(element.innerText || element.textContent || '', 600),
          // Kept short on purpose: a picked node is usually identified by its
          // opening tag and a level or two of children, and a whole card's
          // markup would bury the instruction it is embedded in.
          html: clip(element.outerHTML || '', 600),
          styles: stylesFor(element),
          children: element.children.length,
        }
        const piercing = piercingSelectorFor(element)
        if (piercing !== record.selector) record.piercing = piercing
        if (extra !== undefined) record.extra = extra
        return record
      }

      /**
       * A <canvas> is one bitmap: the DOM below the pointer is a single node no
       * matter what it draws. Two things make it describable anyway.
       *
       * `paintedTextAt` reads the text the canvas actually paints at a point.
       * Text is the part of a chart a person means when they point at it ("this
       * number", "this label"), and 2D canvases hand it over through `fillText`.
       * A recording proxy is installed only while the picker runs, keeps the
       * device-space position of every string per canvas, and is restored on
       * exit, so the page's own drawing is never altered.
       */
      function installTextRecorder() {
        const proto = window.CanvasRenderingContext2D && window.CanvasRenderingContext2D.prototype
        if (!proto || typeof proto.fillText !== 'function') return null
        const original = proto.fillText
        const records = new Map()
        const LIMIT = 4000

        function capture(text) {
          const canvas = this.canvas
          if (canvas === null || canvas === undefined) return
          let bucket = records.get(canvas)
          if (bucket === undefined) {
            bucket = []
            records.set(canvas, bucket)
          }
          if (bucket.length >= LIMIT) bucket.length = 0
          const matrix = typeof this.getTransform === 'function'
            ? this.getTransform()
            : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
          let width = 0
          try {
            width = this.measureText(text).width
          } catch (error) {
            void error
          }
          bucket.push({
            text: clip(text, 80),
            x: matrix.a * arguments[1] + matrix.c * arguments[2] + matrix.e,
            y: matrix.b * arguments[1] + matrix.d * arguments[2] + matrix.f,
            width: Math.abs(matrix.a) * width,
            align: String(this.textAlign || 'start'),
            font: String(this.font || ''),
          })
        }

        proto.fillText = function (text) {
          try {
            if (String(text).trim() !== '') capture.apply(this, arguments)
          } catch (error) {
            void error
          }
          return original.apply(this, arguments)
        }

        return {
          records,
          restore() {
            proto.fillText = original
          },
        }
      }

      /**
       * The strings painted nearest a point, in device space so a scaled or
       * HiDPI canvas still lines up. Nothing is painted at most points — a bar
       * or a line has no text — so an empty result is normal and the caller
       * falls back to naming the canvas itself.
       */
      function paintedTextAt(recorder, canvas, point) {
        if (recorder === null) return []
        const bucket = recorder.records.get(canvas)
        if (bucket === undefined || bucket.length === 0) return []
        const rect = canvas.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return []
        const scaleX = canvas.width / rect.width
        const scaleY = canvas.height / rect.height
        const px = (point[0] - rect.left) * scaleX
        const py = (point[1] - rect.top) * scaleY
        const scored = []
        for (const entry of bucket) {
          let left = entry.x
          if (entry.align === 'center') left -= entry.width / 2
          else if (entry.align === 'right' || entry.align === 'end') left -= entry.width
          const dx = px < left ? left - px : (px > left + entry.width ? px - left - entry.width : 0)
          const dy = py - entry.y
          const distance = Math.sqrt(dx * dx + dy * dy)
          if (distance > entry.width + 400) continue
          scored.push({ text: entry.text, distance })
        }
        if (scored.length === 0) return []
        scored.sort((a, b) => a.distance - b.distance)
        const seen = new Set()
        const out = []
        for (const hit of scored) {
          if (seen.has(hit.text)) continue
          seen.add(hit.text)
          out.push(hit.text)
          if (out.length >= 4) break
        }
        return out
      }

      /**
       * The text the eye reads at a point on an opaque drawing.
       *
       * A 3D screen paints its scene with the GPU and lays its labels over the
       * canvas as ordinary DOM with `pointer-events: none`. Hit testing reports
       * the canvas everywhere, so those labels are unreachable that way, but
       * they still have a box: scanning the roots for elements whose rect
       * contains the point and that own some text recovers exactly what a person
       * pointed at. The smallest such elements win, because a wrapper that
       * contains the point says nothing about the thing inside it.
       */
      function overlayTextAt(point, canvas) {
        const canvasRect = canvas.getBoundingClientRect()
        const roots = [document]
        let index = 0
        // One pass collects the shadow roots; a page can nest them.
        while (index < roots.length && index < 32) {
          const root = roots[index]
          index += 1
          let nodes
          try {
            nodes = root.querySelectorAll('*')
          } catch (error) {
            void error
            continue
          }
          for (const node of nodes) {
            if (node.shadowRoot !== null && node.shadowRoot !== undefined) roots.push(node.shadowRoot)
          }
        }
        const scored = []
        const near = []
        const seen = new Set()
        for (const root of roots) {
          let nodes
          try {
            nodes = root.querySelectorAll('*')
          } catch (error) {
            void error
            continue
          }
          for (const node of nodes) {
            if (node === canvas) continue
            if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE' || node.tagName === 'CANVAS') continue
            // Only the node's own text: a container's text is its children's,
            // and those are scanned on their own.
            let own = ''
            for (const child of node.childNodes) {
              if (child.nodeType !== 3) continue
              const value = String(child.textContent || '').trim()
              if (value !== '') own = own === '' ? value : own + ' ' + value
            }
            if (own === '') continue
            let rect
            try {
              rect = node.getBoundingClientRect()
            } catch (error) {
              void error
              continue
            }
            if (rect.width < 2 || rect.height < 2) continue
            // A label inside the drawing is the one being pointed at; anything
            // larger than the canvas is a page frame, not a caption.
            if (rect.width > canvasRect.width + 8 || rect.height > canvasRect.height + 8) continue
            const text = flat(own, 60)
            if (seen.has(text)) continue
            const inside = point[0] >= rect.left && point[0] <= rect.right
              && point[1] >= rect.top && point[1] <= rect.bottom
            if (inside) {
              seen.add(text)
              scored.push({ text, area: rect.width * rect.height })
              continue
            }
            // Nothing sits exactly under the pointer very often — a 3D scene is
            // mostly empty space between labelled nodes — so the nearest
            // captions are kept as the fallback that says what is around it.
            const dx = point[0] - (rect.left + rect.width / 2)
            const dy = point[1] - (rect.top + rect.height / 2)
            const distance = Math.sqrt(dx * dx + dy * dy)
            if (distance > 160) continue
            near.push({ text, distance })
          }
        }
        scored.sort((a, b) => a.area - b.area)
        if (scored.length > 0) return { over: scored.slice(0, 4).map(hit => hit.text) }
        if (near.length === 0) return {}
        near.sort((a, b) => a.distance - b.distance)
        const labels = []
        const unique = new Set()
        for (const hit of near) {
          if (unique.has(hit.text)) continue
          unique.add(hit.text)
          labels.push(hit.text)
          if (labels.length >= 3) break
        }
        return { near: labels }
      }

      /**
       * How many text labels the page keeps next to the drawing but switched
       * off.
       *
       * A responsive screen rearranges itself for a narrow viewport, and the
       * usual way is `display: none` on the whole label layer: the drawing stays,
       * its captions leave layout, and a pick can only name the bitmap. Counting
       * them is what turns a bare pick into an explanation — the labels exist,
       * the width is what hid them.
       */
      function hiddenLabelCount(canvas) {
        // The labels sit next to the canvas in the same container, so that
        // container is the scope. A page that mounts the drawing in a shadow
        // root leaves the canvas as a direct child of the root, where there is
        // no `parentElement` — the root itself, reached through its host, is
        // then the scope.
        let nodes = null
        const parent = canvas.parentElement
        if (parent !== null && parent !== undefined) {
          try {
            nodes = parent.querySelectorAll('*')
          } catch (error) {
            void error
            return 0
          }
        } else {
          let root = null
          try {
            root = typeof canvas.getRootNode === 'function' ? canvas.getRootNode() : null
          } catch (error) {
            void error
          }
          if (root === null || root === undefined || root.host === undefined) return 0
          try {
            nodes = root.querySelectorAll('*')
          } catch (error) {
            void error
            return 0
          }
        }
        let count = 0
        for (const node of nodes) {
          if (node === canvas) continue
          const tag = node.tagName
          if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'CANVAS') continue
          // Only the node's own text, as in the overlay scan: a wrapper repeats
          // its children's text and would be counted again.
          let own = ''
          for (const child of node.childNodes) {
            if (child.nodeType !== 3) continue
            const value = String(child.textContent || '').trim()
            if (value !== '') own = own === '' ? value : own + ' ' + value
          }
          if (own === '') continue
          // `display` on the node alone is not enough: a label inside a hidden
          // layer still computes to `block` while it occupies no box at all.
          let rendered = true
          try {
            if (typeof node.checkVisibility === 'function') rendered = node.checkVisibility()
            else {
              const box = node.getBoundingClientRect()
              rendered = box.width >= 1 && box.height >= 1
            }
          } catch (error) {
            void error
            rendered = true
          }
          if (!rendered) count += 1
        }
        return count
      }

      /**
       * A canvas is one bitmap, so the element a person points at and the thing
       * they mean are two different objects: the point is where a label, a bar,
       * or a number was drawn. Nothing below the bitmap can be hit-tested, but
       * the paint calls that produced it can be named, and naming the text at
       * that point is what lets the model find the drawing code behind it.
       */
      function canvasNote(canvas, point, recorder) {
        const rect = canvas.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return undefined
        const note = {
          at: Math.round(((point[0] - rect.left) / rect.width) * 100) + '% '
            + Math.round(((point[1] - rect.top) / rect.height) * 100) + '%',
        }
        // A canvas usually says what it draws in its own accessible name, which
        // is the cheapest true statement about a bitmap nothing can hit-test.
        const label = typeof canvas.getAttribute === 'function'
          ? flat(canvas.getAttribute('aria-label') || canvas.getAttribute('title') || '', 120)
          : ''
        if (label !== '') note.label = label
        const painted = paintedTextAt(recorder, canvas, point)
        if (painted.length > 0) note.painted = painted
        // WebGL draws with the GPU: `fillText` never sees a single string, so a
        // 3D screen would come back as one anonymous bitmap. Its labels are
        // usually still real DOM text laid over the canvas with
        // `pointer-events: none` — invisible to hit testing, but present with a
        // real box, so a rect scan at the point recovers what the eye reads.
        if (painted.length === 0) {
          const found = overlayTextAt(point, canvas)
          if (Array.isArray(found.over) && found.over.length > 0) note.over = found.over
          if (Array.isArray(found.near) && found.near.length > 0) note.near = found.near
          // Nothing visible over the drawing is the expected answer when the page
          // itself gave up on labels at this width: it hides its label layer and
          // paints fewer strings, so the canvas is all that is left. Counting the
          // hidden ones tells "this page has no labels" apart from "they are here,
          // switched off", which is the difference between a page fact and a
          // window fact.
          if (note.over === undefined && note.near === undefined) {
            const hidden = hiddenLabelCount(canvas)
            // One hidden tooltip is not a layout decision; a whole caption layer
            // is. The threshold keeps an ordinary page from being described as
            // width-limited.
            if (hidden >= 8) note.hidden = hidden
          }
        }
        return note
      }

      /**
       * Everything under a point, innermost first, with every open shadow root
       * entered. `elementsFromPoint` never crosses a root boundary, so a page
       * that mounts its screen in one shows a document-level hit test nothing
       * but the host — which is exactly how a whole dashboard collapses into a
       * single pickable element.
       */
      /**
       * The element whose text the eye reads at a point, ignoring
       * `pointer-events`.
       *
       * A dashboard lays its readouts over the drawing with `pointer-events:
       * none` so that dragging reaches the canvas underneath. Hit testing
       * honours that, so the whole screen reports its frame and every pick
       * collapses to one container — the single most common complaint about
       * picking on such a page. Caret hit testing ignores `pointer-events`
       * entirely because it is about where text is, not what is clickable,
       * which is exactly the question being asked. It is also cheap: one call
       * against the whole tree, so it runs on every mouse move.
       *
       * The caret answers "which text is nearest", though, not "which box is
       * under the pointer": pointing at the gap between two chips returns the
       * chip beside it. So the caret only says where to look, and the answer is
       * then settled by boxes — the smallest element that owns text and
       * actually contains the point, searched in the caret's neighbourhood
       * rather than the whole tree, which keeps a mouse move cheap.
       */
      function labelAt(point) {
        const start = caretElementAt(point)
        if (start === null) return null
        // A caret lands on whatever node most recently had text around that
        // pixel; the box that holds the pixel is the thing the eye reads there.
        if (containsPoint(start, point) && ownTextOf(start) !== '') return start
        // Otherwise climb to the smallest ancestor that does hold the point,
        // then look inside it. Ten levels reaches from a glyph to the panel
        // around it on every dashboard this has been tried on, and stops well
        // short of the page frame that would swallow the answer.
        let scope = start
        let guard = 0
        while (scope !== null && scope !== undefined && guard < 10) {
          if (containsPoint(scope, point)) break
          scope = scope.parentElement
          guard += 1
        }
        if (scope === null || scope === undefined) return null
        if (scope === document.body || scope === document.documentElement) return null
        return smallestLabelIn(scope, point)
      }

      function caretElementAt(point) {
        let node = null
        try {
          if (typeof document.caretPositionFromPoint === 'function') {
            const position = document.caretPositionFromPoint(point[0], point[1])
            node = position === null || position === undefined ? null : position.offsetNode
          } else if (typeof document.caretRangeFromPoint === 'function') {
            const range = document.caretRangeFromPoint(point[0], point[1])
            node = range === null || range === undefined ? null : range.startContainer
          }
        } catch (error) {
          void error
          return null
        }
        if (node === null) return null
        const element = node.nodeType === 1 ? node : node.parentElement
        if (element === null || element === undefined || element.nodeType !== 1) return null
        return element
      }

      /**
       * The innermost element under a point that owns text of its own. A
       * container's text is its children's, so only leaf-level text counts;
       * the smallest box wins because a wrapper that happens to contain the
       * point says nothing about the readout inside it.
       */
      function smallestLabelIn(scope, point) {
        let best = null
        let bestArea = Infinity
        let nodes
        try {
          nodes = scope.querySelectorAll('*')
        } catch (error) {
          void error
          return null
        }
        const limit = nodes.length > 4000 ? 4000 : nodes.length
        for (let index = 0; index < limit; index += 1) {
          const node = nodes[index]
          if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE' || node.tagName === 'CANVAS') continue
          if (ownTextOf(node) === '') continue
          if (!containsPoint(node, point)) continue
          const rect = node.getBoundingClientRect()
          const area = rect.width * rect.height
          if (area >= bestArea) continue
          best = node
          bestArea = area
        }
        if (best !== null) return best
        // The scope's own text can be the answer — an element written as
        // `<div>12.5 rps</div>` has no child to hold it.
        if (ownTextOf(scope) !== '') return scope
        return null
      }

      function containsPoint(element, point) {
        const rect = element.getBoundingClientRect()
        if (rect.width < 2 || rect.height < 2) return false
        if (point[0] < rect.left || point[0] > rect.right) return false
        return point[1] >= rect.top && point[1] <= rect.bottom
      }

      function ownTextOf(element) {
        let own = ''
        for (const child of element.childNodes) {
          if (child.nodeType !== 3) continue
          const value = String(child.textContent || '').trim()
          if (value !== '') own = own === '' ? value : own + ' ' + value
        }
        return own
      }

      function stackAt(point) {
        const layers = []
        let root = document
        let guard = 0
        while (root !== null && guard < 6) {
          guard += 1
          let layer
          try {
            layer = root.elementsFromPoint(point[0], point[1])
          } catch (error) {
            void error
            break
          }
          if (layer.length === 0) break
          layers.push(layer)
          let inner = null
          for (const node of layer) {
            if (node.shadowRoot === null || node.shadowRoot === undefined) continue
            let probe = []
            try {
              probe = node.shadowRoot.elementsFromPoint(point[0], point[1])
            } catch (error) {
              void error
            }
            if (probe.length > 0) inner = node.shadowRoot
          }
          if (inner === null) break
          root = inner
        }
        const stack = []
        for (let index = layers.length - 1; index >= 0; index -= 1) {
          for (const node of layers[index]) stack.push(node)
        }
        const hit = stack.filter(node => {
          if (node === null || node === undefined || node.nodeType !== 1) return false
          if (node === document.documentElement || node === document.body) return false
          const rect = node.getBoundingClientRect()
          return rect.width >= 2 && rect.height >= 2
        })
        // What the eye reads wins. A dashboard lays its labels over the scene
        // with `pointer-events: none` so drags reach the canvas, and hit testing
        // honours that: it reports the stage frame, so every point on the screen
        // collapses to one container. The label is still the thing a person
        // pointed at, so it goes in front of the stack it was invisible to.
        const label = labelAt(point)
        const labels = label !== null && isUnreachable(label, hit) ? [label] : []
        // The same mechanism hides the drawing itself: a backdrop canvas is
        // `pointer-events: none` so the page can drag it, so a click on the
        // picture never even reaches the canvas and its painted text — the most
        // specific thing a bitmap can offer — could never be reported.
        const drawings = canvasesAt(point, hit)
        return labels.concat(drawings, hit)
      }

      /**
       * Whether `ancestor` wraps `node`, crossing shadow boundaries.
       *
       * This is what separates the two things a second layer can be. A wrapper
       * is the box the element already sits in — its own parent, closer to the
       * page frame — and a person never thinks of it as "underneath" the thing
       * they just pointed at. Anything that is *not* a wrapper and still turns
       * up at the same pixel is a real second layer: a bitmap, an overlay, or a
       * label the page hid from hit testing.
       */
      function wrapsNode(ancestor, node) {
        let current = node
        let guard = 0
        while (current !== null && current !== undefined && guard < 200) {
          guard += 1
          if (current === ancestor) return true
          // A node inside a shadow root reaches its document through the root's
          // host, which `parentNode` crosses as a DocumentFragment.
          if (current.nodeType === 11 && current.host !== null && current.host !== undefined) {
            current = current.host
            continue
          }
          current = current.parentNode
        }
        return false
      }

      /**
       * What the next layer down at a point actually is.
       *
       * `wrapper` is the element's own surrounding box; `layer` is a second
       * thing stacked at the same pixel — a bitmap, a transparent overlay, or a
       * label with `pointer-events: none`. Only a real layer is worth teaching
       * the shortcut for, and only a real layer is named as one in the record,
       * because the two read completely differently to whoever gets the quoting.
       */
      function belowKind(current, below) {
        if (current === undefined || current === null) return ''
        if (below === undefined || below === null) return ''
        if (wrapsNode(below, current)) return 'wrapper'
        return 'layer'
      }

      /**
       * The drawing the pointer is actually over, if the page hid it.
       *
       * A bitmap is the same node everywhere, so the point is what distinguishes
       * one part of it from another, and a pick on one carries the painted text
       * at that point. That is the most specific answer a canvas page can give,
       * and `pointer-events: none` — used so the page can drag its own backdrop —
       * is exactly what hides it from the hit test above.
       *
       * Paint order cannot be read off a `pointer-events: none` element, because
       * it is absent from the stack that would have shown it. So each candidate
       * is hit-tested once with its own `pointer-events` put back: its position
       * in that stack says whether it is in front of or behind the markup the
       * click already found. The style is restored before this returns, in the
       * same task, so nothing is dispatched or repainted in between.
       */
      function canvasesAt(point, hit) {
        const found = []
        const roots = [document]
        let index = 0
        while (index < roots.length && index < 16) {
          const root = roots[index]
          index += 1
          let nodes
          try {
            nodes = root.querySelectorAll('canvas')
          } catch (error) {
            void error
            continue
          }
          for (const node of nodes) found.push(node)
          let all
          try {
            all = root.querySelectorAll('*')
          } catch (error) {
            void error
            continue
          }
          for (const node of all) {
            if (node.shadowRoot !== null && node.shadowRoot !== undefined) roots.push(node.shadowRoot)
          }
        }
        let best = null
        let bestArea = Infinity
        for (const node of found) {
          if (hit.includes(node)) continue
          if (!containsPoint(node, point)) continue
          const rect = node.getBoundingClientRect()
          const area = rect.width * rect.height
          if (area >= bestArea) continue
          if (!isInFrontOf(node, point, hit)) continue
          best = node
          bestArea = area
        }
        return best === null ? [] : [best]
      }

      /**
       * Whether a canvas is what the eye sees at the point.
       *
       * A canvas the page made unreachable can be put back for one hit test;
       * the nodes that then report ahead of it are exactly the ones between the
       * pointer and the picture. Anything that paints there covers the drawing
       * and is the answer; a transparent frame — the usual `section` or wrapper
       * that exists to hold a HUD — does not, which is why a dashboard's
       * full-screen canvas is still what a person is pointing at even though it
       * sits behind the layout in paint order.
       */
      function isInFrontOf(canvas, point, hit) {
        const inline = canvas.style.pointerEvents
        let probe = []
        try {
          canvas.style.pointerEvents = 'auto'
          probe = document.elementsFromPoint(point[0], point[1])
        } catch (error) {
          void error
          return false
        } finally {
          canvas.style.pointerEvents = inline
        }
        const at = probe.indexOf(canvas)
        if (at < 0) return false
        for (let index = 0; index < at; index += 1) {
          const node = probe[index]
          // A canvas is drawn over its own ancestors' backgrounds, so they are
          // never in the way however opaque they are.
          if (node.contains(canvas)) continue
          if (paintsBackground(node)) return false
        }
        return true
      }

      /**
       * Whether a node fills its box with paint. A frame with no background is
       * see-through, so a drawing behind it is still what is being pointed at.
       */
      function paintsBackground(element) {
        let computed
        try {
          computed = window.getComputedStyle(element)
        } catch (error) {
          void error
          return true
        }
        const color = computed.backgroundColor
        if (typeof color === 'string' && color !== '' && color !== 'transparent') {
          const alpha = /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(color)
          if (alpha === null || Number(alpha[1]) > 0.02) return true
        }
        const image = computed.backgroundImage
        return typeof image === 'string' && image !== '' && image !== 'none'
      }

      /**
       * Whether a label is one the pointer could never have reached.
       *
       * That is the whole condition for preferring it: if every step from the
       * label up to the nearest hit node switches `pointer-events` off, the
       * browser hid it from hit testing on purpose and the hit stack is only the
       * frame around it. A label the hit test did return — or one sitting in a
       * clickable parent — was already reachable, and there the hit stack has the
       * better, more specific answer.
       */
      function isUnreachable(label, hit) {
        if (hit.includes(label)) return false
        let node = label
        let guard = 0
        while (node !== null && node !== undefined && guard < 8) {
          guard += 1
          let events = ''
          try {
            events = window.getComputedStyle(node).pointerEvents
          } catch (error) {
            void error
            return false
          }
          if (events !== 'none') return false
          const parent = node.parentElement
          if (parent === null) return false
          if (hit.includes(parent)) return true
          node = parent
        }
        return false
      }

      return new Promise(function (resolve) {
        const accent = typeof options.accent === 'string' && options.accent !== '' ? options.accent : '#247bbf'
        let done = false
        let current = null
        let stack = []
        let point = [0, 0]
        let lastLabel = ''
        const recorder = installTextRecorder()

        const box = document.createElement('div')
        box.setAttribute('data-dsh-element-picker', 'box')
        const flag = document.createElement('div')
        flag.setAttribute('data-dsh-element-picker', 'label')
        for (const node of [box, flag]) {
          node.style.position = 'fixed'
          node.style.pointerEvents = 'none'
          node.style.zIndex = '2147483647'
          node.style.margin = '0'
          node.style.boxSizing = 'border-box'
        }
        box.style.border = '2px solid ' + accent
        box.style.background = accent + '22'
        box.style.borderRadius = '2px'
        flag.style.font = '500 11px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif'
        flag.style.color = '#ffffff'
        flag.style.background = accent
        flag.style.padding = '0 6px'
        flag.style.borderRadius = '3px'
        flag.style.whiteSpace = 'nowrap'
        flag.style.maxWidth = '60vw'
        flag.style.overflow = 'hidden'
        flag.style.textOverflow = 'ellipsis'
        flag.textContent = typeof options.label === 'string' ? options.label : ''

        /**
         * The node a click means is the innermost one under the pointer, and a
         * page can put that node inside a shadow root the event target never
         * names. Both the outline and the pick therefore come from a hit test
         * at the pointer, not from `event.target`.
         */
        function resolveTarget(event) {
          point = [event.clientX, event.clientY]
          stack = stackAt(point)
          if (stack.length === 0) {
            const direct = event.target
            return direct instanceof Element ? [direct] : []
          }
          return stack
        }

        function place(element, depth) {
          if (element === null || !element.isConnected) return
          const rect = element.getBoundingClientRect()
          box.style.left = String(rect.left) + 'px'
          box.style.top = String(rect.top) + 'px'
          box.style.width = String(rect.width) + 'px'
          box.style.height = String(rect.height) + 'px'
          const above = rect.top > 22
          flag.style.left = String(Math.max(0, Math.min(rect.left, window.innerWidth - 80))) + 'px'
          flag.style.top = String(above ? rect.top - 20 : rect.bottom + 2) + 'px'
          const name = element.tagName.toLowerCase()
          const suffix = element.id !== '' ? '#' + element.id : (element.classList.length > 0 ? '.' + element.classList[0] : '')
          let text = (typeof options.label === 'string' ? options.label + ' · ' : '') + name + suffix
          // The shortcut is worth teaching only where it does something: a
          // bitmap, an overlay, or a hidden label stacked over the thing the
          // pointer landed on. Every element on every page has a wrapper around
          // it, so advertising Alt for a parent container would put the hint on
          // the label permanently and teach nothing. The key itself keeps
          // working either way; only the prompt is withheld.
          if (depth > 0) text += ' +' + String(depth)
          else if (nextKind(element) === 'layer') {
            text += ' · ' + (typeof options.deeper === 'string' ? options.deeper : '')
          }
          if (text === lastLabel) return
          lastLabel = text
          flag.textContent = text
        }

        /** What one Alt+click from `element` would land on, if anything. */
        function nextKind(element) {
          const at = stack.indexOf(element)
          if (at < 0 || at + 1 >= stack.length) return ''
          return belowKind(element, stack[at + 1])
        }

        function dispose() {
          window.removeEventListener('mousemove', onMove, true)
          window.removeEventListener('click', onClick, true)
          window.removeEventListener('keydown', onKey, true)
          window.removeEventListener('scroll', onScroll, true)
          window.removeEventListener('resize', onScroll, true)
          window.clearTimeout(timer)
          if (recorder !== null) recorder.restore()
          box.remove()
          flag.remove()
          if (window[KEY] === api) delete window[KEY]
        }

        function settle(value) {
          if (done) return
          done = true
          dispose()
          resolve(value)
        }

        function onMove(event) {
          const candidates = resolveTarget(event)
          const target = candidates[0]
          if (target === undefined) return
          current = target
          place(target, 0)
        }

        function onScroll() {
          if (current !== null) place(current)
        }

        /**
         * Alt+click walks down the stack. A page that paints a canvas over real
         * markup, or lays a transparent overlay across a card, gives the pointer
         * one element where the eye sees two; the modifier is how the second one
         * is reachable without a second control. It also steps out to the
         * element's own wrapper — the key works everywhere, and only the hint on
         * the label is reserved for the case where a real layer is stacked.
         */
        function onClick(event) {
          const candidates = resolveTarget(event)
          if (candidates.length === 0) return
          // Swallow the page's own click: picking must not activate the element.
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation()
          let depth = 0
          if (event.altKey === true) {
            depth = candidates.indexOf(current) + 1
            if (depth <= 0 || depth >= candidates.length) depth = 0
          }
          const target = candidates[depth]
          if (target === undefined) return
          let record
          try {
            const extra = target.tagName === 'CANVAS' ? canvasNote(target, point, recorder) : undefined
            record = describe(target, extra)
            // A pick on a canvas only means something with the point it was made
            // at: the bitmap is the same node everywhere, so the location is the
            // identity. The next layer down is named so a following pick can go
            // straight to it, and it is named for what it is: the element's own
            // surrounding box ("outer container") or a genuine second layer
            // stacked at the same pixel ("layer under it"). Those are different
            // facts, and only the second one is what Alt exists for.
            if (depth + 1 < candidates.length) {
              const below = candidates[depth + 1]
              const kind = belowKind(target, below)
              if (record.extra === undefined) record.extra = {}
              record.extra.belowKind = kind
              record.extra.below = below.tagName.toLowerCase()
                + (below.id !== '' ? '#' + below.id : '')
                + (below.textContent && below.textContent.trim() !== ''
                  ? ' "' + flat(below.textContent, 40) + '"'
                  : '')
            }
          } catch (error) {
            settle({ error: String(error && error.message ? error.message : error) })
            return
          }
          settle(record)
        }

        function onKey(event) {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            settle(null)
          }
        }

        const timer = window.setTimeout(function () {
          settle(null)
        }, typeof options.timeout === 'number' ? options.timeout : 180000)

        const api = { cancel: function () { settle(null) }, dispose: function () { settle(null) } }
        window[KEY] = api

        // Mount on the document element so a page's own overlay cannot cover it.
        ;(document.documentElement || document.body).append(box, flag)
        window.addEventListener('mousemove', onMove, true)
        window.addEventListener('click', onClick, true)
        window.addEventListener('keydown', onKey, true)
        window.addEventListener('scroll', onScroll, true)
        window.addEventListener('resize', onScroll, true)
      })
    }

    async function cancelGuest(webview) {
      try {
        await webview.executeJavaScript(
          'window.__dshElementPicker__ && window.__dshElementPicker__.cancel && window.__dshElementPicker__.cancel()',
          false,
        )
      } catch {
        // A destroyed guest has nothing left to cancel.
      }
    }

    async function pickOnce(webview, signal) {
      const options = {
        timeout: PICK_TIMEOUT_MS,
        label: translate('quoteLabel'),
        deeper: translate('deeper'),
      }
      const source = '(' + pickerMain.toString() + ')(' + JSON.stringify(options) + ')'
      let onAbort
      const cancelled = new Promise(resolve => {
        onAbort = () => {
          void cancelGuest(webview)
          resolve({ status: 'interrupted' })
        }
        signal.addEventListener('abort', onAbort, { once: true })
      })
      try {
        const outcome = await Promise.race([webview.executeJavaScript(source, true), cancelled])
        if (signal.aborted) return { status: 'interrupted' }
        if (outcome === null || typeof outcome !== 'object') return { status: 'cancelled' }
        // The guest reports a read failure as `{ error }`: nothing was picked,
        // and the reason is worth showing rather than swallowing.
        if (typeof outcome.selector !== 'string' || outcome.selector === '') {
          return typeof outcome.error === 'string' ? { status: 'failed' } : { status: 'cancelled' }
        }
        return { status: 'picked', record: outcome }
      } catch (error) {
        if (!signal.aborted) console.error('[element-picker] pick failed', error)
        return { status: signal.aborted ? 'interrupted' : 'cancelled' }
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    }

    // Styles that actually distinguish one element from another, in the order a
    // person would describe it: what it looks like, how it is set, how it sits.
    // Anything the identity line already says, or that the browser applies to
    // almost everything, is dropped by `styleLine` so the record stays short.
    const STYLE_ORDER = [
      'background-color', 'border', 'border-radius', 'box-shadow', 'background-image',
      'color', 'font-size', 'font-weight', 'font-family', 'line-height', 'letter-spacing',
      'text-align', 'padding', 'margin', 'gap', 'display', 'flex-direction',
      'justify-content', 'align-items', 'grid-template-columns', 'position', 'transform',
      'opacity', 'overflow', 'z-index', 'cursor', 'width', 'height',
    ]
    const STYLE_SKIP = new Set(['width', 'height'])
    const STYLE_LIMIT = 8
    // A property's default value says nothing about this element, and the
    // computed style reports defaults literally, so most elements would carry
    // `display: block` and `opacity: 1` while the colour that identifies them
    // fell off the end of the line.
    const STYLE_DEFAULTS = {
      'background-image': /^none$/,
      'box-shadow': /^none$/,
      transform: /^none$/,
      position: /^static$/,
      display: /^(block|inline)$/,
      'flex-direction': /^row$/,
      'text-align': /^(start|left)$/,
      'font-weight': /^(400|normal)$/,
      'letter-spacing': /^normal$/,
      'line-height': /^normal$/,
      overflow: /^visible$/,
      'z-index': /^auto$/,
      opacity: /^1$/,
      cursor: /^auto$/,
      'background-color': /^(rgba\(0, 0, 0, 0\)|transparent)$/,
    }

    function isNoise(key, value) {
      if (value === '') return true
      // `border: 0px none rgb(...)` is a computed default, not a border.
      if (key === 'border' || key === 'border-radius') {
        if (/^0(px|em|rem)?(\s+none)?(\s|$)/.test(value)) return true
        if (value.includes('none') && /^0/.test(value)) return true
      }
      // All-zero spacing is the default the page never set.
      if (key === 'padding' || key === 'margin' || key === 'gap') {
        return value.split(' ').every(part => parseFloat(part) === 0)
      }
      const fallback = STYLE_DEFAULTS[key]
      return fallback !== undefined && fallback.test(value)
    }

    function styleLine(styles) {
      const pairs = []
      for (const key of STYLE_ORDER) {
        if (STYLE_SKIP.has(key)) continue
        const value = styles[key]
        if (typeof value !== 'string') continue
        if (isNoise(key, value)) continue
        pairs.push(key + ': ' + value)
        if (pairs.length >= STYLE_LIMIT) break
      }
      return pairs
    }

    /**
     * The model has one job with this record: know exactly which piece of the
     * page is meant, then edit it. So the identity goes first and on one line —
     * a selector that resolves to that one element, its box, and the page it
     * lives on — followed by the visible text and the styles that set it apart.
     * The markup comes last, fenced, because it is the part the model edits.
     */
    function formatForModel(record) {
      const rawRect = Array.isArray(record.rect) ? record.rect : []
      const rect = [0, 1, 2, 3].map(index => {
        const value = rawRect[index]
        return typeof value === 'number' && Number.isFinite(value) ? value : 0
      })
      const url = String(record.url || '')
      const selector = typeof record.piercing === 'string' && record.piercing !== ''
        ? record.piercing
        : record.selector
      let head = translate('modelTitle') + ' `' + selector + '`'
      if (rawRect.length >= 4) {
        head += ' · ' + String(rect[2]) + '×' + String(rect[3])
          + ' @ (' + String(rect[0]) + ',' + String(rect[1]) + ')'
      }
      if (url !== '') head += ' · ' + url

      const extra = record.extra !== null && typeof record.extra === 'object' ? record.extra : {}
      // A bitmap is the same node at every point, so the point is the identity:
      // without it the selector names the whole drawing and nothing in it.
      if (typeof extra.at === 'string' && extra.at !== '') head += ' · ' + extra.at
      const lines = [head]

      const html = typeof record.html === 'string' ? record.html.trim() : ''
      const text = typeof record.text === 'string' ? record.text.replace(/\s+/g, ' ').trim() : ''
      // The markup usually carries the text already; repeat it only when it does
      // not, so an icon-only or child-heavy element still reads correctly.
      if (text !== '' && !html.includes(text)) lines.push(translate('modelText') + ' ' + text)

      // A drawing says what it is in its own accessible name; that line is the
      // only description a bitmap has when nothing is painted at the point.
      if (typeof extra.label === 'string' && extra.label !== '') {
        lines.push(translate('modelLabel') + ' ' + extra.label)
      }
      const painted = Array.isArray(extra.painted) ? extra.painted : []
      if (painted.length > 0) {
        lines.push(translate('modelPainted') + ' ' + painted.join(' · '))
      }
      // DOM text laid over an opaque drawing: the labels a person reads there.
      const over = Array.isArray(extra.over) ? extra.over : []
      if (over.length > 0) {
        lines.push(translate('modelOverlay') + ' ' + over.join(' · '))
      }
      // A 3D scene is mostly empty space between labelled nodes, so a pick in
      // the middle of one has nothing directly over it; the nearest captions are
      // what tell the model which part of the drawing is meant.
      const near = Array.isArray(extra.near) ? extra.near : []
      if (over.length === 0 && near.length > 0) {
        lines.push(translate('modelNear') + ' ' + near.join(' · '))
      }
      // A pick that found no label at all on a page that keeps hundreds of them
      // switched off is a width problem, not an unlabelled drawing: say so, or
      // the record reads as if the canvas were the whole page.
      if (over.length === 0 && near.length === 0
        && typeof extra.hidden === 'number' && extra.hidden > 0) {
        lines.push(translate('modelLabelsHidden') + ' ' + String(extra.hidden)
          + ' · ' + translate('modelLabelsHiddenHint'))
      }
      if (typeof extra.below === 'string' && extra.below !== '') {
        // The second layer is either the box the element already sits in or a
        // separate thing stacked at the same pixel. Naming it "under" when it is
        // really the outer container is what made the record read wrong.
        const key = extra.belowKind === 'layer' ? 'modelBelowLayer' : 'modelBelowOuter'
        lines.push(translate(key) + ' ' + extra.below)
      }

      const styles = record.styles !== null && typeof record.styles === 'object' ? record.styles : {}
      const pairs = styleLine(styles)
      if (pairs.length > 0) lines.push(translate('modelStyles') + ' ' + pairs.join(' · '))

      if (html !== '') lines.push('```html', html.replace(/```/g, '`\u200b``'), '```')
      return lines.join('\n')
    }

    function summaryFor(record) {
      const rect = Array.isArray(record.rect) ? record.rect : [0, 0, 0, 0]
      const body = typeof record.text === 'string' && record.text !== ''
        ? record.text.replace(/\s+/g, ' ').slice(0, 60)
        : '<' + record.tag + '>'
      return {
        label: translate('quoteLabel'),
        title: record.selector,
        detail: String(rect[2]) + ' × ' + String(rect[3]),
        body,
      }
    }

    function insertRecord(inputActions, record) {
      if (inputActions === undefined || inputActions === null) return false
      try {
        return inputActions.insertQuote(formatForModel(record), summaryFor(record)) === true
      } catch (error) {
        console.error('[element-picker] cannot insert the element', error)
        return false
      }
    }

    /**
     * The guest the user is actually looking at.
     *
     * With several pages open, Desktop keeps every guest mounted and gives the
     * inactive ones a real box too, so "has a box and is not hidden" is true of
     * all of them and DOM order picks a fixed tab rather than the front one.
     * The only honest answer is the compositor's: ask what is on top at the
     * pixel in the middle of each guest, and the front tab names itself.
     */
    function visibleGuest() {
      const candidates = visibleWebviews()
      if (candidates.length <= 1) return candidates[0]
      for (const element of candidates) {
        let hit
        try {
          const rect = element.getBoundingClientRect()
          hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        } catch {
          continue
        }
        if (hit === element || (hit !== null && element.contains(hit))) return element
      }
      // Nothing claimed the pixel (a guest may be pointer-events:none, or its
      // own content may swallow the hit). Fall back to the mounted order.
      return candidates[candidates.length - 1]
    }

    // How often the run re-reads which guest is visible. A tab switch is a
    // human action, so a few hundred milliseconds is both cheap and prompt.
    const VISIBLE_POLL_MS = 300

    async function run(inputActions) {
      if (session.controller !== undefined) return
      const controller = new AbortController()
      session.controller = controller
      store.set({ armed: true, notice: null })
      try {
        while (!controller.signal.aborted) {
          const webview = visibleGuest()
          if (webview === undefined) {
            store.set({ notice: 'noBrowser' })
            return
          }
          // Several pages can be open at once, and switching tabs hides the
          // guest the pick was armed on without unmounting it. Following the
          // tab strip is what keeps the overlay under the pointer instead of
          // leaving it in a document the user can no longer click.
          let moved = false
          const follow = window.setInterval(() => {
            if (controller.signal.aborted || moved) return
            if (visibleGuest() === webview) return
            moved = true
            void cancelGuest(webview)
          }, VISIBLE_POLL_MS)
          let outcome
          try {
            outcome = await pickOnce(webview, controller.signal)
          } finally {
            window.clearInterval(follow)
          }
          if (controller.signal.aborted) return
          if (outcome.status === 'picked') {
            if (!insertRecord(inputActions, outcome.record)) {
              store.set({ notice: 'composerBusy' })
              return
            }
            continue
          }
          if (outcome.status === 'failed') {
            store.set({ notice: 'failed' })
            continue
          }
          if (outcome.status === 'interrupted') return
          // Esc ends the run; a tab switch only moves it to the new page, and
          // the next pass arms picking there.
          if (moved) continue
          return
        }
      } finally {
        if (session.controller === controller) session.controller = undefined
        store.set({ armed: false })
      }
    }

    function stop() {
      const controller = session.controller
      if (controller === undefined) return
      session.controller = undefined
      controller.abort()
      store.set({ armed: false })
    }

    function toggle(inputActions) {
      if (session.controller !== undefined) {
        stop()
        return
      }
      void run(inputActions)
    }

    function PickerButton(props) {
      const state = React.useSyncExternalStore(store.subscribe, store.get)
      const t = props.t
      const phase = props.useInput(input => input.phase)
      const busy = phase === 'submitting' || phase === 'sending' || phase === 'adjudicating'
      const disabled = busy || (!state.armed && !state.browserReady)
      const noticeKey = state.notice
      React.useEffect(() => {
        if (noticeKey === null) return undefined
        const identifier = window.setTimeout(() => { store.set({ notice: null }) }, 4000)
        return () => { window.clearTimeout(identifier) }
      }, [noticeKey])

      const icon = React.createElement(
        'svg',
        { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        React.createElement('path', {
          d: 'M2.5 2.5h11v11h-11z',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeDasharray: '2.4 2',
          strokeLinejoin: 'round',
        }),
        React.createElement('path', {
          d: 'M6.4 5.4 12.2 8.6l-2.7.65-.9 2.65z',
          fill: 'currentColor',
        }),
      )

      const label = state.armed ? t('buttonArmed') : t('button')
      const title = state.armed
        ? t('hintArmed')
        : (state.browserReady ? t('button') : t('noBrowser'))

      return React.createElement(
        'div',
        { className: 'dsh-element-picker' },
        React.createElement(
          'button',
          {
            type: 'button',
            className: 'dsh-element-picker__button' + (state.armed ? ' is-armed' : ''),
            disabled,
            title,
            'aria-pressed': state.armed,
            onClick: () => { toggle(props.inputActions) },
          },
          icon,
          React.createElement('span', { className: 'dsh-element-picker__label' }, label),
        ),
        noticeKey === null
          ? null
          : React.createElement('span', { className: 'dsh-element-picker__notice', role: 'status' }, t(noticeKey)),
      )
    }

    function installStyles() {
      if (document.getElementById(STYLE_ID) !== null) return () => {}
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = [
        '.dsh-element-picker{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:2px 0;',
        'min-width:0;max-width:100%;}',
        '.dsh-element-picker__button{display:inline-flex;align-items:center;gap:6px;',
        'min-width:0;max-width:100%;height:24px;padding:0 9px;border-radius:999px;cursor:pointer;',
        'white-space:nowrap;',
        'border:1px solid var(--dsw-alias-border-l1);background:transparent;',
        'color:var(--dsw-alias-label-secondary);',
        'font:500 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;}',
        '.dsh-element-picker__button>svg{flex:none;}',
        '.dsh-element-picker__label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
        '.dsh-element-picker__button:hover:not(:disabled){',
        'color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);}',
        '.dsh-element-picker__button:disabled{opacity:.45;cursor:default;}',
        '.dsh-element-picker__button.is-armed{',
        'color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);}',
        '.dsh-element-picker__notice{font:400 11px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;',
        'color:var(--dsw-alias-state-warn-primary);}',
      ].join('')
      document.head.append(style)
      return () => { style.remove() }
    }

    function installBrowserWatch() {
      const refresh = () => {
        store.set({ browserReady: visibleWebviews().length > 0 })
      }
      refresh()
      // A mutation observer over the whole application reads forced layout on
      // every streamed token. Polling at a human pace costs nothing and still
      // notices a tab being hidden, which a rect read is the only way to see.
      const interval = window.setInterval(refresh, 1200)
      return () => { window.clearInterval(interval) }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        translate = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { en, zh }))
        ctx.effect(installStyles)
        ctx.effect(installBrowserWatch)
        ctx.effect(() => () => { stop() })
        ctx.effect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'element-picker',
          order: 5,
          label: () => translate('button'),
          locale: NS,
        }, PickerButton)))
        // The shipped InputBar renders the composer dock only while its variant
        // is 'composer'. A New Session is a blank Session shown as the Hero
        // (variant 'hero'), so the dock — this button and the shipped speed and
        // cache widgets alike — is absent until the first message is sent.
        // The Hero's New Session row stays rendered with a Session (the
        // workspace chip row, right side) and receives the same standard props
        // (useInput, inputActions), so the picker can also be reached there and
        // the element can be inserted before the conversation has started.
        // The two seats exclude each other: the row exists only in the hero,
        // the dock only outside it.
        ctx.effect(() => ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
          name: 'conversation.hero.options',
          id: 'element-picker',
          order: 10,
          label: () => translate('button'),
          locale: NS,
        }, PickerButton)))
      },
    }
  },
})
