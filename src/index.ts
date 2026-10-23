// 开发服务器 source map 外置插件：Vite 8 默认把 source map 以内联 base64 data URL 写入
// JS/CSS 响应，超大单行会让 Edge/Chrome DevTools 解析时冻结；这里改为独立 .map 响应。
import type { ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

/** 默认的外置 source map 路由前缀，必须以 `/` 开头和结尾。 */
export const DEFAULT_DEV_SOURCE_MAP_ROUTE = '/__dev_sourcemaps__/'

/** 默认路由前缀的兼容别名。 */
export const DEV_SOURCE_MAP_ROUTE = DEFAULT_DEV_SOURCE_MAP_ROUTE

export type SourceMapType = 'js' | 'css'

export interface DevSourceMapPluginOptions {
  /**
   * 外置 source map 的 URL 前缀。
   *
   * 必须以 `/` 开头和结尾，默认值为 {@link DEFAULT_DEV_SOURCE_MAP_ROUTE}。
   * 例如 `/__engineer_sourcemap__/`。
   */
  route?: string
}

const INLINE_JS_SOURCE_MAP = /\/\/[#@]\s*sourceMappingURL=(data:application\/json\S*)/g
const INLINE_CSS_SOURCE_MAP = /\/\*[#@]\s*sourceMappingURL=(data:application\/json\S*?)\s*\*\//g
const INLINE_SOURCE_MAP_MARKER = 'sourceMappingURL=data:application/json'

/**
 * 规范化外置 source map 路由：补齐结尾的 `/`，并拒绝会破坏中间件匹配的取值。
 */
export function normalizeDevSourceMapRoute(route: string): string {
  if (typeof route !== 'string' || !route.startsWith('/'))
    throw new TypeError(`[vite-plugin-dev-sourcemaps] route 必须以 / 开头，当前为：${String(route)}`)

  if (route.includes('?') || route.includes('#'))
    throw new TypeError('[vite-plugin-dev-sourcemaps] route 不能包含查询字符串或 hash')

  if (route === '/')
    throw new TypeError('[vite-plugin-dev-sourcemaps] route 不能是根路径 /')

  return route.endsWith('/')
    ? route
    : `${route}/`
}

function decodeInlineSourceMap(dataUrl: string): string | undefined {
  const commaIndex = dataUrl.indexOf(',')
  if (commaIndex === -1)
    return undefined

  const metadata = dataUrl.slice('data:'.length, commaIndex)
  const payload = dataUrl.slice(commaIndex + 1)

  try {
    return /;base64(?:;|$)/.test(metadata)
      ? Buffer.from(payload, 'base64').toString('utf8')
      : decodeURIComponent(payload)
  }
  catch {
    return undefined
  }
}

/**
 * 把响应中的内联 source map 换成独立 URL，并把原始 map 写入内存表。
 *
 * Vite 在响应阶段才注入 source map，配置项和 transform 插件都拿不到最终文本；
 * 因此由开发服务器中间件在 `res.end` 前统一改写。返回值保持原内容时表示无需处理。
 */
export function externalizeInlineSourceMaps(
  code: string,
  type: SourceMapType,
  requestUrl: string,
  maps: Map<string, string>,
  route: string = DEFAULT_DEV_SOURCE_MAP_ROUTE,
): string {
  if (!code.includes(INLINE_SOURCE_MAP_MARKER))
    return code

  const baseRoute = normalizeDevSourceMapRoute(route)

  const replace = (match: string, dataUrl: string) => {
    const map = decodeInlineSourceMap(dataUrl)
    if (!map?.trim())
      return match

    const id = sourceMapId(requestUrl)
    maps.set(id, map)
    const version = createHash('sha1').update(map).digest('hex').slice(0, 10)
    const url = `${baseRoute}${id}.map?v=${version}`

    return type === 'js' && !match.startsWith('/*')
      ? `//# sourceMappingURL=${url}`
      : `/*# sourceMappingURL=${url} */`
  }

  // JS 响应里也可能包含 Vite 注入的 CSS 字符串（CSS 模块的 JS 包装），
  // 其中的 CSS source map 同样需要外置，否则样式面板仍会解析超大单行。
  let result = code
  if (type === 'js')
    result = result.replace(INLINE_JS_SOURCE_MAP, replace)
  return result.replace(INLINE_CSS_SOURCE_MAP, replace)
}

function sourceMapId(requestUrl: string) {
  const url = new URL(requestUrl, 'http://localhost')
  // HMR 会追加时间戳；同一模块更新时沿用同一个 map 槽位并覆盖内容。
  url.searchParams.delete('t')
  return createHash('sha1').update(`${url.pathname}${url.search}`).digest('hex').slice(0, 16)
}

function sourceMapType(response: ServerResponse): SourceMapType | undefined {
  const contentType = String(response.getHeader('content-type') ?? '')
  if (contentType.includes('javascript') || contentType.includes('ecmascript'))
    return 'js'
  if (contentType.includes('text/css'))
    return 'css'
  return undefined
}

function isDevSourceMapRequest(requestUrl: string | undefined, route: string) {
  const pathname = (requestUrl ?? '').split('?')[0] ?? ''
  return pathname.startsWith(route)
}

function sourceMapIdFromRequest(requestUrl: string | undefined, route: string) {
  const pathname = (requestUrl ?? '').split('?')[0] ?? ''

  // 兼容两种调用方式：完整 URL（含路由前缀）与 Connect 挂载后已剥掉前缀的 URL。
  const id = pathname.startsWith(route)
    ? pathname.slice(route.length)
    : pathname.replace(/^\/+/, '')

  return id.replace(/\.map$/, '')
}

/** 独立 map 请求只返回内存中的原始内容；未命中必须 404，避免落到 SPA fallback 返回 HTML。 */
export function handleDevSourceMapRequest(
  requestUrl: string | undefined,
  response: ServerResponse,
  maps: ReadonlyMap<string, string>,
  route: string = DEFAULT_DEV_SOURCE_MAP_ROUTE,
): void {
  const id = sourceMapIdFromRequest(requestUrl, normalizeDevSourceMapRoute(route))
  const map = id
    ? maps.get(id)
    : undefined

  if (!map) {
    response.statusCode = 404
    response.setHeader('Content-Type', 'text/plain; charset=utf-8')
    response.setHeader('Cache-Control', 'no-store')
    response.end('Source map not found')
    return
  }

  response.statusCode = 200
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Cache-Control', 'no-cache')
  response.end(map)
}

function chunkToString(chunk: unknown): string | undefined {
  if (typeof chunk === 'string')
    return chunk
  if (Buffer.isBuffer(chunk))
    return chunk.toString('utf8')
  if (chunk instanceof Uint8Array)
    return Buffer.from(chunk).toString('utf8')
  return undefined
}

/**
 * 创建开发服务器 source map 外置插件。
 *
 * 仅在 `vite serve` 阶段生效，不影响生产构建产物。
 */
export function createDevSourceMapPlugin(options: DevSourceMapPluginOptions = {}): Plugin {
  const route = normalizeDevSourceMapRoute(options.route ?? DEFAULT_DEV_SOURCE_MAP_ROUTE)

  return {
    name: 'vite-plugin-dev-sourcemaps',
    apply: 'serve',
    configureServer(server) {
      const maps = new Map<string, string>()

      // 独立 map 响应必须注册在统一改写中间件之前，避免被再次处理。
      server.middlewares.use((req, res, next) => {
        if (!isDevSourceMapRequest(req.url, route)) {
          next()
          return
        }

        handleDevSourceMapRequest(req.url, res, maps, route)
      })

      server.middlewares.use((req, res, next) => {
        const originalEnd = res.end as (this: ServerResponse, ...args: unknown[]) => ServerResponse

        res.end = function (chunk?: unknown, encoding?: unknown, callback?: unknown) {
          const content = chunkToString(chunk)

          if (content !== undefined) {
            const type = sourceMapType(res)
            if (type) {
              const rewritten = externalizeInlineSourceMaps(content, type, req.url ?? '/', maps, route)
              if (rewritten !== content) {
                // 响应体长度与 ETag 都会失效，必须一并移除，否则浏览器会截断或复用旧缓存。
                if (!res.headersSent) {
                  res.removeHeader('Content-Length')
                  res.removeHeader('ETag')
                }

                if (typeof encoding === 'function')
                  return originalEnd.call(res, rewritten, encoding)

                return originalEnd.call(res, rewritten, encoding ?? 'utf8', callback)
              }
            }
          }

          return originalEnd.call(res, chunk, encoding, callback)
        } as typeof res.end

        next()
      })
    },
  }
}

export default createDevSourceMapPlugin
