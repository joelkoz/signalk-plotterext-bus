# Requirements: signalk-plotterext-bus

The authoritative implementation spec for this package. The wire format
itself is documented in `README.md`; this file defines what the
implementation must guarantee. When the two disagree, fix the code or the
docs in the same change.

## 1. Scope

Reference implementation of the plotter extension message bus:

- A routing envelope and JSON-RPC 2.0 message layer over `postMessage`.
- Wildcard event subscription semantics.
- A host-side connection class (`HostConnection`) managing one extension
  iframe context.
- An extension-side client (`connectExtension` / `ExtensionClient`).

Out of scope: manifest discovery, widget layout, capability policy, and any
host UI — those belong to host applications and to the plotter extension
specification (proposed to `SignalK/signalk-server` under
`docs/develop/rest-api/proposed/`).

## 2. Wire protocol invariants

- Envelope: `{ bus: 'plotterExt/1', msg: <JSON-RPC 2.0 object> }`. Anything
  else arriving on the transport is silently ignored (other libraries also
  use `postMessage`).
- Calls are JSON-RPC requests with a fresh per-call `id` nonce. Responses
  carry `result` XOR `error`. Exactly one response per request.
- Events are JSON-RPC notifications (no `id`); the notification `method` is
  a dot-separated event name.
- Error objects: JSON-RPC reserved codes for protocol errors
  (`-32601` method not found, `-32602` invalid params, `-32603` internal);
  implementation-defined codes elsewhere, with a stable string identifier in
  `error.data.reason` for programmatic handling.
- Wildcards in subscription patterns: `*` matches exactly one name segment,
  `**` matches zero or more segments, including mid-pattern.

## 3. Connection establishment

- The caller sends the `bus.ready` notification immediately on connect
  and repeats it (default every 250 ms) until answered or a timeout
  (default 10 s) rejects the connect promise. The `bus.ready` payload is
  optional and additive: `{ id? }`, a caller-asserted context id.
- The host answers every `bus.ready` with a `bus.handshake` notification
  carrying `{ host, hostVersion, apiVersion, capabilities, context }`.
- `context`: `{ kind: 'panel'|'widget'|'background'|'embedding-host', id,
  instanceId?, targetInstance?, targetWidget? }`. `instanceId` identifies a
  placed widget instance; `targetInstance`/`targetWidget` identify the widget a
  configuration panel was opened for.
- **Caller id adoption.** A host constructed with `adoptCallerId: true` uses the
  `id` from the `bus.ready` payload as `context.id` (falling back to its own
  configured id when the caller sends none). This serves `embedding-host`
  connections, where the host does not know the caller in advance. The default
  is false: the host-configured `context.id` is authoritative and the payload is
  ignored (the standard extension case).
- Either side may come up first; the retry loop makes load order irrelevant.

## 4. Host endpoint (`HostConnection`)

- Registers embedder-supplied method handlers plus the built-ins
  `events.subscribe` (`{ patterns: string[] } -> { subscriptionId }`) and
  `events.unsubscribe` (`{ subscriptionId } -> {}`); invalid params reject
  with `-32602`.
- `publish(eventName, params)` delivers a notification **only** when the
  context holds a matching subscription, and reports whether it delivered.
- Exposes the union of subscribed patterns and notifies the embedder on
  subscription changes (so upstream work can start/stop lazily).
- Method handler exceptions are converted to JSON-RPC error responses;
  `RpcError` passes through its code/reason/data, other errors map to
  `-32603` with their message.
- `close()` rejects all pending calls with `CONNECTION_CLOSED`, clears
  subscriptions, and detaches the transport.

## 5. Extension client (`ExtensionClient`)

- `call`, `notify`, and `subscribe(patterns, handler)` (which performs both
  local dispatch registration and the host-side `events.subscribe`, and
  returns an async unsubscribe that tears down both).
- `state.get(keys?, options?)` / `state.set(values, options?)` wrapping the
  host's `state.*` methods. `options` is a `StateScope` string or a
  `StateOptions` object `{ scope?, storage? }` (`StateStorage`: `'user'` |
  `'device'`, capability `state.storage`); only the fields given are sent.
- `signalk.subscribe(paths, handler)`: subscribes to `sk.<path>` events
  *and* calls the host's `signalk.subscribe`; the unsubscribe function
  reverses both. `signalk.put(path, value)` wraps `signalk.put`.
- `route.*` (capability `routes`): typed wrappers over the host's visible-route
  methods. Surface: `route.list()`, `route.create({ points (≥2),
  name?, description? })`, `route.show(ref)`, `route.get(routeId)`,
  `route.replace(routeId, points)`, `route.save(routeId, { name?, description?,
  dialog? })`, `route.hide(routeId)`, `route.delete(routeId)`. A point is
  `RoutePoint` `{ position, name?, description?, href? }`, where `href` links it
  to a saved waypoint (`/resources/waypoints/<id>`). A route carries
  `saved` (backed by a stored resource) and `dirty` (pending unsaved changes)
  flags; mutations are followed via `route.**` events
  (`route.visible`/`route.dirty`/`route.saved`/`route.hidden`, with `route.dirty`
  the conformance-floor re-snapshot signal). Failures reject with a stable
  `error.data.reason` from `RouteErrorReason` (`routes.unknownId`/`badRef`/
  `badRequest`/`saveFailed`/`deleteFailed`/`saveCancelled`/`notSupported`
  — see the README "Route error reasons" table); a server-rejected persist is
  `routes.saveFailed`, distinct from the user-cancel `routes.saveCancelled`.
  Authoritative method/event contract lives in the Plotter Extensions API spec
  ("Live routes").
- `chart.*` (capability `charts`): typed wrappers over the host's chart-layer
  management — a lightweight facade, **not** a chart provider (no
  create/add/delete of sources). Surface: `chart.list()` → `ChartLayer[]` in
  display order (index 0 topmost), `chart.setVisibility(ids, visible)`,
  `chart.setOpacity(ids, opacity)`, `chart.setOrder(order)` (all batch;
  `setOrder` is host-clamped). `visible` means *selected for display*, not
  *drawn now*: `minZoom`/`maxZoom` are the chart's own zoom range, and the
  optional `displayMinZoom`/`displayMaxZoom` the range the host draws it at,
  present only where it differs (both a snapshot; no event follows a change).
  Changes are followed via `chart.**` events
  (`chart.visibility`/`chart.opacity`/`chart.order`), emitted for every change
  regardless of origin (including the host's own chart controls). Failures reject
  with a stable `error.data.reason` from `ChartErrorReason`
  (`charts.unknownId`/`badRequest`/`notSupported` — see the README "Chart error
  reasons" table). Authoritative method/event contract lives in the Plotter
  Extensions API spec ("Chart layers").
- `nightMode.*` (capability `nightMode`): typed wrappers over the host's
  night-vision display state. Surface: `nightMode.get()` → `NightModeState`
  (`{ enabled, auto }`) and `nightMode.set({ enabled?, auto? })`. Three effective
  states — force on (`{ enabled: true }`), force off (`{ enabled: false }`),
  follow the server (`{ auto: true }`); setting `enabled` implies `auto: false`.
  Changes are followed via the `nightMode.changed` event (`NightModeChangedEvent`),
  emitted for every change regardless of origin (an extension's set, the host's own
  toggle, or the server's `environment.mode` flipping while `auto` is on). Failures
  reject with a stable `error.data.reason` from `NightModeErrorReason`
  (`nightMode.badRequest`/`notSupported`). Authoritative method/event contract lives
  in the Plotter Extensions API spec ("Night mode").
- `display.*` (capability `display`): a typed read of how the host draws the
  panels on its chart. Surface: `display.get()` → `DisplayState`
  (`{ panelOpacity: number | null, colorScheme: 'light' | 'dark' }`). Read-only:
  the user chooses it in the host. Changes are followed via the `display.changed`
  event (`DisplayChangedEvent`), which carries the full state whenever either field
  changes. Failures reject with a stable `error.data.reason` from
  `DisplayErrorReason` (`display.notSupported`). Authoritative method/event
  contract lives in the Plotter Extensions API spec ("Panel appearance").
- `windows.*` (capability `windows`): typed wrappers over the host's floating
  windows — an extension's iframe panels shown over the chart, each its own
  `window` context (`HandshakeContext.windowId` + `params`). Surface:
  `windows.open(WindowOpenParams)` → `WindowState`, `windows.update(WindowUpdateParams)`
  → `WindowState`, `windows.focus(windowId?)`, `windows.close(windowId?)` and
  `windows.list()` → `WindowState[]`, over `ui.openWindow` / `ui.updateWindow` /
  `ui.focusWindow` / `ui.closeWindow` / `ui.listWindows`. A left-out `windowId`
  is sent as `{}` so a window context addresses itself. Changes are followed via
  `window.bounds` (`WindowBoundsEvent`), `window.state` (`WindowStateEvent`) and
  `window.closed` (`WindowClosedEvent`). Failures reject with a stable
  `error.data.reason` from `WindowErrorReason`. Authoritative method/event
  contract lives in the Plotter Extensions API spec ("Windows").
- `overlays.*` (capability `overlays.image`): typed wrappers over the host's
  image map overlays, used from a background runtime. Surface:
  `overlays.list()` → `OverlayInfo[]` (`{ id, title, band, visible, opacity,
  suspended }`, over `overlay.list`), `overlays.setVisibility(ids, visible)`,
  `overlays.setOpacity(ids, opacity)`, and `overlays.frame(params)` →
  `OverlayFrameResult` (`{ accepted, reason? }`, over `overlay.frame`), which
  puts `params.image` in the transfer list. The host asks for frames with
  `overlay.request` (`OverlayRequestEvent`) and reports visibility with
  `overlay.state` (`OverlayStateEvent`). Failures reject with a stable
  `error.data.reason` from `OverlayErrorReason`; refused frames resolve with an
  `OverlayFrameRefusal`. `OverlayRequestEvent.liveInterval` (optional) carries
  the host's live-frame pace, and `OverlayStateEvent.liveInterval` (optional,
  capability `overlays.animated`) a change to it between requests, for an
  overlay that declares `preferredLiveInterval` in its manifest; an overlay configuration panel's handshake context
  carries `targetOverlay` (also on `PanelState`). Authoritative method/event contract lives in the
  Plotter Extensions API spec ("Map overlays").
- `overlays.*` data-overlay wrappers (capability `overlays.data`): map layers
  the host draws from the extension's data and MapLibre style. Surface:
  `overlays.refresh(params)` (`OverlayRefreshParams`, over `overlay.refresh`),
  `overlays.setData(params)` (`OverlaySetDataParams`, over `overlay.setData`),
  `overlays.setLayer(params)` (`OverlaySetLayerParams`, over
  `overlay.setLayer`) and `overlays.setState(overlayId, values)` (over
  `overlay.setState`), each resolving to `void`. `OverlayInfo` gains optional
  `type` (`OverlayType`, absent from older hosts = `image`) and
  `skippedLayers` (`SkippedLayer[]`). The style (`OverlayStyle`) and GeoJSON
  are plain JSON, typed loosely and not validated by the bus. Failures reject
  with an `OverlayErrorReason`, which adds `overlays.unsupported`.
  Authoritative contract: the Plotter Extensions API spec ("Data overlays").
- Transfer lists: `BusPort.post(data, transfer?)`, `BusEndpoint.call(…, {
  transfer })`, `BusEndpoint.notify(…, { transfer })` and `client.call(…, {
  transfer })` pass a transfer list through to `postMessage`; with none (or an
  empty one) the message is posted exactly as before.
- `panels.*` (capability `panels.state`): a typed wrapper over the host's panel
  visibility reports. Surface: `panels.list()` → `PanelState[]` (`{ panel,
  visible, collapsed, targetInstance? }`), over `ui.listPanels`. Changes are
  followed via `panel.state` (`PanelStateEvent`), which the host sends to every
  subscribed context of the owning extension. Failures reject with a stable
  `error.data.reason` from `PanelErrorReason` (`panels.notSupported`).
  Authoritative method/event contract lives in the Plotter Extensions API spec
  ("Panel state").
- `map.*` (capability `map`): typed wrappers over the host's chart viewport.
  Surface: `map.getView()` → `MapView` (`{ center, zoom, bounds, rotation? }`),
  `map.center(position, zoom?)` and `map.fitBounds(bounds)`. Changes are followed
  via the `map.view` event (`MapViewEvent`), which carries the same shape as
  `getView`. It is emitted once the view has **settled** (the gesture and any
  kinetic glide have come to rest) rather than per frame, and for every change
  regardless of origin (the user dragging the chart, the host recentring, or an
  extension's own `center`/`fitBounds`). Authoritative method/event contract lives
  in the Plotter Extensions API spec ("Map view").
- `map.pick` / `map.cancelPick` (capability `map.pick`): `map.pick(params?)`
  (`MapPickParams`: `prompt?`, `targets?` as `TargetEntry[]`) → `MapPickResult`
  (`{ pickId }`), resolving at once; `map.cancelPick(pickId)` → `void`, resolving
  whether or not the pick is still on. The answer is the `map.picked` event
  (`MapPickedEvent`): `{ pickId, target }` or `{ pickId, cancelled: true, reason }`
  (`PickCancelReason`). Failures reject with a `MapErrorReason`. Authoritative
  contract: the Plotter Extensions API spec ("Picking on the map").
- Map targets: `MapTarget` is a union over `kind` (`TargetKind`) — `PositionTarget`,
  `StoredTarget` (waypoint, note, region, track: `id`, `href`), `RouteTarget`
  (`id?`, `href?`, `routeId?`), `VesselTarget` (`context`, `self`), `AtonTarget`,
  `ChartFeatureTarget` (`chart?`, `class`, `properties`) and
  `OverlayFeatureTarget` (`overlayId`, `source`, `featureId`, `properties`) —
  each with `position`, `name?` and `featurePosition?`. `TargetEntry` and
  `TargetMatchCondition` type an action's or a pick's `targets`. Plain JSON;
  the bus does not validate targets.
- `actions.*` (capability `actions`): `actions.setVisibility(ids, visible)` →
  `void` (over `actions.setVisibility`, `SetVisibilityParams`). A choice reaches
  the extension as the `action.invoked` event (`ActionInvokedEvent`) or, for a
  panel or window the action loaded, as `HandshakeContext.invocation`
  (`ActionInvocation`: `{ actionId, target, handles? }`). `handles`
  (`ActionHandles`: `'edit' | 'delete'`, capability `actions.handlers`) is
  present when the user chose the host's own Edit or Delete control on a
  resource the action handles. `ActionInvocation` is a union narrowed on
  `handles`: `ChosenActionInvocation` (target `MapTarget`) or
  `HandledActionInvocation` (target `HandledTarget`, whose `position` is
  present only when the control was chosen on the chart). Failures reject with an
  `ActionErrorReason`. Actions themselves are manifest entries; the bus does
  not type manifests. Authoritative contract: the Plotter Extensions API spec
  ("Actions").
- `buttons.*` (capability `buttons.visibility`): `buttons.setVisibility(ids,
  visible)` → `void` (over `buttons.setVisibility`). Failures reject with a
  `ButtonErrorReason`. Contract: the spec ("Showing and hiding buttons").
  With capability `buttons.decorations`: `buttons.decorate(ids, decorations)`
  → `void` (over `buttons.decorate`, `DecorateButtonsParams`; `decorations` is
  a `ButtonDecorations` — `style?: ButtonStyle`, `colors?: ButtonColors`,
  `badge?: number`, each also `null`). Sends only the decorations given.
  Failures reject with a `ButtonErrorReason`. Contract: the spec ("Decorating
  buttons").
- `resources.*` (capability `resources.display`): typed wrappers for showing and
  hiding individual stored resources. Surface: `resources.show(type, ids)` and
  `resources.hide(type, ids)` → `void` (over `resources.show` / `resources.hide`,
  `ResourceDisplayParams` `{ type, ids }`). `type` is a `DisplayResourceType`
  (`routes`/`waypoints`/`regions`/`notes`/`charts`, or any other string a host
  accepts). With capability `resources.displayMatch`, `show` also takes a
  `ResourceSelection` (`{ ids?, match?, all?, exclusive? }`) and `hide` a
  `ResourceHideSelection` (`{ ids?, all? }`) in place of the id list; both
  still resolve to `void`. `match` is a `ResourceMatchCondition[]`, the
  `resources.setFilter` grammar (`TargetMatchCondition` is an alias of it). Resource CRUD is deliberately **not** wrapped — it is the server's
  resources API. `resources.list` / `setFilter` / `clearFilter` stay on the
  generic `call()`. Failures reject with a `ResourceDisplayErrorReason`
  (`resources.badRequest`/`typeNotSupported`/`notSupported`). Contract: the spec
  ("Showing and hiding stored resources").
- `resourceGroup.*` (capability `resourceGroups`): typed wrapper for applying a
  stored resource group (`/resources/groups/{id}`) to the host's display.
  Surface: `resourceGroup.apply(id)` → `ResourceGroupApplyResult`
  (`{ applied }`). Group CRUD is deliberately **not** wrapped — it is the server's
  resources API. `ResourceGroup` types the document; each list has three meanings
  (`[ids]` display these, `[]` display none, key absent leave alone). `applied`
  lists the types the host made a best-effort attempt at, not the resulting
  display. Applies are followed via the `resourceGroup.applied` event
  (`ResourceGroupAppliedEvent`, `{ id, applied }`), emitted for every apply
  regardless of origin (an extension's call or the user's own group picker).
  Failures reject with a stable `error.data.reason` from `ResourceGroupErrorReason`
  (`resourceGroups.unknownId`/`fetchFailed`/`badRequest`/`notSupported`).
  Authoritative method/event contract lives in the Plotter Extensions API spec
  ("Resource groups").
- Default transport posts to `window.parent` with target origin `'*'`,
  filtering received messages by peer source. Rationale: the host page's
  origin may legitimately differ from the extension asset origin (e.g. a
  host dev server embedding assets served by the Signal K server). The host
  side compensates by enforcing the extension frame's exact origin. This
  asymmetry is deliberate — do not "fix" it to same-origin.

## 6. Transports

- `windowPort(peer, { origin?, listenWindow? })`: window `postMessage`;
  drops messages whose `source` is not the peer or whose origin fails the
  check (unless `'*'`).
- `messagePort(port)`: browser or Node `MessagePort` (calls `start()` when
  present). This is what the tests use.
- Any object satisfying `{ post(data), listen(handler) -> unlisten }` is an
  acceptable custom transport.

## 7. Trust model

Install time is the trust decision (a Signal K plugin already runs
unrestricted on the server). The bus provides fault containment and
accident prevention, not adversarial isolation:

- Hosts validate method arguments and apply call timeouts.
- One misbehaving extension context must not break the host or other
  contexts.
- Handler exceptions on event dispatch are reported to the `onError`
  callback, never thrown across the bus.

## 8. Packaging

- npm package `signalk-plotterext-bus`, MIT, zero runtime dependencies.
- Entry points: `.` (everything), `./host`, `./extension`; ESM + CJS + type
  declarations, built with tsup from `src/`.
- TypeScript is a convenience, not a requirement, for consumers.

## 9. Test plan

Must stay covered (vitest, Node, no DOM):

- Wildcard matcher truth table (exact, `*`, trailing/mid `**`, mismatches).
- Codec: round-trip, foreign-traffic rejection, malformed JSON-RPC
  rejection, message-kind classification.
- RPC: result delivery, undefined->null results, method-not-found, error
  code/reason/data propagation, plain-exception wrapping, **concurrent
  same-method correlation**, timeout with pending-table cleanup,
  close-rejects-pending.
- Events: wildcard dispatch, local unsubscribe.
- Integration over a MessageChannel pair: handshake content, host-attaches-
  late, subscription-filtered publish, wildcard subscribe/unsubscribe,
  subscription-change notification, invalid subscribe params, state helper
  round-trip, signalk.subscribe event flow, signalk.put relay.
- `route.*` helper conformance: `routes` capability advertised,
  create→`route.visible`→`route.get` round-trip, list, `route.show`,
  hide/delete→`route.hidden` (with `saved` reflecting the outcome),
  `route.save`→`route.saved`,
  `routes.unknownId`/`routes.badRequest`/`routes.badRef` reason propagation,
  `route.dirty` delivery via `route.**`.
- `chart.*` helper conformance: `charts` capability advertised, `chart.list`
  order + metadata (including `displayMinZoom`/`displayMaxZoom` passing through),
  batch `chart.setVisibility` emitting one `chart.visibility`
  per *changed* chart, batch `chart.setOpacity`→`chart.opacity`,
  `chart.setOrder`→`chart.order` (new full order), `charts.unknownId` reason
  propagation, generic `call()` path.
- `nightMode.*` helper conformance: `nightMode` capability advertised,
  `nightMode.get` returns `{ enabled, auto }`, force on / force off (off wins
  even while `auto`+server say night), follow-server derives `enabled` from
  `environment.mode` and re-emits `nightMode.changed` on a server-mode flip,
  `nightMode.badRequest` on an empty set, generic `call()` path.
- `display.*` helper conformance: `display` capability advertised,
  `display.get` returns `{ panelOpacity, colorScheme }` (a `null` opacity
  included), `display.changed` carries the full state when either field changes,
  `display.notSupported` reason propagation, generic `call()` path.
- `windows.*` helper conformance: `windows` capability advertised, a `window`
  context handshake carries `windowId` + `params`, `open` sends its params
  verbatim and returns the state, `update`/`focus`/`close`/`list` address a
  window by id, a left-out `windowId` goes on the wire as `{}` (self),
  `window.closed` delivery, `UNKNOWN_PANEL` / `windows.unknownId` reason
  propagation, generic `call()` path.
- Transfer conformance: a buffer in a call's or notification's transfer list
  arrives intact at the peer and is detached on the sender; without a transfer
  list it is copied, not detached.
- `overlays.*` helper conformance: `overlays.image` capability advertised,
  `list` unwraps `overlays`, `setVisibility` / `setOpacity` send batch params,
  `frame` transfers `image` (detached on the sender, intact at the host), a
  superseded frame resolves `{ accepted: false, reason }` rather than
  rejecting, a live frame omits `requestId`, the generic `call()` path with an
  explicit transfer list, `overlay.request` / `overlay.state` delivered only to
  a subscribed context, `overlays.notSupported` reason propagation.
- Data-overlay helper conformance: `overlays.data` capability advertised,
  `list` carries `type` and `skippedLayers`, `refresh` with and without
  `tiles`, `setData` replace and upsert/remove params, `setLayer` paint /
  layout / filter params with `null` resets, `setState` params, and reason
  propagation for `overlays.badRequest`, `overlays.unsupported`,
  `overlays.unknownId` and `overlays.notSupported`.
- `panels.*` helper conformance: `panels.state` capability advertised, `list`
  calls `ui.listPanels` and unwraps `panels`, generic `call()` path returns the
  raw result, `panel.state` delivered only to a subscribed context,
  `panels.notSupported` reason propagation.
- `resources.*` display helper conformance: `resources.display` advertised,
  `show` adds and `hide` removes only the listed ids (params `{ type, ids }` on
  the wire), routes carried like any type, a layer-only type accepts `show` and
  rejects `hide` with `resources.typeNotSupported` (with `data.type`), an
  undisplayed type rejected with `resources.typeNotSupported`, empty `ids`
  rejected with `resources.badRequest`, generic `call()` path.
- `resources.*` match conformance (`resources.displayMatch`): capability
  advertised; `exclusive` makes the display exactly the matches in one call
  (params `{ type, match, exclusive }` on the wire) and resolves to `undefined`;
  the choice stands for a resource loaded after the call; the latest choice
  wins (a `match` shows an earlier untick, a later untick hides it again);
  `ids` + `match` select listed AND matching; `all` on `show` / `hide` resets
  the type; empty `match`, no selector, `all` with `match`, and `match` or
  `exclusive` on `hide` rejected with `resources.badRequest` and change nothing;
  a layer-only type takes `all` and rejects `exclusive` with
  `resources.typeNotSupported`; generic `call()` path.
- `resourceGroup.*` helper conformance: `resourceGroups` capability advertised,
  `[ids]` replaces / `[]` clears / absent key leaves a type's display, a type the
  host does not act on is omitted from `applied`, `resourceGroup.applied` emitted
  for both an extension apply and a host-UI apply, `resourceGroups.unknownId` and
  `resourceGroups.badRequest` reason propagation, generic `call()` path.
- Action and button helper conformance: `actions` and `buttons.visibility`
  advertised, `context.invocation` carried by the handshake (and absent when no
  action loaded the context), `action.invoked` delivered only to a subscribed
  context, `actions.setVisibility` / `buttons.setVisibility` params, and reason
  propagation for `badRequest`, `unknownId` and `notSupported`; with
  `actions.handlers`, a handled Edit carried in the handshake and a handled
  Delete delivered as `action.invoked` with `handles`, no `handles` on an
  ordinary choice, and an unknown `handles` value relayed untouched.
- Button decoration helper conformance: `buttons.decorations` advertised,
  `buttons.decorate` sending only the decorations given (and `null` as is),
  and reason propagation for `badRequest`, `unknownId` and `notSupported`.
- `map.pick` helper conformance: `pick` params (and `{}` when omitted), the
  target arriving as `map.picked`, a new pick superseding the one that is on,
  `cancelPick` ending the pick and resolving again once it is over, `map.picked`
  delivered only to a subscribed context, and `map.badRequest` / `map.pickBusy`
  reason propagation.
