# design/ — the UI kit

Reusable components, hooks and CSS for the desktop app. The kit imports nothing from the app (only React,
`react-dom` and `@aieditor/shared` types). Import from `design/index.ts` or the file itself. Before writing
markup for one of the things below, use the kit; if something is missing, add it here instead of inlining it.

The optional `PortalPopover` prop `unfold` reveals the panel from the anchor on pointer open.
For a confirmed action, keep the same panel mounted and inert for 260 ms with `unfold="close"`.
Keep action state independent of animation completion.

## CSS
- `tokens.css` — colours, radii, spacing (`--s1` 4 · `--s1h` 6 · `--s2` 8 · `--s3` 12 · … `--s8` 32), type, provider hues (`--p-cl/cx/gm/km/mx/gr/mu/gh/mv`), `--ok`/`--cold`. Accent tokens derive from `--accent-h` (0–360), with theme-specific OKLCH lightness and chroma. For the default Opaque skin, type sizes come from `--t-*` at weights 400/500/600, labels are sentence case, the accent colours borders, outlines, buttons, the active item and highlighted text, never a background or body text (D60); the two panel frames take `--ac-edge` and the composer takes it on focus; the tab bar, repository boxes and header rule are neutral (D68); the accent is the pure colour of the slider's hue (D66) and the diff's green and red never follow it; write every accent chroma as `calc(c*var(--ac-k))` so "No accent" (`--ac-k:0`) makes it neutral, and compact indicators use a single state dot (`.dot`, `.sx-dot`). Desktop session cards (D117) pair a state tint and border with a written status. A separate accent edge marks the selected chat.
- `skins.css` — skin materials, palettes and density. Both the document and an isolated `.appearance-sample` set `data-theme`, `data-base`, `data-skin`, `data-density` and `--skin-level` (0–1). Use the existing surface and radius tokens for new controls. Keep semantic status colours, code changes, media and touch targets independent of the selected skin.
- `components.css` — wireframe classes (`.btn .chip .pop .it .veil .modal .tog .chk .seg .dot .glyph .empty .ph` …) and the utilities below.
  Textareas with `.in` get multiline padding automatically. Use `.in.ta` for a 64px minimum height.
  Buttons give on press-down and settle on release. A button that waits for its result gets `disabled`, `aria-busy` and a
  label ending in "…": the shared style keeps it lit. Do not add a busy style of your own.
- `settings.css` — grouped settings surfaces, controls and responsive navigation. Use `.settings-toolbar` for rows of actions, search and segmented controls. The shared SettingsPage owns the heading, width and centering.
- `panes.css` — pins workspace surfaces and hides incoming content, see `Pane` and `useHandover`.
- `app.css` — app-shell layout and the narrow-window breakpoint.
- Utilities: `.bare` (unstyled button), `.rel`, `.min0`, `.gap-1/-1h/-2/-3`, `.mt-2`, `.scroll`, `.scroll-x`, `.pre-wrap`, `.m0`, `.ttl.plain` (sans title in a mono card), `.glyph.l` (36px tile), `.modal.w-s/w-m/w-l/w-xl` (460/520/580/640 px; not `.xl`, which is a type size), `input.bare` (text cursor), `.veil.top`.
- Inline `style` only for dynamic values (positions, `--v`, `--pc`).

## Components
| Name | File | Use it for | Key props |
|---|---|---|---|
| `Icon` | Icon.tsx | Any wireframe icon | `name`, `size?: 's'\|'l'` |
| `FileIcon` | FileIcon.tsx | Decorative file type mark beside a file name or as a preview placeholder | `kind`, `path`, `size?: 16\|40` |
| `Avatar` | Icon.tsx | The agent's logo (`logos.ts`), or our monogram for Kimi | `provider`, `size?` |
| `providerHue` / `providerVar` | Icon.tsx | Provider colour class (`cl`) / CSS value (`var(--p-cl)`) | `provider` |
| `ProviderDot` | ProviderDot.tsx | Tiny hued provider dot (`.pdot`) | `provider` |
| `Orb` | Orb.tsx (shapes: `orb.ts`) | What the open agent does, as a ball of dots that changes shape: thinking, tool, writing (these move), waiting, done, failed, at rest (these stand still). In place of a running lamp, one per screen; decorative, colour = text colour | `shape`, `className` |
| `points`, `markCamera` | markGeometry.ts | The Cadre mark as points in space, for the welcome, the workspace entrance and the signed-in film | — |
| `Dot` | Dot.tsx | Status dot; decorative, say the state in text too | `tone: run\|wait\|done\|idle\|err\|warn\|ok\|cold` |
| `Modal` | Modal.tsx | Any centered dialog; Escape and backdrop close it | `title`, `onClose`, `footer?`, `glyph?`, `glyphTone?`, `lead?` (header content before the title), `actions?` (header content after the title, top right: Copy, Archive …; the footer keeps only confirm and cancel), `danger?`, `size?: s\|m\|l\|xl`, `width?`, `closeButton?`, `bare?` (children fill it, no header), `className?`, `testId?` |
| `ConfirmModal` | Modal.tsx | Yes/no question (archive, close, quit, revoke …) | `title`, `body`, `confirmLabel`, `onConfirm`, `onCancel`, `danger?`, `busy?`, `confirmDisabled?` (allow cancellation while waiting for eligibility), `origin?` (as in `Modal`), `glyph?`, `testId?`, `confirmTestId?` |
| `Popover` | Popover.tsx | `.pop` dropped under its trigger inside a `.rel` wrapper; pair with `usePopover` | `width`, `align?`, `maxHeight?`, `testId?` |
| `PortalPopover` | Popover.tsx | Popover under an anchor or at a point (next to a context menu), rendered in the app window so clipping panels can't cut it; at a point it is measured and kept inside the window; placed again when the window is resized | `anchor` or `at: {x, y}`, `from?` (the part of the anchor to open at), `width`, `onClose`, `onEscape?` (separate dismissal with keyboard focus return), `fit?` (height it needs: opens above when it does not fit below, scrolls inside the window), `align?`, `className?`, `testId?` |
| `Menu` | Popover.tsx | Action menu at a point (context menu) or under an anchor; arrow keys, Home/End, first letter, Escape, blur close | `items: {label, run, hint?, icon?, danger?, disabled?, testid?, divider?, heading?, mark?, checked?}[]` (`hint`: secondary text such as a path; `heading`: a caption above this item and the ones after it; `mark`: drawn instead of `icon`; `checked`: one of a set, the current one), `at?` or `anchor?`, `onClose`, `width?`, `label?` |
| `Toggle` | controls.tsx | On/off switch (`role=switch`) | `on`, `onChange`, `label`, `showLabel?` to make the visible label part of the clickable switch row, `size?: 's'`, `disabled?` |
| `SwitchFailed` | controls.tsx | Under a switch whose save failed | `failed` |
| `Checkbox` | controls.tsx | Wireframe checkbox (`.chk`) | `on`, `onChange`, `label`, `disabled?` |
| `ChoiceRow` | controls.tsx | Selectable option row (`.choice`): radio or checkbox mark, label, description; the row is the button | `on`, `onClick`, `multi?`, `label`, `description?`, `trailing?`, `title?`, `disabled?`, `testId?` |
| `Segmented` | controls.tsx | One-of-n switch (`.seg`). Use `size="navigation"` for equal-width view tabs. Settings gives all switches equal columns automatically. | `value`, `options: {value, label, icon?, title?, testid?}[]`, `onChange`, `ariaLabel`, `size?`, `disabled?` |
| `HueSlider` | HueSlider.tsx | Rainbow accent-hue slider with drag, arrow-key and reset controls | `value`, `defaultValue`, `onChange`, `label?` |
| `IconButton` | controls.tsx | Icon-only button; `label` is required (aria-label + tooltip) | `icon`, `label`, `ghost?`, `size?: 's'`, `ref?`, button props |
| `SettingsGroup` | layout.tsx | A settings section with a heading and one shared surface. Use `SettingsRow` for label/control pairs and `.settings-block` for vertical content. | `title`, `action?` (one control beside the title), `children` |
| `SettingsRow` | layout.tsx | One setting: name, optional hint, control on the right. Leave `hint` out when the name says it. | `label`, `hint?`, `icon?`, `children`, `control?` (a native field: the row is its label), `testId?` |
| `Pane` | Pane.tsx | Every workspace surface (the sheet between the wallpaper and a screen). Never write `className="panel"` in a screen. A pane cannot fade, clip or move: `panes.css` pins it, because the wallpaper shows wherever it is not. Only its width may change. | `as?: section\|aside\|div\|button`, `className?`, element props |
| `Panes` | Pane.tsx | The row or stack panes stand in, pinned the same way | `className?`, element props |
| `WorkspacePane` | Pane.tsx | One persistent main surface for views that share a space. Mount it above conditionals and put session keys on the content inside. It keeps the skin colour and backdrop blur during animations. | `children` |
| `PaneSibling` | Pane.tsx | A rail or overlay owned by a view inside `WorkspacePane`. It renders alongside the surface, outside its clipping and blur. | `children` |
| `PaneContent` | Pane.tsx | What a pane shows now. Replace it inside a mounted `Pane` rather than swapping panes. With `origin` it unfolds from what the pointer opened | `origin?`, `duration?`, element props |
| `PanelHeader` | layout.tsx | Panel title row (`.ph`) with optional back button | `title`, `onBack?`, `backLabel?`, `actions?` |
| `Disclosure` | layout.tsx | Collapsible group with a count | `label`, `meta?`, `warn?`, `open`, `onToggle`, `keepMounted?` to preserve drafts |
| `SetupPanel` | SetupPanel.tsx | Centered setup card for consent and connection recovery | `title`, `description`, `footer?`, children |
| `StatusNote` | StatusNote.tsx | Inline progress or an outcome with a live announcement | `title`, `tone?: info\|busy\|ok\|warn\|error`, children |
| `Empty` | layout.tsx | Empty / loading / error state filling its parent | `children`, `tone?: t2\|t3`, `icon?`, `iconTone?: warn\|bad`, `title?`, `action?` |
| `Glyph` | layout.tsx | Icon on a tinted tile (52px, or 36px with `size="l"`) | `icon`, `tone?: warn\|bad`, `size?` |
| `RollingNumber` | RollingNumber.tsx | Every count that changes now and then while it is on screen (usage, badges, files, sub-agents): its digits roll to the new value. Not for clocks and countdowns, identifiers, or rows of long lists. In a flex parent with a gap (`.btn`, `.chip`) wrap label and number in one `<span>` | `value` (number or formatted string); a `key` when the place can show another thing's count |
| `Meter` | Meter.tsx | Usage-limit bar line; the bar is coloured by `tone` (how much is left), not by provider | `label`, `pct \| null`, `tone: ok\|warn\|bad\|none`, `resetLabel?` (pre-formatted), `title?`, `old?` |

## Hooks (`hooks/`)
| Name | Use it for | Signature |
|---|---|---|
| `useEscape` | Close a layer on Escape. Capture phase, so a focused terminal never sees it; layers stack and only the newest one closes; an Escape that ends an IME composition is left alone | `useEscape(onEscape, active = true)` |
| `usePopover` | Open state + ref for an inline popover; outside click and Escape close it | `usePopover<T>() → {open, setOpen, toggle, ref}` |
| `useHandover` | Keep a pane's content on screen until its replacement is ready (Preview documents). The newcomer loads hidden with `data-incoming` | `useHandover(value, key, waits) → {shown, ready(key)}` |
| `useReady` | Report that a newcomer has something to see | `useReady(onReady, done)` |
| `useDialogFocus` | Mounted once by the shell: focus into every `.veil`, Tab trap, focus return | `useDialogFocus()` |
| `useFocusReturn` | Give focus back when an overlay (usage details, terminal drawer) closes | `useFocusReturn(open, insideSelector)` |
| `useMedia` | Match a media query | `useMedia(query) → boolean` |
| `useNow` | Tick for countdowns and relative times; stands still while the page is hidden | `useNow(ms, active = true) → epoch ms` |
| `usePref` / `readPref` / `writePref` | Subscribed localStorage values shared across consumers, with an in-memory fallback | `usePref(key, fallback, parse?) → [value, set]` |
| `useDragResize` | Panel resized by dragging a grip; commits once on release | `useDragResize({initial, clamp, onCommit, direction?, measure?}) → {size, setSize, dragging, handleProps}` |

Pure helpers: `position.ts` (`belowAnchor`, `nearAnchor`, `atPoint`) places floating boxes inside the app window; `nearAnchor` flips a menu above its button and caps its height so it scrolls.

## Spatial feedback
Panes stand still and their content moves. Give `PaneContent` or `Modal` the pointer's source rectangle as `origin`, and `null` for keyboard opens. `useReveal` stays inside the kit.
`npm run build && npx electron scripts/test-panes.mjs` reads every painted frame while it opens documents, tabs and sidebars, and fails when the wallpaper shows through a pane or a pane stands in anything but `Panes`.
An origin-aware `Modal` portals to the app window so a scrolling ancestor cannot clip the dialog.
Call `useFoldMotion().prepare` before an explicit fold to animate a compact group without animating automatic tree changes.
`motion.css` owns shared timing, pending-message animation, and inline popover entrances.
Anchored `Menu` and `PortalPopover` entrances use Web Animations in `Popover.tsx` with their own timing.
Respect reduced motion in both CSS and Web Animations.
`PairBridge` connects the computer and phone during word matching. Set `paired` only after confirmation.

`SplitPane.tsx` provides useSplitPane and PaneGrip for resizable workspace panels. The grip supports pointer capture, arrows, Home/End and double-click reset. The host tracks its actual space and preserves the preferred size across temporary constraints.

Menu uses the app container. Modal renders inline by default. Supply an `origin` to portal to the app container and avoid clipping by scrolling ancestors. Use `origin={null}` to portal without an animation origin.
