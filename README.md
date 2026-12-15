# signalk-plotterext-bus

Reference implementation of the **Signal K plotter extension bus** — the
message protocol between a chartplotter host application (e.g. Freeboard-SK)
and extension iframes (panels, widgets, background runtimes) provided by
Signal K server plugins via the `plotterExtensions` resource type.

The **documented wire format below is the contract**; this package is a
convenience. Any conforming implementation interoperates.

## Install

```sh
npm install signalk-plotterext-bus
```

- Extensions import `signalk-plotterext-bus/extension`.
- Hosts import `signalk-plotterext-bus/host`.

## Wire Format

Every message is a JSON-RPC 2.0 object inside a routing envelope, sent with
`postMessage` (window-to-iframe or `MessageChannel`):

```json
{ "bus": "plotterExt/1", "msg": { "jsonrpc": "2.0", "...": "..." } }
```

The `bus` field identifies protocol and major version so frames can ignore
unrelated `postMessage` traffic.

Every message is plain JSON, with **one exception**: the params of
`overlay.frame` carry an `ImageBitmap` in `image`, and the sender lists it in
the `postMessage` **transfer list** (`postMessage(envelope, { targetOrigin,
transfer: [image] })` on a window, `port.postMessage(envelope, [image])` on a
`MessagePort`), so the frame is moved rather than copied. A receiver must accept
that one non-JSON value in that one place; everything else stays JSON.

### Calls

A call is a JSON-RPC request with a fresh per-call correlation `id` (never
correlate by method name — concurrent calls to the same method must not
collide):

```json
{ "jsonrpc": "2.0", "id": "ab12-1", "method": "state.get", "params": { "keys": ["path"] } }
```

Exactly one response per request, `result` and `error` mutually exclusive:

```json
{ "jsonrpc": "2.0", "id": "ab12-1", "result": { "values": { "path": "navigation.speedOverGround" } } }
{ "jsonrpc": "2.0", "id": "ab12-1", "error": { "code": -32602, "message": "…", "data": { "reason": "INVALID_PARAMS" } } }
```

Protocol errors use the JSON-RPC reserved codes (`-32601` method not found,
`-32602` invalid params, `-32603` internal). Host API errors use
implementation-defined codes (this package defaults to `-32000`) and put a
stable string identifier in `error.data.reason`. Callers apply timeouts and
discard the pending-call entry when one fires.

### Events

An event is a JSON-RPC *notification* (no `id`); its `method` is a
hierarchical dot-separated event name:

```json
{ "jsonrpc": "2.0", "method": "sk.navigation.speedOverGround", "params": { "path": "navigation.speedOverGround", "value": 3.6 } }
```

`postMessage` is point-to-point, so hosts only forward events a context has
subscribed to via `events.subscribe` / `events.unsubscribe`. Subscription
patterns use eventemitter2-style wildcards: `*` matches exactly one segment,
`**` matches zero or more segments (`map.*`, `sk.navigation.**`).

### Connection establishment

1. The **caller** sends the notification `bus.ready` (repeating every ~250 ms
   until answered, in case the host attaches late). The caller is normally an
   extension iframe; in a **reverse-embedding** setup it is the application
   embedding the plotter (see *Embedding hosts* below). A caller may include an
   optional `id` in the `bus.ready` payload — the host adopts it as `context.id`
   when configured to (`adoptCallerId`), otherwise ignores it.
2. The host replies with the notification `bus.handshake`:

```json
{
  "jsonrpc": "2.0",
  "method": "bus.handshake",
  "params": {
    "host": "freeboard-sk",
    "hostVersion": "2.14.0",
    "apiVersion": "1",
    "capabilities": ["widgets", "panels.iframe", "signalk.stream"],
    "context": { "kind": "widget", "id": "gauge", "instanceId": "…", "targetInstance": null }
  }
}
```

`context.kind` is `panel`, `widget`, `window`, `background` or `embedding-host`.
A `window` context (capability `windows`) also carries `windowId` and the
`params` the window was opened with.

### Embedding hosts (reverse embedding)

The roles above are symmetric in the transport: the **host** owns the API
methods/events and the **caller** invokes them. Normally the plotter is the host
and the top-level page, embedding each extension in a child iframe. The bus also
supports the reverse — the plotter runs inside an iframe embedded by another
application (an "embedding host") that drives it as a caller. The plotter stays
the API host but now directs its port at `window.parent`; the embedding host is
the caller and initiates the handshake, and identifies itself with an `id` in
its `bus.ready` payload. Construct the host side with `adoptCallerId: true` so it
uses that id as `context.id` (`kind: 'embedding-host'`); connect the caller with
`connectExtension({ port, id })`. The wire format is otherwise identical.

### Built-in methods

Implemented by `HostConnection` automatically:

| Method | Params | Result |
| --- | --- | --- |
| `events.subscribe` | `{ patterns: string[] }` | `{ subscriptionId }` |
| `events.unsubscribe` | `{ subscriptionId }` | `{}` |

`events.publish` (`{ topic, params?, scope? }` → `{}`, capability
`events.publish`) is **not** built in: routing an extension's event to other
contexts needs the host's view of every connection. A host implements it by
validating with the exported `parsePublishParams(params)` (applies the default
`scope: 'all'`, throws `events.badRequest`) and calling `publish(topic, params)`
on each connection in scope — all of them, or only the publishing extension's.
A `publish` (or deprecated `sendMessage`) button action is the same operation.

Host API methods (`state.*`, `signalk.*`, `map.*`, `route.*`, `chart.*`, …) are
supplied by the embedding host application; see the plotter extension
specification for the vocabulary. The client exposes typed convenience wrappers
for some of them (`client.state`, `client.signalk`, `client.route`,
`client.chart`, `client.map`, `client.actions`, `client.buttons`, …); all are
equally reachable through the generic `client.call(method, params)`.

### Route error reasons

A failing `route.*` host method rejects with a JSON-RPC error whose
`error.data.reason` is one of the stable `RouteErrorReason` strings (exported
from the package). Treat `reason` as the contract; the human-readable `message`
may change.

| `reason` | Meaning |
| --- | --- |
| `routes.unknownId` | No visible route has the supplied `routeId`. |
| `routes.badRef` | `route.show(ref)` was given a ref that resolves to no stored route. |
| `routes.badRequest` | Malformed params — e.g. fewer than two points, a non-numeric `position`, non-string name/description metadata, or an `href` that is not a waypoint reference (`/resources/waypoints/<id>`). |
| `routes.saveFailed` | The host attempted to persist the route but the server rejected the write. Distinct from `saveCancelled`. |
| `routes.deleteFailed` | The host attempted to delete the stored route but the server rejected the request. |
| `routes.saveCancelled` | The user dismissed the host's save dialog without saving. |
| `routes.notSupported` | The host does not implement this route operation. |

### Chart error reasons

A failing `chart.*` host method rejects with a JSON-RPC error whose
`error.data.reason` is one of the stable `ChartErrorReason` strings (exported
from the package).

| `reason` | Meaning |
| --- | --- |
| `charts.unknownId` | No managed chart has one of the supplied ids. |
| `charts.badRequest` | Malformed params — e.g. a missing `ids` array, a non-boolean `visible`, or an out-of-range `opacity`. |
| `charts.notSupported` | The host does not implement this chart operation. |
| `charts.notTemporal` | `chart.setTime` named a managed chart that has no time dimension (sub-capability `charts.time`). |

### Night-mode error reasons

A failing `nightMode.*` host method rejects with a JSON-RPC error whose
`error.data.reason` is one of the stable `NightModeErrorReason` strings.

| `reason` | Meaning |
| --- | --- |
| `nightMode.badRequest` | Malformed params — e.g. a non-boolean `enabled`/`auto`, or neither field present. |
| `nightMode.notSupported` | The host does not implement night mode. |

### Display error reasons

A failing `display.*` host method rejects with a JSON-RPC error whose
`error.data.reason` is one of the stable `DisplayErrorReason` strings.

| `reason` | Meaning |
| --- | --- |
| `display.notSupported` | The host does not implement the `display` capability. |

### Window error reasons

A failing window method (`ui.openWindow`, `ui.updateWindow`, `ui.focusWindow`,
`ui.closeWindow`, `ui.listWindows`) rejects with a JSON-RPC error whose
`error.data.reason` is one of the stable `WindowErrorReason` strings.

| `reason` | Meaning |
| --- | --- |
| `windows.badRequest` | Malformed params — e.g. a bad `geometry` or `anchor`, or a modal window asked to hide. |
| `UNKNOWN_PANEL` | No iframe panel with that id in the caller's manifest (as for `ui.openPanel`). |
| `windows.unknownId` | No open window with that id belongs to the caller's extension. |
| `windows.limit` | The host will not open more windows. |
| `windows.modalOpen` | Another modal window is already open. |
| `windows.notSupported` | The host does not implement windows. |

### Panel error reasons

`ui.listPanels` rejects with a JSON-RPC error whose `error.data.reason` is the
`PanelErrorReason` string `panels.notSupported` when the host does not
implement panel state.

### Reload error reasons

A failing `ui.reload` rejects with a JSON-RPC error whose `error.data.reason`
is one of the stable `UiReloadErrorReason` strings.

| `reason` | Meaning |
| --- | --- |
| `ui.badRequest` | Malformed params — a non-boolean `hard`. |
| `ui.notAllowed` | Called from a `background` context. A runtime that reloaded the page whenever it loaded would reload it without end. |
| `ui.notSupported` | The host does not implement `ui.reload`. |

### Overlay error reasons

A failing `overlay.*` host method rejects with a JSON-RPC error whose
`error.data.reason` is an `OverlayErrorReason` string:

| Reason | Meaning |
|---|---|
| `overlays.unknownId` | An id names no overlay of the caller's extension. |
| `overlays.badRequest` | Missing or invalid params — e.g. an `image` that is not an `ImageBitmap`, a size that does not match its request, a method used on the wrong kind of overlay, or a source or layer id the overlay's style does not have. |
| `overlays.unsupported` | A data-overlay change the host cannot draw (`overlay.setLayer`); the layer stays as it was. |
| `overlays.notSupported` | The host does not implement the capability for the overlay's kind (`overlays.image` or `overlays.data`). |

A **refused frame is a result, not an error**: `overlay.frame` resolves with
`{ accepted: false, reason }`, where `reason` is an `OverlayFrameRefusal` —
`overlays.superseded` (a newer request replaced the one it answers) or
`overlays.throttled` (the host dropped a live frame to keep its pace).

### Publish error reasons

`events.publish` rejects with a JSON-RPC error whose `error.data.reason` is the
`PublishErrorReason` string `events.badRequest`: a missing or empty `topic`, a
`topic` containing `*` or in the `bus.*` namespace, or an unknown `scope`.

### Action and button error reasons

`actions.setVisibility` and `buttons.setVisibility` reject with a JSON-RPC
error whose `error.data.reason` is an `ActionErrorReason` or
`ButtonErrorReason` string:

| `reason` | Meaning |
| --- | --- |
| `actions.badRequest` / `buttons.badRequest` | Malformed params — `ids` not a list of strings, or `visible` not a boolean. |
| `actions.unknownId` / `buttons.unknownId` | An id that is not an action (button) of the caller's manifest; nothing is changed. |
| `actions.notSupported` / `buttons.notSupported` | The host does not implement `actions` (`buttons.visibility`). |

`buttons.decorate` rejects with the same `ButtonErrorReason` strings. Its
`buttons.badRequest` also covers a call with no decoration, a `style` that is
not `normal`, `active`, `warning` or `alarm`, a colour that is not a `#rrggbb`
string, and a `badge` that is not a whole number `0` or more;
`buttons.notSupported` means the host does not implement `buttons.decorations`.
A call that fails changes nothing.

### Map pick error reasons

`map.pick` rejects with a JSON-RPC error whose `error.data.reason` is a
`MapErrorReason` string. `map.cancelPick` does not fail: it resolves whether or
not the pick is still on.

| `reason` | Meaning |
| --- | --- |
| `map.badRequest` | Malformed params — e.g. a `targets` that is not a list, or names no kind the host supports. |
| `map.pickBusy` | The user is in a modal interaction (drawing, measuring, editing) that a pick must not interrupt. |
| `map.notSupported` | The host does not implement `map.pick`. |

### Resource display error reasons

`resources.show` and `resources.hide` (capability `resources.display`) reject
with a JSON-RPC error whose `error.data.reason` is a
`ResourceDisplayErrorReason` string. Both resolve to `{}`; an id that names no
existing resource is ignored, not rejected.

A host that also has `resources.displayMatch` accepts, on `resources.show`,
`match` (a non-empty, AND-combined array of `ResourceMatchCondition`s in the
`resources.setFilter` grammar, with or without `ids`) and `exclusive: true`
(display exactly the selection), and on either call `all: true` (everything on
`show`, nothing on `hide`). `match` and `all` are standing choices: they apply
to resources the host loads, or that are created or edited, after the call. For
each resource the latest choice that applies wins; `all` and `exclusive` are
resets. Both calls still resolve to `{}`.

| `reason` | Meaning |
| --- | --- |
| `resources.badRequest` | Malformed params — a missing or non-string `type`; `ids` that is not a non-empty array of strings; none of `ids`, `match` or `all`; `match` that is not a non-empty array of valid conditions; `all` that is not `true` or is combined with `ids`, `match` or `exclusive`; `match` or `exclusive` on `hide`. |
| `resources.typeNotSupported` | The host cannot carry out this call for this type; `error.data.type` names it. A host that can only switch a type on or off as a whole accepts `show` and rejects `hide` and an `exclusive` `show` with this. |
| `resources.notSupported` | The host does not implement `resources.display`. |

### Resource-group error reasons

A failing `resourceGroup.*` host method rejects with a JSON-RPC error whose
`error.data.reason` is one of the stable `ResourceGroupErrorReason` strings.

| `reason` | Meaning |
| --- | --- |
| `resourceGroups.unknownId` | No group with that id (including when the server has no `groups` collection). |
| `resourceGroups.fetchFailed` | The group could not be read for another reason. |
| `resourceGroups.badRequest` | Malformed params — a missing or non-string `id` — or a group whose lists are not arrays of strings. |
| `resourceGroups.notSupported` | The host does not implement resource groups. |

## Usage — extension side

```js
import { connectExtension } from 'signalk-plotterext-bus/extension'

const client = await connectExtension()
console.log(client.context)           // { kind: 'widget', id: 'gauge', instanceId: '…' }

// Per-instance configuration
const { path } = await client.state.get(['path'])

// Live Signal K data, relayed by the host
const stop = await client.signalk.subscribe([path], (ev) => {
  render(ev.value)
})

// React to configuration changes made by the config panel
await client.subscribe(['state.changed'], async () => {
  const values = await client.state.get()
  reconfigure(values)
})

// A per-device choice (capability `state.storage`): stays in this browser,
// separate from the values that follow the user
await client.state.set({ titleBars }, { scope: 'extension', storage: 'device' })

// Visible routes (capability `routes`)
if (client.hasCapability('routes')) {
  // A route needs at least two points (one segment).
  const { routeId } = await client.route.create({
    name: 'Plan A',
    points: [{ position: [-80.1, 25.7] }, { position: [-80.2, 25.8] }]
  })
  await client.subscribe(['route.**'], async (name) => {
    if (name === 'route.dirty') reseed(await client.route.get(routeId))
  })
  console.log(await client.route.list())
}

// Chart layers (capability `charts`) — a lightweight facade over the charts
// the host already manages. No creating or deleting; only show/hide, opacity
// and stacking order.
if (client.hasCapability('charts')) {
  const charts = await client.chart.list() // in display order, topmost first
  // `visible` means selected, not necessarily drawn: a chart is drawn only
  // between `displayMinZoom ?? minZoom` and `displayMaxZoom ?? maxZoom`.
  const { zoom } = await client.map.getView()
  const drawn = charts.filter(
    (c) =>
      c.visible &&
      zoom >= (c.displayMinZoom ?? c.minZoom ?? 0) &&
      zoom <= (c.displayMaxZoom ?? c.maxZoom ?? Infinity)
  )
  // Turn one or more charts on/off in a single batch call.
  await client.chart.setVisibility([charts[0].id], true)
  // Follow changes from any origin (including the host's own chart controls).
  await client.subscribe(['chart.**'], async () => {
    render(await client.chart.list())
  })
}

// Time-varying charts (sub-capability `charts.time`) — scrub a weather radar
// or satellite chart through its frames; `null` returns it to live.
if (client.hasCapability('charts.time')) {
  const radar = (await client.chart.list()).find((c) => c.time)
  if (radar) await client.chart.setTime([radar.id], '2026-09-18T13:35:00Z')
}

// Night mode (capability `nightMode`) — match the host's night-vision display.
if (client.hasCapability('nightMode')) {
  const { enabled } = await client.nightMode.get()
  applyTheme(enabled ? 'night' : 'day')
  // Follow changes from any origin (an extension's set, the host's own toggle,
  // or the server's environment.mode flipping while `auto` is on).
  await client.subscribe(['nightMode.changed'], (_name, { enabled }) => {
    applyTheme(enabled ? 'night' : 'day')
  })
  // Force on / force off / follow the server:
  // await client.nightMode.set({ enabled: true })   // force on (auto -> false)
  // await client.nightMode.set({ auto: true })       // follow environment.mode
}

// Reload the host's page (capability `ui.reload`) — a refresh control for a
// touch-only or kiosk display. Only on the user's own tap: the reload unloads
// every extension context. `hard: true` bypasses the host's offline copy.
if (client.hasCapability('ui.reload')) {
  refreshButton.onclick = () => client.reload({ hard: true })
}

// Panel look (capability `display`) — draw the widget's card like the host's
// own panels: the host's light/dark theme, and the background opacity the user
// chose for every panel on the chart (null: keep the widget's own look).
if (client.hasCapability('display')) {
  const apply = ({ panelOpacity, colorScheme }) => {
    document.documentElement.style.colorScheme = colorScheme
    setCardOpacity(panelOpacity ?? MY_DEFAULT_OPACITY) // card background only
  }
  apply(await client.display.get())
  await client.subscribe(['display.changed'], (_name, state) => apply(state))
}

// Floating windows (capability `windows`) — show one of this extension's
// iframe panels over the chart. Geometry is a request; the returned state has
// the actual bounds. The window's page reads `client.context.params`.
if (client.hasCapability('windows')) {
  const w = await client.windows.open({
    panel: 'viewer',
    params: { app: '/signalk-wifish/' },
    geometry: { anchor: 'bottom-right', offset: { x: 16, y: 16 }, width: 480, height: 240 },
    userClose: 'hide', // the close control hides it; it keeps running
    restoreKey: 'sounder' // reopen where the user left it
  })
  await client.subscribe(['window.closed'], (_name, { windowId, reason }) => {
    if (windowId === w.windowId && reason === 'user') forget(windowId)
  })
  // await client.windows.update({ windowId: w.windowId, visible: true })
  // await client.windows.list(); client.windows.focus(id); client.windows.close(id)
}

// Panel visibility (capability `panels.state`) — a keepAlive panel stays loaded
// while closed; pause work nobody can see. Every context of the extension gets
// `panel.state`, so filter on the panel id. Subscribe first, then list.
if (client.hasCapability('panels.state')) {
  const self = client.context.id
  await client.subscribe(['panel.state'], (_name, state) => {
    if (state.panel === self) state.visible ? resume() : pause()
  })
  const mine = (await client.panels.list()).find((p) => p.panel === self)
  if (mine && !mine.visible) pause()
}

// Image map overlay (capability `overlays.image`) — in a background runtime.
// The host asks for frames; answer each with one transferred ImageBitmap,
// keeping one frame in flight. Draw north-up in Web Mercator (see the spec).
if (client.hasCapability('overlays.image')) {
  let latest = null, busy = false
  const draw = async () => {
    if (busy || !latest) return
    busy = true
    const req = latest
    const image = await render(req) // e.g. a Worker: OffscreenCanvas.transferToImageBitmap()
    const res = await client.overlays.frame({
      overlayId: req.overlayId, requestId: req.requestId, extent: req.extent, image
    })
    busy = false
    if (!res.accepted || latest !== req) draw()
  }
  await client.subscribe(['overlay.request'], (_name, req) => { latest = req; draw() })
  await client.subscribe(['overlay.state'], (_name, s) => {
    if (!s.visible || s.suspended) releaseGpu()
  })
}

// Data map overlay (capability `overlays.data`) — the host draws the layer from
// the style and tiles the manifest names; any context changes it while shown.
if (client.hasCapability('overlays.data')) {
  // a ramp that follows the draft: literal stops, rebuilt and re-sent
  await client.overlays.setLayer({
    overlayId: 'depth', layer: 'shading',
    paint: { 'color-relief-color': rampFor(draft) }
  })
  await client.overlays.setState('depth', { unitFactor: 3.28084 }) // global-state
  await client.overlays.refresh({ overlayId: 'depth', source: 'depth', tiles: [[16, 18129, 28465]] })
  await client.overlays.setData({ overlayId: 'depth', source: 'soundings', upsert: [feature] })
  const [depth] = await client.overlays.list()
  if (depth.skippedLayers?.length) console.warn('host skipped', depth.skippedLayers)
}

// Chart viewport (capability `map`) — follow where the user is looking instead
// of polling. `map.view` fires once the pan/zoom settles, from any origin.
if (client.hasCapability('map')) {
  await client.subscribe(['map.view'], (_name, view) => refresh(view))
  refresh(await client.map.getView()) // seed; same shape as the event
  // await client.map.center([-80.19, 25.77], 13)
  // await client.map.fitBounds([-80.5, 25.5, -80.0, 26.0])
}

// Boxes are [west, south, east, north] with longitudes in [-180, 180]; a view
// around 180° has west > east, so don't take `east - west` as its width.
import { boundsLonSpan, boundsContainsLon, normalizeBounds } from 'signalk-plotterext-bus/extension'
// boundsLonSpan([175, -21, -175, -13])          // 10
// boundsContainsLon([175, -21, -175, -13], 179) // true
// normalizeBounds([175, -21, 185, -13])          // [175, -21, -175, -13] — from a map library's unwrapped box

// Show or hide one stored resource (capability `resources.display`) without
// touching the rest of its type. Create/edit/delete through the server's
// resources API; then show the new id, since the user may have narrowed the
// type's display to a chosen few. Routes and charts are accepted too, but have
// richer interfaces in `client.route` and `client.chart`.
if (client.hasCapability('resources.display')) {
  await client.resources.show('waypoints', [newWaypointId])
  await client.resources.hide('notes', [noteId]) // may reject: resources.typeNotSupported
}

// Select by property (capability `resources.displayMatch`): display every
// marina waypoint that sells diesel, and no other waypoint, in one call. The
// choice stands: marinas the host loads later, as the user pans, follow it.
// `{ all: true }` on show/hide resets the type to everything or nothing.
if (client.hasCapability('resources.displayMatch')) {
  await client.resources.show('waypoints', {
    match: [
      { path: 'type', op: 'eq', value: 'custom:marina' },
      { path: 'feature.properties.diesel', op: 'eq', value: true }
    ],
    exclusive: true
  })
}

// Resource groups (capability `resourceGroups`) — switch the chart to a stored
// group. Create/edit/list groups through the server's resources API
// (/resources/groups); the bus only applies one.
if (client.hasCapability('resourceGroups')) {
  const { applied } = await client.resourceGroup.apply(groupId)
  // `applied` = the types the host acted on (best effort), e.g. ['routes', 'charts'].
  // Follow applies from any origin, including the user's own group picker:
  await client.subscribe(['resourceGroup.applied'], (_name, { id }) => highlight(id))
}

// Actions (capability `actions`) — manifest-declared entries the host offers in
// its own menus and popovers on chart targets. A panel or window the action
// loaded finds the choice in its handshake; already-loaded contexts get the
// `action.invoked` event. `target` is a MapTarget: `kind`, the selected
// `position`, and per kind `featurePosition`, `href`, `routeId`, `context` …
if (client.hasCapability('actions')) {
  const take = ({ actionId, target }) => logSight(actionId, target.featurePosition ?? target.position)
  if (client.context.invocation) take(client.context.invocation)
  await client.subscribe(['action.invoked'], (_name, inv) => take(inv))
  // actions that depend on the extension's own state; not persisted by the host
  await client.actions.setVisibility(['resolve-fix'], sessionActive)
}

// Handled Edit and Delete (capability `actions.handlers`) — an action whose
// manifest entry declares `"handles": "edit"` or `"delete"` runs from the host's
// own Edit or Delete control on the stored waypoints, notes, routes and regions
// it matches, instead of the host's editor or delete. The invocation carries
// `handles`; the host has changed nothing, so confirming and writing through the
// resources API are the extension's. Away from the chart (a list, a dialog)
// the target has no `position`: use `featurePosition` or fetch `target.href`.
const inv = client.context.invocation
if (inv?.handles === 'delete') confirmDelete(inv.target.href)
else if (inv?.handles === 'edit') openEditor(inv.target.href)

// Toolbar buttons that come and go (capability `buttons.visibility`)
if (client.hasCapability('buttons.visibility')) {
  await client.buttons.setVisibility(['stop-recording'], recording)
}

// Toolbar buttons that show state (capability `buttons.decorations`). `style`
// is drawn in the host's own colours; `colors` overrides them; `badge: 0`
// clears the count; `null` returns a decoration to its manifest value.
if (client.hasCapability('buttons.decorations')) {
  await client.buttons.decorate(['pending-sights'], { badge: pending.length })
  await client.buttons.decorate(['dead-reckoning'], { style: gnssPoor ? 'warning' : 'normal' })
}

// Ask the user to pick something (capability `map.pick`). The call returns at
// once; the answer is the `map.picked` event, sent only to this context.
if (client.hasCapability('map.pick')) {
  await client.subscribe(['map.picked'], (_name, picked) => {
    if (picked.cancelled) return resetUi(picked.reason) // user | extension | superseded | host
    setDestination(picked.target)
  })
  const { pickId } = await client.map.pick({ prompt: 'Select a waypoint or tap a spot', targets: ['waypoint', 'position'] })
  // await client.map.cancelPick(pickId)
}
```

Publish your own events (capability `events.publish`). Subscribers receive
them exactly like host events, the publisher included if it subscribed:

```js
if (client.hasCapability('events.publish')) {
  await client.publish('my-ext.refresh', { radius: 20 }, 'extension') // own extension only
  await client.publish('my-ext.results', { count: 12 })               // scope 'all' (default)
}
```

## Usage — host side

```js
import { HostConnection, windowPort } from 'signalk-plotterext-bus/host'

const conn = new HostConnection({
  port: windowPort(iframe.contentWindow),
  hostInfo: {
    host: 'my-plotter',
    hostVersion: '1.0.0',
    apiVersion: '1',
    capabilities: ['widgets', 'panels.iframe', 'signalk.stream']
  },
  context: { kind: 'widget', id: 'gauge', instanceId, targetInstance: null },
  methods: {
    'state.get': async ({ keys }) => ({ values: await loadState(instanceId, keys) }),
    'state.set': async ({ values }) => { await saveState(instanceId, values) },
    'signalk.subscribe': ({ paths }) => startRelay(conn, paths),
    'signalk.unsubscribe': ({ subscriptionId }) => stopRelay(subscriptionId)
  },
  onSubscriptionsChanged: (patterns) => updateUpstream(patterns)
})

// Later, from the host's data stream:
conn.publish('sk.navigation.speedOverGround', { path, value, timestamp })
```

Throw `RpcError` from method handlers to return structured errors:

```js
import { RpcError, RPC_ERRORS } from 'signalk-plotterext-bus/host'
throw new RpcError('unknown path', { code: RPC_ERRORS.INVALID_PARAMS, reason: 'UNKNOWN_PATH' })
```

## Conformance testing

The test suite drives a real `HostConnection` against a real
`connectExtension()` over a `MessageChannel` pair with no DOM. A host
implementing its own endpoint can reuse the same harness shape to verify
conformance.

```sh
npm test
```

## License

MIT
