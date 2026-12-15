/**
 * Wire protocol types and constants for the Signal K plotter extension bus.
 *
 * The wire format is JSON-RPC 2.0 (https://www.jsonrpc.org/specification)
 * inside a routing envelope: `{ bus: "plotterExt/1", msg: <JSON-RPC object> }`.
 * Calls are JSON-RPC requests; events are JSON-RPC notifications whose
 * `method` is a hierarchical dot-separated event name.
 */

export const BUS_ID = 'plotterExt/1'

export type JsonRpcId = string | number

export interface JsonRpcRequest {
  jsonrpc: '2.0'
  id: JsonRpcId
  method: string
  params?: unknown
}

export interface JsonRpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: unknown
}

export interface JsonRpcErrorObject {
  code: number
  message: string
  data?: { reason?: string; [key: string]: unknown }
}

export interface JsonRpcSuccessResponse {
  jsonrpc: '2.0'
  id: JsonRpcId
  result: unknown
}

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0'
  id: JsonRpcId | null
  error: JsonRpcErrorObject
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse

export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcResponse

export interface Envelope {
  bus: typeof BUS_ID
  msg: JsonRpcMessage
}

/**
 * JSON-RPC reserved codes for protocol errors, plus implementation-defined
 * codes (-32000..-32099 range) used by this package. Host API errors should
 * use HOST_ERROR with a stable string identifier in `error.data.reason`.
 */
export const RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  HOST_ERROR: -32000,
  TIMEOUT: -32001,
  CONNECTION_CLOSED: -32002
} as const

export class RpcError extends Error {
  readonly code: number
  readonly data?: { reason?: string; [key: string]: unknown }

  constructor(
    message: string,
    opts: {
      code?: number
      reason?: string
      data?: Record<string, unknown>
    } = {}
  ) {
    super(message)
    this.name = 'RpcError'
    this.code = opts.code ?? RPC_ERRORS.HOST_ERROR
    const data: Record<string, unknown> = { ...(opts.data ?? {}) }
    if (opts.reason !== undefined) data.reason = opts.reason
    this.data = Object.keys(data).length > 0 ? data : undefined
  }

  get reason(): string | undefined {
    return typeof this.data?.reason === 'string' ? this.data.reason : undefined
  }

  toErrorObject(): JsonRpcErrorObject {
    return {
      code: this.code,
      message: this.message,
      ...(this.data ? { data: this.data } : {})
    }
  }

  static fromErrorObject(err: JsonRpcErrorObject): RpcError {
    return new RpcError(err.message, { code: err.code, data: err.data })
  }

  /** Normalize any thrown value into an RpcError suitable for the wire. */
  static from(err: unknown): RpcError {
    if (err instanceof RpcError) return err
    if (err instanceof Error) {
      return new RpcError(err.message, { code: RPC_ERRORS.INTERNAL_ERROR })
    }
    return new RpcError(String(err), { code: RPC_ERRORS.INTERNAL_ERROR })
  }
}

/** Reserved event names used to establish a connection. */
export const EVENT_READY = 'bus.ready'
export const EVENT_HANDSHAKE = 'bus.handshake'

/**
 * Optional payload a caller may send with `bus.ready`. Additive and
 * backward-compatible: a host that predates it (or does not adopt caller ids)
 * ignores it.
 */
export interface ReadyParams {
  /**
   * Caller-asserted context id. A host that adopts caller ids — an
   * embedding-host connection, where the host does not know the caller in
   * advance — uses it as `context.id`; otherwise it is ignored.
   */
  id?: string
}

export type ContextKind =
  | 'panel'
  | 'widget'
  | 'window'
  | 'background'
  | 'embedding-host'

export interface HandshakeContext {
  kind: ContextKind
  /** Manifest-local contribution id. */
  id: string
  /** Host-assigned unique id for this placed instance (widgets). */
  instanceId?: string | null
  /** Widget instance a configuration panel was opened for. */
  targetInstance?: string | null
  /** Manifest-local widget id of the target instance (configuration panels). */
  targetWidget?: string | null
  /** Overlay a configuration panel was opened for (capability `overlays.image` or `overlays.data`). */
  targetOverlay?: string | null
  /** Host-assigned id of this window (`window` contexts; capability `windows`). */
  windowId?: string
  /** The `params` the window was opened with (`window` contexts). */
  params?: Record<string, unknown>
  /**
   * The action invocation that loaded this panel or window (capability
   * `actions`). Present only when the user choosing one of the extension's
   * actions is what loaded this context; such a context does not also receive
   * `action.invoked` for that invocation.
   */
  invocation?: ActionInvocation
}

export interface Handshake {
  host: string
  hostVersion: string
  apiVersion: string
  capabilities: string[]
  context: HandshakeContext
}

/** Payload of an `sk.<path>` Signal K value event. */
export interface SignalKValueEvent {
  path: string
  value: unknown
  timestamp?: string
  $source?: string
}

export type StateScope = 'instance' | 'extension'

/**
 * Where a `state.*` value is kept (capability `state.storage`): `'user'` (the
 * default) follows the user's settings to every device and may be preset from
 * server-wide defaults; `'device'` stays on this device and is never sent to the
 * server. The two stores are separate: a read returns only the store it names.
 */
export type StateStorage = 'user' | 'device'

/** Which state a `state.get` / `state.set` addresses; both default per spec. */
export interface StateOptions {
  scope?: StateScope
  storage?: StateStorage
}

/** Params of a `state.get` call. */
export interface StateGetParams extends StateOptions {
  keys?: string[]
}

/** Params of a `state.set` call. */
export interface StateSetParams extends StateOptions {
  values: Record<string, unknown>
}

/** Payload of a `state.changed` host event. */
export interface StateChangedEvent {
  scope: StateScope
  /** The store that changed; absent from a host without `state.storage`, meaning `'user'`. */
  storage?: StateStorage
  instanceId?: string | null
  keys: string[]
}

/**
 * Types for the `routes` capability — the routes the host currently has visible
 * on the chart (drafts plus stored routes the user is displaying), each
 * addressed by an opaque host-assigned `routeId`. Extensions read/write them and
 * follow lifecycle + mutation events (`route.visible` / `route.dirty` /
 * `route.saved` / `route.hidden`). Two orthogonal flags travel with a route:
 * `saved` (backed by a persisted resource) and `dirty` (has pending unsaved
 * changes). See the Plotter Extensions API spec, "Live routes".
 */

/** A single point in a route edit buffer (`[lon, lat, alt?]`). */
export interface RoutePoint {
  position: [number, number] | [number, number, number]
  name?: string
  description?: string
  /**
   * Link to a saved waypoint, as a Signal K resource path
   * (`/resources/waypoints/<id>`). A reference, not a copy: `position` alone
   * defines the route's geometry, and the host does not keep the point and the
   * waypoint in step — drop the link when moving the point off its waypoint. A
   * host built before this field existed drops it. See the Plotter Extensions
   * API spec, "Waypoint links".
   */
  href?: string
}

/** Snapshot of a route — result of `route.get`. */
export interface RouteData {
  routeId: string
  name: string | null
  /** Route-level description (distinct from a waypoint's RoutePoint.description). */
  description: string | null
  /** Monotonic revision; increments on every mutation. */
  rev: number
  /** Whether the route is backed by a persisted routes resource. */
  saved: boolean
  /** Whether the in-memory route has pending unsaved changes. */
  dirty: boolean
  points: RoutePoint[]
}

/** Summary entry in a `route.list` result (the visible set). */
export interface RouteSummary {
  routeId: string
  name: string | null
  rev: number
  pointCount: number
  saved: boolean
  dirty: boolean
}

/**
 * Payload of a `route.visible` host event — a route entered the visible set
 * (became rendered on the chart). A freshly drawn/created draft arrives
 * `saved:false, dirty:true`; a stored route brought into view arrives
 * `saved:true, dirty:false`.
 */
export interface RouteVisibleEvent {
  routeId: string
  rev: number
  name: string | null
  pointCount: number
  saved: boolean
  dirty: boolean
}

/**
 * Payload of a `route.hidden` host event — a route left the visible set.
 * `saved:true` ⇒ a stored route was made invisible (the resource is untouched);
 * `saved:false` ⇒ an unsaved draft was deleted (gone for good).
 */
export interface RouteHiddenEvent {
  routeId: string
  rev: number
  saved: boolean
}

/**
 * Payload of a `route.dirty` host event — the conformance-floor catch-all for
 * any structural/bulk change the host does not express granularly. A subscriber
 * should re-seed via `route.get`.
 */
export interface RouteDirtyEvent {
  routeId: string
  rev: number
  reason?: string
}

/**
 * Payload of a `route.saved` host event — the route's current state was
 * persisted to the routes resource collection. Arrives `saved:true,
 * dirty:false`; the route stays visible under the same `routeId`.
 */
export interface RouteSavedEvent {
  routeId: string
  rev: number
  /** Stored resource id of the persisted route. */
  href: string
  /** The route's name as persisted (may have just been set in the host's save
   *  dialog), so followers can update a label without re-fetching. */
  name: string | null
  saved: boolean
  dirty: boolean
}

/** Stable `error.data.reason` strings for `route.*` host-method failures. */
export type RouteErrorReason =
  | 'routes.unknownId'
  | 'routes.badRequest'
  | 'routes.badRef'
  | 'routes.saveFailed'
  | 'routes.deleteFailed'
  | 'routes.saveCancelled'
  | 'routes.notSupported'

/**
 * Types for the `charts` capability — a lightweight facade over the chart
 * layers the host already manages. An extension enumerates them, reads which
 * are shown and in what stacking order, and toggles visibility, opacity and
 * order. It does **not** add, create, or delete chart sources — only manages
 * charts the host already knows about. Follow changes (from any origin,
 * including the user's own chart controls) via the `chart.visibility` /
 * `chart.opacity` / `chart.order` events. With the `charts.time` sub-capability
 * a host also retargets time-varying charts (`chart.setTime`, `ChartTime`,
 * `chart.time`). See the Plotter Extensions API spec, "Chart layers" and
 * "Time-varying charts".
 */

/**
 * One chart layer the host manages — an entry in a `chart.list` result. The
 * array order is the display/stacking order (index 0 = topmost/frontmost).
 */
export interface ChartLayer {
  /** Opaque, stable, host-assigned id. Treat as a token; never parse it. */
  id: string
  /** Human-readable chart name. */
  name: string
  /**
   * Whether the chart is selected for display. A selected chart is still not
   * drawn at a zoom outside its display range (`displayMinZoom ?? minZoom` to
   * `displayMaxZoom ?? maxZoom`) or where the view misses its `bounds`.
   */
  visible: boolean
  /** Display opacity, 0..1. */
  opacity: number
  /** Best-effort source kind, e.g. 'raster' | 'vector' | 'S-57' | 'WMS'. */
  type?: string
  /**
   * Geographic extent `[west, south, east, north]`, when known. Longitudes are
   * in `[-180, 180]`; a chart that crosses the antimeridian has `west > east`.
   * See `LonLatBounds`.
   */
  bounds?: [number, number, number, number]
  /** The chart's own minimum zoom (the lowest its source serves), when known. */
  minZoom?: number
  /** The chart's own maximum zoom (the highest its source serves), when known. */
  maxZoom?: number
  /**
   * The lowest zoom the host draws the chart at, when it differs from
   * `minZoom` — e.g. a user preference that holds a harbour-scale chart back
   * until zoomed in. Absent: `minZoom` applies.
   */
  displayMinZoom?: number
  /**
   * The highest zoom the host draws the chart at, when it differs from
   * `maxZoom` — e.g. the host stretches the deepest tiles past the source's
   * maximum. Absent: `maxZoom` applies.
   */
  displayMaxZoom?: number
  /**
   * Present only on a time-addressable chart (hosts with `charts.time`): the
   * instant currently shown and the source's timeline, as far as the host knows
   * it. Absent on a chart with no time dimension.
   */
  time?: ChartTime
}

/**
 * The time dimension of a time-varying chart (weather radar, satellite,
 * nowcast) — the `time` object on a `chart.list` entry. `value` and `current`
 * are always present; the timeline fields are best-effort metadata as the host
 * last learned them (from the chart resource or the source's capabilities),
 * not the contract's source of truth — a rolling product's newest frame moves
 * on between reads.
 */
export interface ChartTime {
  /** Instant currently shown (ISO 8601), or `null` for the live/current frame. */
  value: string | null
  /** Whether the source serves a live/current frame (so `null` is a valid target). */
  current: boolean
  /** Earliest instant offered (ISO 8601), when known. */
  from?: string
  /** Latest instant offered (ISO 8601), when known. */
  to?: string
  /** Milliseconds between frames, when the timeline is regular. */
  step?: number
  /** The explicit instants offered (ISO 8601), when the timeline is a list. */
  values?: string[]
}

/**
 * Params of `chart.setTime` — retarget each named time-varying chart to an
 * instant (ISO 8601) or back to its live frame (`null`). The host passes the
 * instant through to the source without snapping or clamping.
 */
export interface ChartSetTimeParams {
  ids: string[]
  time: string | null
}

/**
 * Payload of a `chart.time` host event — a time-varying chart was retargeted
 * (`time` is an ISO 8601 instant) or returned to live (`time: null`). Emitted
 * for every change regardless of origin; a batch `chart.setTime` emits one
 * event per changed chart.
 */
export interface ChartTimeEvent {
  id: string
  time: string | null
}

/**
 * Payload of a `chart.visibility` host event — one chart's display was turned
 * on or off. A batch `chart.setVisibility` emits one event per changed chart,
 * as does the user toggling a chart in the host's own chart controls.
 */
export interface ChartVisibilityEvent {
  id: string
  visible: boolean
}

/** Payload of a `chart.opacity` host event — one chart's opacity changed. */
export interface ChartOpacityEvent {
  id: string
  /** New opacity, 0..1. */
  opacity: number
}

/**
 * Payload of a `chart.order` host event — the display/stacking order changed.
 * `order` is the new full order, topmost first (the same order `chart.list`
 * returns).
 */
export interface ChartOrderEvent {
  order: string[]
}

/** Stable `error.data.reason` strings for `chart.*` host-method failures. */
export type ChartErrorReason =
  | 'charts.unknownId'
  | 'charts.badRequest'
  | 'charts.notSupported'
  | 'charts.notTemporal'

/**
 * Types for the `nightMode` capability — the host's night-vision display mode
 * (a dimmed, low-blue appearance for use after dark). An extension reads the
 * current state, changes it, and follows changes so an embedded panel matches
 * the host instead of glowing white on a dark bridge. See the Plotter
 * Extensions API spec, "Night mode".
 */

/**
 * The host's night-mode state — the `nightMode.get` result and the payload of
 * the `nightMode.changed` event.
 */
export interface NightModeState {
  /** Whether night mode is currently applied (the resolved state the user sees). */
  enabled: boolean
  /**
   * Whether the host is deriving `enabled` from the server's `environment.mode`
   * (`night` -> on). While `true`, `enabled` tracks the server automatically.
   */
  auto: boolean
}

/**
 * Payload of a `nightMode.changed` host event — the night-mode state changed.
 * Emitted **origin-transparently** for every change: an extension's own
 * `nightMode.set`, the user toggling the host's night-mode control, or the
 * server's `environment.mode` flipping while `auto` is on.
 */
export type NightModeChangedEvent = NightModeState

/** Stable `error.data.reason` strings for `nightMode.*` host-method failures. */
export type NightModeErrorReason =
  | 'nightMode.badRequest'
  | 'nightMode.notSupported'

/**
 * Types for the `display` capability — how the host draws the panels on its
 * chart, so an extension's widget can look like them. Read-only: the user
 * chooses these in the host. See the Plotter Extensions API spec, "Panel
 * appearance".
 */

/** The host's light or dark theme, in CSS `color-scheme` terms. */
export type ColorScheme = 'light' | 'dark'

/**
 * The host's display state — the `display.get` result and the payload of the
 * `display.changed` event.
 */
export interface DisplayState {
  /**
   * The background opacity (0..1) the user chose for panels on the chart, or
   * `null` when they made no common choice and each panel keeps its own look.
   * An extension applies it to its card background only; text and marks stay
   * opaque.
   */
  panelOpacity: number | null
  /**
   * The theme the host currently shows (the resolved state, whatever decided
   * it). An extension that follows the host's theme reads this instead of its
   * own `prefers-color-scheme`, which can disagree with the host. Night mode
   * still applies on top.
   */
  colorScheme: ColorScheme
}

/**
 * Payload of a `display.changed` host event — a field of the display state
 * changed. Carries the full state. Emitted **origin-transparently**.
 */
export type DisplayChangedEvent = DisplayState

/** Stable `error.data.reason` strings for `display.*` host-method failures. */
export type DisplayErrorReason = 'display.notSupported'

/**
 * Types for the `map` capability — the chart viewport. An extension reads it
 * with `map.getView`, drives it with `map.center` / `map.fitBounds`, and follows
 * it with the `map.view` event. See the Plotter Extensions API spec, "Map view".
 */

/**
 * The chart viewport — the `map.getView` result and the payload of the
 * `map.view` event, which carry the same shape.
 */
export interface MapView {
  /** Viewport centre as `[lon, lat]`. */
  center: [number, number]
  /** Current zoom level; may be fractional. */
  zoom: number
  /**
   * Axis-aligned lon/lat box covering what is rendered, as
   * `[west, south, east, north]`. On a host whose map can be rotated this is the
   * box containing the rotated view — "at least this much is on screen".
   * Longitudes are always in `[-180, 180]`, even when the chart has been panned
   * into another copy of the world; a view straddling the antimeridian has
   * `west > east`, and one showing every longitude is `-180` to `180`. See
   * `LonLatBounds`.
   */
  bounds: [number, number, number, number]
  /**
   * The map's rotation in radians clockwise, `0` with north up: the same value
   * and sign as `OverlayRequestEvent.rotation`, so an extension drawing an overlay can
   * keep something upright, or in a screen corner, as the map turns. Absent on
   * a host built before it was added; such a host may still rotate its map.
   */
  rotation?: number
}

/**
 * Payload of a `map.view` host event — the chart viewport was panned and/or
 * zoomed. Emitted once the view has **settled** (the gesture and any kinetic
 * glide have come to rest), not continuously during the gesture, and
 * **origin-transparently**: for the user dragging the chart, the host recentring
 * on the vessel, or an extension's own `map.center` / `map.fitBounds`.
 */
export type MapViewEvent = MapView

/**
 * Types for map targets — the thing on the chart an action is chosen on
 * (capability `actions`) or a pick yields (capability `map.pick`). See the
 * Plotter Extensions API spec, "Actions" and "Picking on the map".
 */

/**
 * The kinds of target. Hosts and extensions ignore kinds they do not know, so
 * a later version may add kinds without breaking either side.
 */
export type TargetKind =
  | 'position'
  | 'waypoint'
  | 'note'
  | 'route'
  | 'track'
  | 'region'
  | 'vessel'
  | 'aton'
  | 'chartFeature'
  | 'overlayFeature'

/** Fields every target carries. */
export interface TargetBase {
  kind: TargetKind
  /**
   * The point the user selected, `[lon, lat]`, longitude in `[-180, 180]`.
   * A handled Edit or Delete chosen away from the chart has none: see
   * {@link HandledTarget}.
   */
  position: [number, number]
  /** The target's name, when the host knows one. */
  name?: string
  /**
   * The target's own position when it is a point (a waypoint, a note, a vessel
   * or aid where the host last had it, a point feature). Take bearings and
   * ranges from this, not from `position`.
   */
  featurePosition?: [number, number]
}

/** A point on the chart. */
export interface PositionTarget extends TargetBase {
  kind: 'position'
}

/** A stored waypoint, note, region or track. */
export interface StoredTarget extends TargetBase {
  kind: 'waypoint' | 'note' | 'region' | 'track'
  /** The stored object's id. */
  id: string
  /**
   * Its path relative to `/signalk/v2/api`: `/resources/<type>/<id>`, or for a
   * track `/tracks/<id>` (Track API) or `/resources/tracks/<id>`.
   */
  href: string
}

/** A stored route, or a draft route on the chart. */
export interface RouteTarget extends TargetBase {
  kind: 'route'
  /** Stored routes only. */
  id?: string
  /** Stored routes only: `/resources/routes/<id>`. */
  href?: string
  /** The route's opaque handle when it is in the visible set (capability `routes`). */
  routeId?: string
}

/** The own vessel or another vessel. */
export interface VesselTarget extends TargetBase {
  kind: 'vessel'
  /** Signal K context, e.g. `vessels.urn:mrn:imo:mmsi:367123450`; the own vessel may be `vessels.self`. */
  context: string
  self: boolean
}

/** A Signal K aid to navigation. */
export interface AtonTarget extends TargetBase {
  kind: 'aton'
  /** Signal K context, e.g. `atons.urn:mrn:imo:mmsi:993672001`. */
  context: string
}

/** A feature of a chart layer, e.g. a landmark or light in an ENC. */
export interface ChartFeatureTarget extends TargetBase {
  kind: 'chartFeature'
  /** The chart, when the host knows it (its `chart.list` id). */
  chart?: { id: string }
  /** S-57 object class acronym (`LNDMRK`, `LIGHTS` …) for an ENC; the source layer for a vector chart. */
  class: string
  /** The feature's attributes as the chart provides them. */
  properties: Record<string, unknown>
}

/** A feature of one of the extension's own interactive data overlays (capability `actions.overlay`). */
export interface OverlayFeatureTarget extends TargetBase {
  kind: 'overlayFeature'
  overlayId: string
  /** The source's id in the overlay's style. */
  source: string
  /** The feature's id, exactly as the extension gave it. */
  featureId: string | number
  /** The feature's own properties. */
  properties: Record<string, unknown>
}

/** What an action was chosen on, or what a pick yielded. A snapshot taken when the user selected. */
export type MapTarget =
  | PositionTarget
  | StoredTarget
  | RouteTarget
  | VesselTarget
  | AtonTarget
  | ChartFeatureTarget
  | OverlayFeatureTarget

/**
 * One condition in the `resources.setFilter` grammar, used wherever the API
 * selects resources by property: a filter's `match`, the `match` of
 * `resources.show` / `resources.hide` (capability `resources.displayMatch`), and
 * a target entry's `match`. A `match` array is AND-combined.
 */
export interface ResourceMatchCondition {
  path: string
  op: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'in' | 'contains' | 'regex' | 'exists'
  value?: unknown
  /** Compare symbol references strictly (`eq`, `ne`, `in`). */
  exact?: boolean
}

/** A condition of a target entry's `match` — see {@link ResourceMatchCondition}. */
export type TargetMatchCondition = ResourceMatchCondition

/**
 * An entry of `targets` — in an action's manifest entry and in `map.pick`: a
 * kind, or a kind narrowed. `match` applies to waypoint, note, route, track,
 * region, chartFeature and overlayFeature; `self` to vessel; `overlays` to
 * overlayFeature.
 */
export type TargetEntry =
  | TargetKind
  | {
      kind: TargetKind
      match?: TargetMatchCondition[]
      self?: boolean
      overlays?: string[]
    }

/**
 * Types for the `map.pick` capability — the extension asks the user to pick a
 * point or feature on the chart. `map.pick` returns at once; the answer is the
 * `map.picked` event, delivered only to the context that asked.
 */

/** Params of `map.pick`. */
export interface MapPickParams {
  /** Plain text the host shows while the pick is on. */
  prompt?: string
  /** What may be picked. Default `['position']`. */
  targets?: TargetEntry[]
}

/** Result of `map.pick`. */
export interface MapPickResult {
  pickId: string
}

/** Params of `map.cancelPick`. */
export interface MapCancelPickParams {
  pickId: string
}

/** Why a pick ended without a target. */
export type PickCancelReason = 'user' | 'extension' | 'superseded' | 'host'

/** Payload of a `map.picked` event: the user picked, or the pick was cancelled. */
export type MapPickedEvent =
  | { pickId: string; target: MapTarget; cancelled?: undefined }
  | { pickId: string; cancelled: true; reason: PickCancelReason }

/**
 * Stable `error.data.reason` strings for `map.pick` / `map.cancelPick`
 * failures. `map.pickBusy`: the user is in a modal interaction (drawing,
 * measuring, editing) that a pick must not interrupt.
 */
export type MapErrorReason = 'map.badRequest' | 'map.pickBusy' | 'map.notSupported'

/**
 * Types for the `actions` capability — manifest-declared actions the host
 * offers on chart targets. See the Plotter Extensions API spec, "Actions".
 */

/**
 * The host control an action takes over with its manifest `handles` field
 * (capability `actions.handlers`). Hosts and extensions ignore values they do
 * not know, so a later version may add controls without breaking either side.
 */
export type ActionHandles = 'edit' | 'delete'

/**
 * The target of a handled Edit or Delete (capability `actions.handlers`): a
 * stored waypoint, note, route or region. `position` is the point the user
 * selected, so it is there only when the control was chosen on the chart; in
 * a list or a dialog nothing was selected and the host sends none, nor makes
 * one up. `featurePosition` is there when the resource is a point with a
 * position of its own (a waypoint, a note that has one). For anything else,
 * fetch the resource by its `href`.
 */
export type HandledTarget =
  | (Omit<StoredTarget, 'kind' | 'position'> & {
      kind: 'waypoint' | 'note' | 'region'
      position?: [number, number]
    })
  | (Omit<RouteTarget, 'position'> & { position?: [number, number] })

/** The user chose one of the extension's actions on a target. */
export interface ChosenActionInvocation {
  /** The action's manifest id. */
  actionId: string
  target: MapTarget
  handles?: undefined
}

/**
 * The user chose the host's own Edit or Delete control on a resource the
 * action handles (capability `actions.handlers`). The host has done nothing to
 * the resource: editing or deleting it, and any confirmation, is the
 * extension's.
 */
export interface HandledActionInvocation {
  /** The action's manifest id. */
  actionId: string
  target: HandledTarget
  handles: ActionHandles
}

/**
 * One choice of one of the extension's actions: the payload of the
 * `action.invoked` event and of `HandshakeContext.invocation`. Narrow on
 * `handles` before reading `target.position`: only an ordinary choice is sure
 * to have one.
 */
export type ActionInvocation = ChosenActionInvocation | HandledActionInvocation

/** Payload of an `action.invoked` host event — delivered only to the owning extension's contexts. */
export type ActionInvokedEvent = ActionInvocation

/** Params of `actions.setVisibility` and `buttons.setVisibility`. */
export interface SetVisibilityParams {
  /** Manifest ids of the caller's own actions (or buttons). */
  ids: string[]
  visible: boolean
}

/** Stable `error.data.reason` strings for `actions.setVisibility` failures. */
export type ActionErrorReason = 'actions.badRequest' | 'actions.unknownId' | 'actions.notSupported'

/**
 * Stable `error.data.reason` strings for `buttons.setVisibility` (capability
 * `buttons.visibility`) and `buttons.decorate` (capability
 * `buttons.decorations`) failures.
 */
export type ButtonErrorReason = 'buttons.badRequest' | 'buttons.unknownId' | 'buttons.notSupported'

/**
 * How the host draws a button (capability `buttons.decorations`), in its own
 * colours for its theme and day/night display. `active` means the function the
 * button controls is switched on; it says nothing about whether the button can
 * be pressed.
 */
export type ButtonStyle = 'normal' | 'active' | 'warning' | 'alarm'

/**
 * Custom button colours, each a `#rrggbb` string, overriding those of the
 * button's style. One left out comes from the style. A host that cannot draw
 * custom colours ignores them and draws the style.
 */
export interface ButtonColors {
  fg?: string
  bg?: string
}

/**
 * The decorations `buttons.decorate` sets. One left out is unchanged; `null`
 * returns it to the button's manifest value. `colors` is replaced as a whole.
 */
export interface ButtonDecorations {
  style?: ButtonStyle | null
  colors?: ButtonColors | null
  /** A count shown on the button: a whole number, `0` or more. `0` shows no badge. */
  badge?: number | null
}

/** Params of `buttons.decorate`. */
export interface DecorateButtonsParams extends ButtonDecorations {
  /** Manifest ids of the caller's own buttons. */
  ids: string[]
}

/**
 * Types for the `resources.display` capability — showing and hiding individual
 * stored resources. It changes the user's own display choice, the way ticking
 * one waypoint in the host's list does; a `resources.setFilter` filter still
 * applies on top. Creating, editing and deleting resources is not part of it:
 * use the server's resources API, then `resources.show` the new id. See the
 * Plotter Extensions API spec, "Showing and hiding stored resources".
 */

/**
 * A resource collection whose display can be changed. The spec defines these
 * five; a host may accept any other type it displays, so any string is allowed.
 * Routes and charts have richer interfaces of their own (`route.*`, `chart.*`).
 */
export type DisplayResourceType =
  | 'routes'
  | 'waypoints'
  | 'regions'
  | 'notes'
  | 'charts'
  | (string & {})

/**
 * Params of `resources.show` and `resources.hide`. With `resources.display`
 * alone, `ids` is required. A host with `resources.displayMatch` also takes a
 * standing `match` (with or without `ids`; both given means listed AND
 * matching) and `exclusive` on `resources.show`, and `all` on either call.
 * `match` and `all` are standing choices: they apply to resources the host
 * loads, or that are created or edited, after the call. For each resource the
 * latest choice that applies to it wins; `all` and `exclusive` are resets.
 */
export interface ResourceDisplayParams {
  type: DisplayResourceType
  /** Resource ids (the keys of `/resources/<type>`); non-empty when given. Unknown ids are ignored. */
  ids?: string[]
  /**
   * `resources.show` only (capability `resources.displayMatch`): display the
   * resources of the type that match, now and as the host loads more.
   * Non-empty, AND-combined.
   */
  match?: ResourceMatchCondition[]
  /**
   * Capability `resources.displayMatch`: the whole type — everything on
   * `show`, nothing on `hide`. A reset; takes no `ids`, `match` or `exclusive`.
   */
  all?: true
  /**
   * `resources.show` only (capability `resources.displayMatch`): display
   * exactly the selection and no other resource of the type. A reset.
   */
  exclusive?: boolean
}

/** The selection the typed `client.resources.show` helper takes in place of an id list. */
export type ResourceSelection = Omit<ResourceDisplayParams, 'type'>

/** The selection the typed `client.resources.hide` helper takes in place of an id list. */
export type ResourceHideSelection = Pick<ResourceDisplayParams, 'ids' | 'all'>

/** Stable `error.data.reason` strings for `resources.show` / `resources.hide` failures. */
export type ResourceDisplayErrorReason =
  | 'resources.badRequest'
  | 'resources.typeNotSupported'
  | 'resources.notSupported'

/**
 * Types for the `resourceGroups` capability — applying a stored resource group
 * to the host's display. Groups are ordinary Signal K resources in the `groups`
 * collection; an extension creates, edits and lists them through the server's
 * resources API. The capability adds only what the host alone can do: apply one.
 * See the Plotter Extensions API spec, "Resource groups".
 */

/** The resource types a group can carry an instruction for. */
export type ResourceGroupType = 'routes' | 'waypoints' | 'regions' | 'charts'

/**
 * A resource group document, as stored at `/resources/groups/{id}`. Each list
 * is an instruction for its type, with three distinct meanings:
 * - `["a", …]` — display these (ids that resolve to no resource are ignored);
 * - `[]` — display none of this type;
 * - key absent — leave this type's display as it is.
 * `[]` and an absent key are **not** interchangeable.
 */
export interface ResourceGroup {
  name: string
  description?: string
  routes?: string[]
  waypoints?: string[]
  regions?: string[]
  charts?: string[]
}

/** Params of `resourceGroup.apply`. */
export interface ResourceGroupApplyParams {
  /** Id of the group in the server's `groups` collection. */
  id: string
}

/**
 * Result of `resourceGroup.apply`. `applied` lists every type for which the
 * host made a best-effort attempt to carry out the group's instruction. A type
 * the host did not act on — or whose key is absent from the group — is omitted.
 * It reports what the host **attempted**, not the resulting display.
 */
export interface ResourceGroupApplyResult {
  applied: ResourceGroupType[]
}

/**
 * Payload of a `resourceGroup.applied` host event — a group was applied.
 * Emitted **origin-transparently**: for an extension's `resourceGroup.apply`
 * and for the user choosing a group in the host's own UI. It reports an action,
 * not a readable state — there is no "current group" query.
 */
export interface ResourceGroupAppliedEvent extends ResourceGroupApplyResult {
  /** Id of the group that was applied. */
  id: string
}

/** Stable `error.data.reason` strings for `resourceGroup.*` host-method failures. */
export type ResourceGroupErrorReason =
  | 'resourceGroups.unknownId'
  | 'resourceGroups.fetchFailed'
  | 'resourceGroups.badRequest'
  | 'resourceGroups.notSupported'

/**
 * Types for the `windows` capability — an extension's iframe panels shown as
 * floating windows over the chart. Each window is its own context
 * (`context.kind === 'window'`) carrying `windowId` and `params`. Geometry the
 * extension sends is a request; the host clamps it and reports the actual
 * `bounds` in the window state. See the Plotter Extensions API spec, "Windows".
 */

/** Where a window is anchored in the host's window area. */
export type WindowAnchor =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'center-left'
  | 'center'
  | 'center-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'

/**
 * A length: CSS pixels as a number, or a percentage of the window area as a
 * string such as `"40%"`.
 */
export type WindowLength = number | `${number}%`

/**
 * Requested size and position, relative to the host's window area. `offset` is
 * measured inward from the anchored edges (on a centered axis, positive moves
 * right/down). Fields left out take the host's choice (on open) or keep their
 * current value (on update).
 */
export interface WindowGeometry {
  anchor?: WindowAnchor
  offset?: { x?: WindowLength; y?: WindowLength }
  width?: WindowLength
  height?: WindowLength
  minWidth?: WindowLength
  minHeight?: WindowLength
  maxWidth?: WindowLength
  maxHeight?: WindowLength
}

/** Params of `ui.openWindow`. */
export interface WindowOpenParams {
  /** Id of an iframe panel in the caller's manifest. */
  panel: string
  /** Handed to the window in its handshake as `context.params`. */
  params?: Record<string, unknown>
  /** Title-bar text; defaults to the panel's `title`. */
  title?: string
  geometry?: WindowGeometry
  /** Block the chart and every other window until closed. Default `false`. */
  modal?: boolean
  /** Whether the user may resize it. Default `true`. */
  resizable?: boolean
  /** Whether the user may move it. Default `true`. */
  movable?: boolean
  /** Default `'fixed'`; `'autoHide'` hides the title bar when idle. */
  titleBar?: 'fixed' | 'autoHide'
  /** What the user's close control does. Default `'close'`. */
  userClose?: 'close' | 'hide'
  /** `false` opens the window hidden (loaded, not shown). Default `true`. */
  visible?: boolean
  /** Reuse an open window of this panel instead of opening another. */
  single?: boolean
  /** Remember this window's geometry under this key (per extension). */
  restoreKey?: string
}

/** Params of `ui.updateWindow`. `windowId` defaults to self in a window context. */
export interface WindowUpdateParams {
  windowId?: string
  title?: string
  geometry?: WindowGeometry
  visible?: boolean
}

/** A window's actual position and size, in CSS px from the window area's top-left. */
export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

/** The size of the host's window area, in CSS px. */
export interface WindowArea {
  width: number
  height: number
}

/** How the host is showing a window. */
export type WindowPresentation = 'floating' | 'sheet' | 'fullscreen'

/**
 * A window's state — the result of `ui.openWindow` / `ui.updateWindow`, an
 * entry of `ui.listWindows`, and the payload of `window.state`.
 */
export interface WindowState {
  windowId: string
  /** The manifest panel the window shows. */
  panel: string
  title: string
  presentation: WindowPresentation
  bounds: WindowBounds
  area: WindowArea
  visible: boolean
  /** Host feature: collapsed to its title bar (still running). */
  collapsed: boolean
  /** Host feature: popped out into a separate browser window. */
  poppedOut: boolean
  modal: boolean
}

/** Result of `ui.listWindows` — the caller's extension's open windows. */
export interface WindowListResult {
  windows: WindowState[]
}

/** Payload of a `window.bounds` host event — a window's actual geometry changed. */
export interface WindowBoundsEvent {
  windowId: string
  bounds: WindowBounds
  area: WindowArea
}

/** Payload of a `window.state` host event (visibility, collapse, pop-out, presentation or title changed). */
export type WindowStateEvent = WindowState

/** Why a window closed. */
export type WindowCloseReason = 'user' | 'extension' | 'host'

/** Payload of a `window.closed` host event — the window closed and its page unloaded. */
export interface WindowClosedEvent {
  windowId: string
  reason: WindowCloseReason
}

/** Stable `error.data.reason` strings for window host-method failures. */
export type WindowErrorReason =
  | 'windows.badRequest'
  | 'windows.unknownId'
  | 'windows.limit'
  | 'windows.modalOpen'
  | 'windows.notSupported'
  | 'UNKNOWN_PANEL'

/**
 * Types for the `ui.reload` capability — reload the host's whole page, so a
 * touch-only or kiosk display can be refreshed without a keyboard. See the
 * Plotter Extensions API spec, "Reloading the host".
 */

/** Params of `ui.reload`. */
export interface UiReloadParams {
  /**
   * Fetch the host application from the server rather than from a copy the
   * host keeps for offline use (a service worker's cache, for example). A host
   * that keeps no such copy treats it as a normal reload. Default `false`.
   */
  hard?: boolean
}

/**
 * Stable `error.data.reason` strings for `ui.reload` failures. A host refuses
 * the call from a `background` context with `ui.notAllowed`.
 */
export type UiReloadErrorReason = 'ui.badRequest' | 'ui.notAllowed' | 'ui.notSupported'

/**
 * Types for the `overlays.image` capability — map layers whose pixels an
 * extension's background runtime draws and the host composites. The host asks
 * for frames (`overlay.request`); the runtime answers with `overlay.frame`,
 * whose `image` is an `ImageBitmap` sent in the `postMessage` transfer list —
 * the one non-JSON value on the wire. See the Plotter Extensions API spec,
 * "Map overlays".
 */

/** Where an overlay sits relative to the host's own content. */
export type OverlayBand = 'aboveCharts' | 'aboveResources'

/**
 * The kind of overlay: `image` (capability `overlays.image`, the extension
 * draws the pixels) or `data` (capability `overlays.data`, the host draws data
 * and a MapLibre style the extension supplies).
 */
export type OverlayType = 'image' | 'data'

/** Why a host skipped a data-overlay layer it could not draw exactly. */
export type SkippedLayerReason = 'layerType' | 'property' | 'source'

/** A data-overlay layer the host does not draw — an entry of `OverlayInfo.skippedLayers`. */
export interface SkippedLayer {
  /** The layer's id in the overlay's style. */
  id: string
  reason: SkippedLayerReason
  /** Free text for a person reading a log, e.g. the layer type or property. */
  detail?: string
}

/** An overlay's current state — an entry of `overlay.list`. */
export interface OverlayInfo {
  /** The overlay's manifest id. */
  id: string
  title: string
  /** Absent from hosts that predate `overlays.data`; read it as `image`. */
  type?: OverlayType
  band: OverlayBand
  visible: boolean
  /** 0..1 */
  opacity: number
  /** The host has paused the overlay to stay within its budget. */
  suspended: boolean
  /** Data overlays only: the style's layers the host does not draw. Empty when it draws them all. */
  skippedLayers?: SkippedLayer[]
}

/** Result of `overlay.list` — the caller's extension's overlays. */
export interface OverlayListResult {
  overlays: OverlayInfo[]
}

/**
 * Payload of an `overlay.request` host event — the host wants a frame. The
 * image covers `extent`, a north-up axis-aligned box in EPSG:3857 metres
 * `[minX, minY, maxX, maxY]` (it may run past ±20037508.34 across the
 * antimeridian), with pixels spaced evenly in Mercator; row 0 is the north
 * edge.
 */
export interface OverlayRequestEvent {
  overlayId: string
  requestId: string
  extent: [number, number, number, number]
  /** The same box as lon/lat `[west, south, east, north]` (west > east across the antimeridian). */
  bounds: [number, number, number, number]
  /** Image size in pixels. */
  width: number
  height: number
  /** Image pixels per CSS pixel, chosen by the host. */
  pixelRatio: number
  /** Metres per image pixel. */
  resolution: number
  zoom: number
  /** Map rotation, radians clockwise. Advisory: for keeping labels upright only. */
  rotation: number
  /**
   * Least time, in ms, the host leaves between live frames it accepts. Absent
   * when the host does not say; a faster live frame is refused as
   * `overlays.throttled`.
   */
  liveInterval?: number
}

/** Params of `overlay.frame`. */
export interface OverlayFrameParams {
  overlayId: string
  /** The request this frame answers; omit for a live update of the latest request's extent. */
  requestId?: string
  extent: [number, number, number, number]
  /** Transparent, premultiplied-alpha image of the requested size; transferred. */
  image: ImageBitmap
}

/** Why the host refused a frame (a result, not an error). */
export type OverlayFrameRefusal = 'overlays.superseded' | 'overlays.throttled'

/** Result of `overlay.frame`. */
export interface OverlayFrameResult {
  accepted: boolean
  reason?: OverlayFrameRefusal
}

/**
 * Payload of an `overlay.state` host event — an overlay was shown, hidden,
 * faded, suspended or resumed, or its granted live-frame interval changed.
 */
export interface OverlayStateEvent {
  overlayId: string
  visible: boolean
  opacity: number
  suspended: boolean
  /**
   * The live-frame interval, in ms, the host now grants this image overlay,
   * sent when it changes without a new request (capability
   * `overlays.animated`). Pace by the latest value from a request or this event.
   */
  liveInterval?: number
}

/**
 * Types for the `overlays.data` capability — map layers the host draws from
 * data and a MapLibre style (version 8) the extension supplies. The style and
 * its GeoJSON travel as plain JSON and are typed loosely here; the bus does not
 * validate them. See the Plotter Extensions API spec, "Data overlays".
 */

/** A MapLibre style document as a data overlay uses it. The host reads `version`, `state`, `sources` and `layers`. */
export interface OverlayStyle {
  version: 8
  /** Runtime variables read with `["global-state", name]`, and their defaults. */
  state?: Record<string, { default: unknown }>
  sources: Record<string, Record<string, unknown>>
  layers: Record<string, unknown>[]
  [key: string]: unknown
}

/** A tile to fetch again: `[z, x, y]`, as substituted into the source's `tiles` template (XYZ scheme). */
export type OverlayTileId = [number, number, number]

/** Params of `overlay.refresh` — fetch some or all of a source's data again. */
export interface OverlayRefreshParams {
  overlayId: string
  /** The source's id in the overlay's style. */
  source: string
  /** Only these tiles; omit to fetch the whole source again. */
  tiles?: OverlayTileId[]
}

/** A GeoJSON feature as `overlay.setData` carries it. `upsert` features must have `id`. */
export interface OverlayFeature {
  type: 'Feature'
  id?: string | number
  geometry: Record<string, unknown> | null
  properties?: Record<string, unknown> | null
}

/**
 * Params of `overlay.setData` for a `geojson` source: either `data`, which
 * replaces every feature, or `upsert` / `remove`, which change features by
 * `id`. `data` cannot be combined with `upsert` or `remove`.
 */
export interface OverlaySetDataParams {
  overlayId: string
  source: string
  /** A GeoJSON object (usually a FeatureCollection) replacing the source's data. */
  data?: Record<string, unknown>
  /** Features added, or replacing the feature with the same `id`. */
  upsert?: OverlayFeature[]
  /** Ids of features to remove. */
  remove?: (string | number)[]
}

/**
 * Params of `overlay.setLayer` — change one layer of a data overlay. Each named
 * paint or layout property is replaced; `null` restores what the style
 * declared. `filter` replaces the filter; `filter: null` removes it.
 */
export interface OverlaySetLayerParams {
  overlayId: string
  /** The layer's id in the overlay's style. */
  layer: string
  paint?: Record<string, unknown>
  layout?: Record<string, unknown>
  filter?: unknown[] | null
}

/** Params of `overlay.setState` — set `global-state` variables; `null` restores a variable's default. */
export interface OverlaySetStateParams {
  overlayId: string
  values: Record<string, unknown>
}

/**
 * Stable `error.data.reason` strings for `overlay.*` host-method failures.
 * `overlays.unsupported` refuses a data-overlay change the host cannot draw;
 * the layer stays as it was.
 */
export type OverlayErrorReason =
  | 'overlays.unknownId'
  | 'overlays.badRequest'
  | 'overlays.unsupported'
  | 'overlays.notSupported'

/**
 * Types for the `panels.state` capability — whether each of an extension's
 * loaded panels is on screen. `visible` is the host's presentation (its drawer
 * showing the panel, its dialog open), not the browser tab's visibility. A
 * panel shown in a window is a `window` context and is not covered here. See
 * the Plotter Extensions API spec, "Panel state".
 */

/** A loaded panel's state — an entry of `ui.listPanels` and the payload of `panel.state`. */
export interface PanelState {
  /** The panel's manifest id. */
  panel: string
  /** Whether the host is presenting the panel in its UI. */
  visible: boolean
  /** Host feature: shown reduced to its header (still `visible`). Always `false` without it. */
  collapsed: boolean
  /** Configuration panels opened for a widget instance: the instance being configured. */
  targetInstance?: string
  /** Configuration panels opened for an overlay: the overlay being configured. */
  targetOverlay?: string
}

/** Result of `ui.listPanels` — the caller's extension's loaded panels. */
export interface PanelListResult {
  panels: PanelState[]
}

/** Payload of a `panel.state` host event — a loaded panel was shown, hidden, collapsed or expanded. */
export type PanelStateEvent = PanelState

/** Stable `error.data.reason` strings for `ui.listPanels` failures. */
export type PanelErrorReason = 'panels.notSupported'

/**
 * Types for the `events.publish` capability — extension-originated events. A
 * context publishes a topic and the host delivers it, exactly like a host
 * event, to every subscribed context in `scope` (the publisher included). The
 * delivered event carries no sender identity. The `publish` button action
 * (deprecated alias `sendMessage`) is the same operation. See the Plotter
 * Extensions API spec, "Publishing events".
 */

/** Who may receive a published event. */
export type PublishScope = 'all' | 'extension'

/** Params of `events.publish`. */
export interface PublishParams {
  /** Literal event name: non-empty, no `*`, not in the `bus.*` namespace. */
  topic: string
  /** Delivered unchanged as the event's `params`. */
  params?: unknown
  /** Default `'all'`. */
  scope?: PublishScope
}

/** Stable `error.data.reason` strings for `events.publish` failures. */
export type PublishErrorReason = 'events.badRequest'
