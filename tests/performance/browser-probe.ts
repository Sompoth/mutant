/** Installed by Playwright before Pixi/React load; no hooks or timers ship with the game. */
export interface BrowserSample {
  draws: number
  textureBytes: number
  updateMs: number[]
  submissionMs: number[]
  backingWrites: number
  textureUploads: number
  buffersCreated: number
  buffersDeleted: number
  shaderCalls: number
  shaderMs: number
  commits: number
  socketMs: number[]
  gpuDrawMs: number[]
  gpuTimer: boolean
  scene?: {
    entities: number
    drawn: number
    particles: number
    pool: number
    created?: number
    reused?: number
  }
}
declare global {
  interface Window {
    arenaProbe?: BrowserSample
  }
}
export function installBrowserProbe() {
  const p: BrowserSample = {
    draws: 0,
    textureBytes: 0,
    textureUploads: 0,
    backingWrites: 0,
    updateMs: [],
    submissionMs: [],
    buffersCreated: 0,
    buffersDeleted: 0,
    shaderCalls: 0,
    shaderMs: 0,
    commits: 0,
    socketMs: [],
    gpuDrawMs: [],
    gpuTimer: false,
  }
  window.arenaProbe = p
  for (const side of ['width', 'height']) {
    const dimension = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, side)
    if (!dimension?.set) continue
    Object.defineProperty(HTMLCanvasElement.prototype, side, {
      ...dimension,
      set(value: number) {
        if (this.hasAttribute('data-profile')) p.backingWrites++
        dimension.set!.call(this, value)
      },
    })
  }
  Object.assign(window, {
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberRoot: () => {
        p.commits++
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
      checkDCE: () => {},
    },
  })
  let mark = -1
  const raf = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = (callback) =>
    raf((time) => {
      mark = -1
      const start = performance.now()
      try {
        callback(time)
      } finally {
        if (mark >= start) {
          p.updateMs.push(mark - start)
          p.submissionMs.push(performance.now() - mark)
        }
      }
    })
  document.addEventListener('arena-profile', (event) => {
    mark = performance.now()
    p.scene = (event as CustomEvent<NonNullable<BrowserSample['scene']>>).detail
  })
  const message = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')
  if (message?.set)
    Object.defineProperty(WebSocket.prototype, 'onmessage', {
      ...message,
      set(handler: ((e: MessageEvent) => void) | null) {
        message.set!.call(
          this,
          handler &&
            ((e: MessageEvent) => {
              const t = performance.now()
              try {
                handler.call(this, e)
              } finally {
                p.socketMs.push(performance.now() - t)
              }
            }),
        )
      },
    })
  const textures = new WeakMap<WebGLTexture, number>()
  type GL = WebGLRenderingContext | WebGL2RenderingContext
  let timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null | undefined
  let query: WebGLQuery | null = null
  for (const proto of [
    globalThis.WebGLRenderingContext?.prototype,
    globalThis.WebGL2RenderingContext?.prototype,
  ]) {
    if (!proto) continue
    for (const name of [
      'drawArrays',
      'drawElements',
      'drawArraysInstanced',
      'drawElementsInstanced',
      'createBuffer',
      'deleteBuffer',
      'texSubImage2D',
      'texImage2D',
      'texStorage2D',
      'deleteTexture',
      'compileShader',
      'linkProgram',
    ]) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, name)
      if (typeof descriptor?.value !== 'function') continue
      Object.defineProperty(proto, name, {
        ...descriptor,
        value: function (this: GL, ...args: unknown[]) {
          const call = () => Reflect.apply(descriptor.value, this, args)
          if (name.startsWith('draw')) {
            p.draws++
            if (p.draws % 97 !== 0 || !('createQuery' in this)) return call()
            timer ??= this.getExtension('EXT_disjoint_timer_query_webgl2')
            if (!timer) return call()
            p.gpuTimer = true
            if (query && this.getQueryParameter(query, this.QUERY_RESULT_AVAILABLE)) {
              if (!this.getParameter(timer.GPU_DISJOINT_EXT))
                p.gpuDrawMs.push(Number(this.getQueryParameter(query, this.QUERY_RESULT)) / 1e6)
              this.deleteQuery(query)
              query = null
            }
            if (query) return call()
            query = this.createQuery()
            if (!query) return call()
            this.beginQuery(timer.TIME_ELAPSED_EXT, query)
            try {
              return call()
            } finally {
              this.endQuery(timer.TIME_ELAPSED_EXT)
            }
          }
          if (name === 'compileShader' || name === 'linkProgram') {
            p.shaderCalls++
            const start = performance.now()
            try {
              return call()
            } finally {
              p.shaderMs += performance.now() - start
            }
          }
          if (name === 'createBuffer') p.buffersCreated++
          if (name === 'deleteBuffer') p.buffersDeleted++
          if (name === 'texImage2D' || name === 'texSubImage2D' || name === 'texStorage2D')
            p.textureUploads++
          if (name === 'deleteTexture') {
            const texture = args[0] as WebGLTexture
            p.textureBytes -= textures.get(texture) ?? 0
            textures.delete(texture)
          } else if (args[0] === this.TEXTURE_2D && (name === 'texStorage2D' || args[1] === 0)) {
            const source = args[5] as { width?: number; height?: number } | undefined
            const w = args.length >= 9 || name === 'texStorage2D' ? Number(args[3]) : source?.width
            const h = args.length >= 9 || name === 'texStorage2D' ? Number(args[4]) : source?.height
            const texture = this.getParameter(this.TEXTURE_BINDING_2D) as WebGLTexture | null
            if (w && h && texture) {
              const bytes = w * h * 4
              p.textureBytes += bytes - (textures.get(texture) ?? 0)
              textures.set(texture, bytes)
            }
          }
          return call()
        },
      })
    }
  }
}
