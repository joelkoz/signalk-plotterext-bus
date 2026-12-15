import { BusEndpoint, EventHandler } from './endpoint'
import { BusPort, windowPort } from './port'
import {
  ButtonDecorations,
  ChartLayer,
  DecorateButtonsParams,
  DisplayState,
  EVENT_HANDSHAKE,
  EVENT_READY,
  Handshake,
  HandshakeContext,
  MapPickParams,
  MapPickResult,
  MapView,
  NightModeState,
  OverlayFrameParams,
  OverlayFrameResult,
  OverlayInfo,
  OverlayListResult,
  OverlayRefreshParams,
  OverlaySetDataParams,
  OverlaySetLayerParams,
  OverlaySetStateParams,
  PanelListResult,
  PanelState,
  PublishScope,
  DisplayResourceType,
  ReadyParams,
  ResourceDisplayParams,
  ResourceHideSelection,
  ResourceSelection,
  ResourceGroupApplyResult,
  RouteData,
  RoutePoint,
  RouteSummary,
  RPC_ERRORS,
  RpcError,
  SetVisibilityParams,
  SignalKValueEvent,
  StateGetParams,
  StateOptions,
  StateScope,
  StateSetParams,
  UiReloadParams,
  WindowListResult,
  WindowOpenParams,
  WindowState,
  WindowUpdateParams
} from './protocol'

export interface ConnectOptions {
  /** Transport. Defaults to window.postMessage to window.parent. */
  port?: BusPort
  /**
   * Caller-asserted context id, sent in the `bus.ready` payload. A host that
   * adopts caller ids (an embedding-host connection) uses it as `context.id`;
   * standard extension hosts ignore it. Omit for the standard extension case.
   */
  id?: string
  /** Interval for re-sending bus.ready until the handshake arrives. */
  readyIntervalMs?: number
  /** How long to wait for the host handshake before rejecting. */
  timeoutMs?: number
  /** Default timeout for host API calls. */
  callTimeoutMs?: number
  onError?: (err: unknown) => void
}

export type Unsubscribe = () => Promise<void>

/**
 * The extension side of the bus: one per iframe context (panel, widget, or
 * background runtime). Create via connectExtension().
 */
export class ExtensionClient {
  readonly handshake: Handshake
  readonly endpoint: BusEndpoint

  constructor(endpoint: BusEndpoint, handshake: Handshake) {
    this.endpoint = endpoint
    this.handshake = handshake
  }

  get context(): HandshakeContext {
    return this.handshake.context
  }

  get apiVersion(): string {
    return this.handshake.apiVersion
  }

  get capabilities(): string[] {
    return this.handshake.capabilities
  }

  hasCapability(id: string): boolean {
    return this.handshake.capabilities.includes(id)
  }

  /**
   * Call a host API method. `opts.transfer` moves the listed objects instead
   * of copying them — only `overlay.frame` needs it in this version.
   */
  call(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; transfer?: Transferable[] }
  ): Promise<unknown> {
    return this.endpoint.call(method, params, opts)
  }

  /** Send a notification to the host. */
  notify(method: string, params?: unknown): void {
    this.endpoint.notify(method, params)
  }

  /**
   * Subscribe to host events matching wildcard patterns. Registers both the
   * host-side forwarding subscription and local dispatch; the returned
   * function tears down both.
   */
  async subscribe(
    patterns: string[],
    handler: EventHandler
  ): Promise<Unsubscribe> {
    const off = this.endpoint.onEvent(patterns, handler)
    let subscriptionId: string
    try {
      const result = (await this.call('events.subscribe', { patterns })) as {
        subscriptionId: string
      }
      subscriptionId = result.subscriptionId
    } catch (err) {
      off()
      throw err
    }
    return async () => {
      off()
      await this.call('events.unsubscribe', { subscriptionId }).catch(() => {
        // Best-effort: the host may already have dropped the connection.
      })
    }
  }

  /**
   * Publish an event onto the bus (capability `events.publish`). The host
   * delivers it to every context in `scope` whose subscriptions match —
   * including this one — exactly as it delivers host events. `scope` defaults
   * to `'all'` (any extension); `'extension'` keeps it to this extension's own
   * contexts. Resolves once the host has delivered it; there is no reply.
   */
  async publish(
    topic: string,
    params?: unknown,
    scope?: PublishScope
  ): Promise<void> {
    await this.call('events.publish', {
      topic,
      ...(params !== undefined ? { params } : {}),
      ...(scope ? { scope } : {})
    })
  }

  /**
   * Reload the host's whole page (capability `ui.reload`) — a refresh control
   * for touch-only and kiosk displays. Call it only when the user asks: the
   * reload unloads every extension context and discards anything not saved
   * with `state.set`. The host answers first, then reloads. `hard: true` asks
   * the host to bypass any copy of itself it keeps for offline use. A host
   * refuses the call from a `background` context (`ui.notAllowed`).
   */
  async reload(params: UiReloadParams = {}): Promise<void> {
    await this.call('ui.reload', params)
  }

  /**
   * Host-persisted key/value state (see spec: State Storage). The second
   * argument is the scope string, or `{ scope?, storage? }` to choose the
   * store as well (`storage: 'device'` needs capability `state.storage`).
   */
  readonly state = {
    get: async (
      keys?: string[],
      options?: StateScope | StateOptions
    ): Promise<Record<string, unknown>> => {
      const result = (await this.call('state.get', {
        ...stateOptions(options),
        ...(keys ? { keys } : {})
      } satisfies StateGetParams)) as { values: Record<string, unknown> }
      return result.values ?? {}
    },
    set: async (
      values: Record<string, unknown>,
      options?: StateScope | StateOptions
    ): Promise<void> => {
      await this.call('state.set', {
        ...stateOptions(options),
        values
      } satisfies StateSetParams)
    }
  }

  /** Signal K data relayed by the host (capabilities signalk.stream / .put). */
  readonly signalk = {
    /**
     * Subscribe to Signal K path values. The host publishes them as
     * `sk.<path>` events; this helper hides the event-name mapping and
     * establishes both the event-forwarding subscription and the host's
     * upstream Signal K subscription.
     */
    subscribe: async (
      paths: string[],
      handler: (ev: SignalKValueEvent) => void
    ): Promise<Unsubscribe> => {
      const patterns = paths.map((p) => `sk.${p}`)
      const offEvents = await this.subscribe(patterns, (_name, params) =>
        handler(params as SignalKValueEvent)
      )
      let subscriptionId: string
      try {
        const result = (await this.call('signalk.subscribe', { paths })) as {
          subscriptionId: string
        }
        subscriptionId = result.subscriptionId
      } catch (err) {
        await offEvents()
        throw err
      }
      return async () => {
        await offEvents()
        await this.call('signalk.unsubscribe', { subscriptionId }).catch(
          () => {}
        )
      }
    },
    put: (path: string, value: unknown): Promise<unknown> => {
      return this.call('signalk.put', { path, value })
    }
  }

  /**
   * The host's visible routes (capability `routes`). Thin **typed** wrappers over
   * the host's `route.*` methods — each just delegates to `this.call(...)`, so a
   * plain-JS extension can call `client.call('route.replace', …)` directly and a
   * TypeScript extension gets the typed `client.route.replace(…)` sugar with no
   * behavioural difference. Follow lifecycle + mutations by subscribing to
   * `route.**` events (`RouteVisibleEvent` / `RouteDirtyEvent` / `RouteSavedEvent`
   * / `RouteHiddenEvent`). Further operations (rename/point ops) extend this
   * surface as the capability fills out.
   */
  readonly route = {
    list: async (): Promise<RouteSummary[]> => {
      const result = (await this.call('route.list')) as {
        routes?: RouteSummary[]
      }
      return result.routes ?? []
    },
    create: async (opts: {
      points: RoutePoint[]
      name?: string
      description?: string
    }): Promise<{ routeId: string; rev: number }> => {
      // A route needs at least two points to form a segment; the host rejects
      // fewer with routes.badRequest.
      return (await this.call('route.create', opts)) as {
        routeId: string
        rev: number
      }
    },
    get: async (routeId: string): Promise<RouteData> => {
      return (await this.call('route.get', { routeId })) as RouteData
    },
    replace: async (
      routeId: string,
      points: RoutePoint[]
    ): Promise<{ rev: number }> => {
      return (await this.call('route.replace', { routeId, points })) as {
        rev: number
      }
    },
    save: async (
      routeId: string,
      opts?: { name?: string; description?: string; dialog?: boolean }
    ): Promise<{ href: string; rev: number }> => {
      return (await this.call('route.save', {
        routeId,
        ...(opts ?? {})
      })) as { href: string; rev: number }
    },
    show: async (ref: string): Promise<{ routeId: string; rev: number }> => {
      return (await this.call('route.show', { ref })) as {
        routeId: string
        rev: number
      }
    },
    hide: async (routeId: string): Promise<void> => {
      await this.call('route.hide', { routeId })
    },
    delete: async (routeId: string): Promise<void> => {
      await this.call('route.delete', { routeId })
    }
  }

  /**
   * The host's chart layers (capability `charts`). Thin **typed** wrappers over
   * the host's `chart.*` methods — a lightweight facade over the charts the host
   * already manages: enumerate them, toggle visibility, opacity and stacking
   * order (all batch). It does not create, add, or delete chart sources. Follow
   * changes (from any origin, including the host's own chart controls) by
   * subscribing to `chart.**` events (`ChartVisibilityEvent` / `ChartOpacityEvent`
   * / `ChartOrderEvent` / `ChartTimeEvent`) and re-reading `chart.list` where
   * needed. As with every wrapper, a plain-JS extension can call
   * `client.call('chart.list', …)` directly with no behavioural difference.
   */
  readonly chart = {
    list: async (): Promise<ChartLayer[]> => {
      const result = (await this.call('chart.list')) as { charts?: ChartLayer[] }
      return result.charts ?? []
    },
    setVisibility: async (ids: string[], visible: boolean): Promise<void> => {
      await this.call('chart.setVisibility', { ids, visible })
    },
    setOpacity: async (ids: string[], opacity: number): Promise<void> => {
      await this.call('chart.setOpacity', { ids, opacity })
    },
    setOrder: async (order: string[]): Promise<void> => {
      await this.call('chart.setOrder', { order })
    },
    /**
     * Retarget time-varying charts to an ISO 8601 instant, or back to their
     * live frame with `null` (sub-capability `charts.time`). Follow changes via
     * the `chart.time` event (`ChartTimeEvent`).
     */
    setTime: async (ids: string[], time: string | null): Promise<void> => {
      await this.call('chart.setTime', { ids, time })
    }
  }

  /**
   * The host's night-vision display mode (capability `nightMode`). Read the
   * current `{ enabled, auto }` state, change it, and follow changes by
   * subscribing to the `nightMode.changed` event (`NightModeChangedEvent`).
   * `set` expresses the three states the spec defines: force on
   * (`{ enabled: true }`), force off (`{ enabled: false }`), follow the server
   * (`{ auto: true }`); setting `enabled` implies `auto: false`. As with every
   * wrapper, a plain-JS extension can call `client.call('nightMode.get' |
   * 'nightMode.set', …)` directly with no behavioural difference.
   */
  readonly nightMode = {
    get: async (): Promise<NightModeState> => {
      return (await this.call('nightMode.get')) as NightModeState
    },
    set: async (state: Partial<NightModeState>): Promise<void> => {
      await this.call('nightMode.set', state)
    }
  }

  /**
   * How the host draws the panels on its chart (capability `display`). Read
   * the current `{ panelOpacity, colorScheme }` state and follow changes by
   * subscribing to the `display.changed` event (`DisplayChangedEvent`). The
   * state is read-only; the user chooses it in the host.
   */
  readonly display = {
    get: async (): Promise<DisplayState> => {
      return (await this.call('display.get')) as DisplayState
    }
  }

  /**
   * Panel visibility (capability `panels.state`): the state of each of this
   * extension's loaded panels. Follow changes with the `panel.state` event,
   * which every context of the extension receives; subscribe first, then
   * `list()`, so no change is missed. A plain-JS extension can call
   * `client.call('ui.listPanels')` with no behavioural difference.
   */
  readonly panels = {
    list: async (): Promise<PanelState[]> => {
      const r = (await this.call('ui.listPanels')) as PanelListResult
      return r.panels
    }
  }

  /**
   * Map overlays. `list()`, `setVisibility()` and `setOpacity()` apply to both
   * kinds, and the host reports visibility with `overlay.state`
   * (`OverlayStateEvent`).
   *
   * Image overlays (capability `overlays.image`): map layers this extension's
   * background runtime draws. The host asks for frames with the
   * `overlay.request` event (`OverlayRequestEvent`); the runtime answers each
   * request with `frame()`, keeping one frame in flight. `frame()` transfers
   * `image`, so the caller no longer owns it afterwards. A plain-JS extension
   * can call `client.call('overlay.frame', params, { transfer: [image] })`
   * with no behavioural difference.
   *
   * Data overlays (capability `overlays.data`): map layers the host draws from
   * the extension's data and MapLibre style. `refresh()`, `setData()`,
   * `setLayer()` and `setState()` change one while it is shown.
   */
  readonly overlays = {
    list: async (): Promise<OverlayInfo[]> => {
      const r = (await this.call('overlay.list')) as OverlayListResult
      return r.overlays
    },
    setVisibility: async (ids: string[], visible: boolean): Promise<void> => {
      await this.call('overlay.setVisibility', { ids, visible })
    },
    setOpacity: async (ids: string[], opacity: number): Promise<void> => {
      await this.call('overlay.setOpacity', { ids, opacity })
    },
    frame: async (params: OverlayFrameParams): Promise<OverlayFrameResult> => {
      return (await this.call('overlay.frame', params, {
        transfer: [params.image]
      })) as OverlayFrameResult
    },
    refresh: async (params: OverlayRefreshParams): Promise<void> => {
      await this.call('overlay.refresh', params)
    },
    setData: async (params: OverlaySetDataParams): Promise<void> => {
      await this.call('overlay.setData', params)
    },
    setLayer: async (params: OverlaySetLayerParams): Promise<void> => {
      await this.call('overlay.setLayer', params)
    },
    setState: async (overlayId: string, values: Record<string, unknown>): Promise<void> => {
      await this.call('overlay.setState', { overlayId, values } satisfies OverlaySetStateParams)
    }
  }

  /**
   * Floating windows (capability `windows`): show one of this extension's
   * iframe panels in a window over the chart. Geometry is a request — read the
   * actual `bounds` from the returned `WindowState`, and follow changes with
   * the `window.bounds` / `window.state` / `window.closed` events. Windows
   * belong to the extension, so any of its contexts may manage them; in a
   * `window` context, `update` / `focus` / `close` default to the window
   * itself when `windowId` is left out. A plain-JS extension can call
   * `client.call('ui.openWindow', …)` and friends directly with no
   * behavioural difference.
   */
  readonly windows = {
    open: async (params: WindowOpenParams): Promise<WindowState> => {
      return (await this.call('ui.openWindow', params)) as WindowState
    },
    update: async (params: WindowUpdateParams): Promise<WindowState> => {
      return (await this.call('ui.updateWindow', params)) as WindowState
    },
    focus: async (windowId?: string): Promise<void> => {
      await this.call('ui.focusWindow', windowId === undefined ? {} : { windowId })
    },
    close: async (windowId?: string): Promise<void> => {
      await this.call('ui.closeWindow', windowId === undefined ? {} : { windowId })
    },
    list: async (): Promise<WindowState[]> => {
      const r = (await this.call('ui.listWindows')) as WindowListResult
      return r.windows
    }
  }

  /**
   * Show and hide individual stored resources — one waypoint, note, region,
   * route or chart — without touching the rest of that type (capability
   * `resources.display`). `show` never hides anything; `hide` never hides
   * anything unlisted. Ids the host has not seen yet are accepted, so a
   * resource just created through the server's resources API can be shown
   * straight away. A host that cannot change a type's display rejects with
   * `resources.typeNotSupported`. Routes and charts have richer interfaces in
   * `route` and `chart`. Resource queries and filters (`resources.list`,
   * `resources.setFilter`) go through `client.call`. A plain-JS extension can
   * call `client.call('resources.show' | 'resources.hide', { type, ids })`
   * directly with no behavioural difference.
   *
   * With `resources.displayMatch`, pass a selection instead of an id list:
   * `show(type, { match })` displays every matching resource, including ones
   * the host loads later; `exclusive: true` makes the display exactly the
   * selection; `{ all: true }` on `show` or `hide` resets the type to
   * everything or nothing. Check the capability first: an older host may
   * ignore these fields.
   */
  readonly resources: {
    show(type: DisplayResourceType, selection: string[] | ResourceSelection): Promise<void>
    hide(type: DisplayResourceType, selection: string[] | ResourceHideSelection): Promise<void>
  } = {
    show: (type, sel) => this.displayCall('resources.show', type, sel),
    hide: (type, sel) => this.displayCall('resources.hide', type, sel)
  }

  private async displayCall(
    method: 'resources.show' | 'resources.hide',
    type: DisplayResourceType,
    sel: string[] | ResourceSelection
  ): Promise<void> {
    const params: ResourceDisplayParams = Array.isArray(sel) ? { type, ids: sel } : { type, ...sel }
    await this.call(method, params)
  }

  /**
   * Apply a stored resource group to the host's display (capability
   * `resourceGroups`). Resolves to `{ applied }` — the types the host made a
   * best-effort attempt to carry out; a type it did not act on is omitted.
   * Follow applies from any origin (including the user's own group picker) via
   * the `resourceGroup.applied` event (`ResourceGroupAppliedEvent`). Group CRUD
   * is not here: use the server's resources API (`/resources/groups`). A
   * plain-JS extension can call `client.call('resourceGroup.apply', { id })`
   * directly with no behavioural difference.
   */
  readonly resourceGroup = {
    apply: async (id: string): Promise<ResourceGroupApplyResult> => {
      return (await this.call('resourceGroup.apply', {
        id
      })) as ResourceGroupApplyResult
    }
  }

  /**
   * The host's chart viewport (capability `map`). Read the current
   * `{ center, zoom, bounds, rotation? }`, drive it, and follow it by subscribing to the
   * `map.view` event (`MapViewEvent`), which carries the same shape and fires
   * once per settled pan/zoom. Seed with `getView` so a follower has a view
   * before the first change. As with every wrapper, a plain-JS extension can
   * call `client.call('map.getView' | 'map.center' | 'map.fitBounds', …)`
   * directly with no behavioural difference.
   */
  readonly map = {
    getView: async (): Promise<MapView> => {
      return (await this.call('map.getView')) as MapView
    },
    center: async (
      position: [number, number],
      zoom?: number
    ): Promise<void> => {
      await this.call('map.center', {
        position,
        ...(typeof zoom === 'number' ? { zoom } : {})
      })
    },
    /**
     * Fit the chart to `[west, south, east, north]`. A box crossing the
     * antimeridian may be given as `west > east` (the API's form) or unwrapped
     * (`east` past 180); the host fits it the short way round.
     */
    fitBounds: async (
      bounds: [number, number, number, number]
    ): Promise<void> => {
      await this.call('map.fitBounds', { bounds })
    },
    /**
     * Ask the user to pick a point or feature (capability `map.pick`). Resolves
     * at once with the `pickId`; the answer arrives later as the `map.picked`
     * event (`MapPickedEvent`), delivered only to this context — subscribe to
     * it before calling.
     */
    pick: async (params: MapPickParams = {}): Promise<MapPickResult> => {
      return (await this.call('map.pick', params)) as MapPickResult
    },
    /** End this context's pick if it is still on. Resolves either way. */
    cancelPick: async (pickId: string): Promise<void> => {
      await this.call('map.cancelPick', { pickId })
    }
  }

  /**
   * The extension's manifest actions (capability `actions`). The host offers
   * them on chart targets and reports a choice with the `action.invoked` event
   * (`ActionInvokedEvent`), or in `context.invocation` for a panel or window
   * the action loaded. With `actions.handlers` an action that declares
   * `handles` runs from the host's own Edit or Delete control instead, and the
   * invocation carries `handles`. `setVisibility` shows and hides actions that
   * depend on the extension's state (a hidden handler gives the control back
   * to the host); it is not persisted, so set it again on load.
   */
  readonly actions = {
    setVisibility: async (ids: string[], visible: boolean): Promise<void> => {
      await this.call('actions.setVisibility', { ids, visible } satisfies SetVisibilityParams)
    }
  }

  /**
   * The extension's toolbar buttons. `setVisibility` (capability
   * `buttons.visibility`) shows and hides them; `decorate` (capability
   * `buttons.decorations`) sets their style, custom colours and badge. Neither
   * is persisted, so set them again on load.
   */
  readonly buttons = {
    setVisibility: async (ids: string[], visible: boolean): Promise<void> => {
      await this.call('buttons.setVisibility', { ids, visible } satisfies SetVisibilityParams)
    },
    decorate: async (ids: string[], decorations: ButtonDecorations): Promise<void> => {
      await this.call('buttons.decorate', { ...decorations, ids } satisfies DecorateButtonsParams)
    }
  }

  close(): void {
    this.endpoint.close()
  }
}

function stateOptions(options?: StateScope | StateOptions): StateOptions {
  const { scope, storage } =
    typeof options === 'string' ? { scope: options, storage: undefined } : (options ?? {})
  return {
    ...(scope ? { scope } : {}),
    ...(storage ? { storage } : {})
  }
}

/**
 * Connect to the host from inside an extension iframe. Sends `bus.ready`
 * (repeating until answered) and resolves once the host's `bus.handshake`
 * arrives.
 */
export function connectExtension(
  opts: ConnectOptions = {}
): Promise<ExtensionClient> {
  // Default transport: postMessage to the embedding window. Origin checks
  // are relaxed to '*' on the extension side because the host page's origin
  // may legitimately differ from the extension asset origin (e.g. a host dev
  // server embedding extension assets served by the Signal K server); the
  // peer-source check in windowPort still applies, and the host side
  // enforces a strict origin for the extension's frame.
  const port =
    opts.port ??
    windowPort((globalThis as unknown as Window).parent as Window, {
      origin: '*'
    })
  const endpoint = new BusEndpoint({
    port,
    callTimeoutMs: opts.callTimeoutMs,
    onError: opts.onError
  })
  const readyParams: ReadyParams | undefined = opts.id ? { id: opts.id } : undefined
  return new Promise<ExtensionClient>((resolve, reject) => {
    let done = false
    const off = endpoint.onEvent([EVENT_HANDSHAKE], (_name, params) => {
      if (done) return
      done = true
      cleanup()
      resolve(new ExtensionClient(endpoint, params as Handshake))
    })
    const interval = setInterval(
      () => endpoint.notify(EVENT_READY, readyParams),
      opts.readyIntervalMs ?? 250
    )
    const timeout = setTimeout(() => {
      if (done) return
      done = true
      cleanup()
      endpoint.close()
      reject(
        new RpcError('Timed out waiting for host handshake', {
          code: RPC_ERRORS.TIMEOUT,
          reason: 'HANDSHAKE_TIMEOUT'
        })
      )
    }, opts.timeoutMs ?? 10_000)
    const cleanup = () => {
      off()
      clearInterval(interval)
      clearTimeout(timeout)
    }
    endpoint.notify(EVENT_READY, readyParams)
  })
}

export * from './protocol'
export * from './wildcard'
export * from './bounds'
export { BusEndpoint } from './endpoint'
export type { MethodHandler, MethodContext, EventHandler } from './endpoint'
export * from './port'
