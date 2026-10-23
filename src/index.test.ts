import type { ServerResponse } from 'node:http'
import type { ViteDevServer } from 'vite'
import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import {
  createDevSourceMapPlugin,
  DEFAULT_DEV_SOURCE_MAP_ROUTE,
  externalizeInlineSourceMaps,
  handleDevSourceMapRequest,
  normalizeDevSourceMapRoute,
} from './index'

const sourceMap = JSON.stringify({
  version: 3,
  sources: ['example.ts'],
  sourcesContent: ['export const answer = 42'],
  names: [],
  mappings: 'AAAA',
})
const base64Map = Buffer.from(sourceMap, 'utf8').toString('base64')

type Middleware = (req: { url?: string }, res: MockResponse, next: () => void) => void

interface MockResponse {
  statusCode: number
  headersSent: boolean
  body: string
  headers: Map<string, string>
  setHeader: (name: string, value: string) => void
  getHeader: (name: string) => string | undefined
  removeHeader: (name: string) => void
  end: (chunk?: unknown, encoding?: unknown, callback?: unknown) => MockResponse
}

function createResponse(): MockResponse {
  const headers = new Map<string, string>()

  const response: MockResponse = {
    statusCode: 0,
    headersSent: false,
    body: '',
    headers,
    setHeader(name, value) {
      headers.set(name.toLowerCase(), String(value))
    },
    getHeader(name) {
      return headers.get(name.toLowerCase())
    },
    removeHeader(name) {
      headers.delete(name.toLowerCase())
    },
    end(chunk?: unknown, encoding?: unknown, callback?: unknown) {
      response.body = typeof chunk === 'string'
        ? chunk
        : String(chunk ?? '')
      if (typeof encoding === 'function')
        encoding()
      else if (typeof callback === 'function')
        callback()
      return response
    },
  }

  return response
}

function mapIdFromUrl(url: string) {
  return url.slice(DEFAULT_DEV_SOURCE_MAP_ROUTE.length).replace(/\.map.*$/, '')
}

function matchSourceMapUrl(code: string) {
  const url = code.match(/sourceMappingURL=(\S+)/)?.[1]
  if (!url)
    throw new Error(`未找到 sourceMappingURL：${code}`)
  return url
}

function createMiddlewareStack(options?: Parameters<typeof createDevSourceMapPlugin>[0]) {
  const stack: Middleware[] = []
  const plugin = createDevSourceMapPlugin(options)
  const configureServer = plugin.configureServer as unknown as (server: ViteDevServer) => void

  const server = {
    middlewares: {
      use(middleware: Middleware) {
        stack.push(middleware)
      },
    },
  } as unknown as ViteDevServer

  configureServer(server)

  return stack
}

function getMiddlewareStack(options?: Parameters<typeof createDevSourceMapPlugin>[0]) {
  const [mapMiddleware, rewriteMiddleware] = createMiddlewareStack(options)
  if (!mapMiddleware || !rewriteMiddleware)
    throw new Error('插件未注册预期的中间件')
  return { mapMiddleware, rewriteMiddleware }
}

describe('externalizeInlineSourceMaps', () => {
  it('把 JS 内联 source map 改写为独立响应并保存原始内容', () => {
    const maps = new Map<string, string>()
    const code = `export const answer = 42\n//# sourceMappingURL=data:application/json;base64,${base64Map}`

    const result = externalizeInlineSourceMaps(code, 'js', '/src/example.ts', maps)
    const url = matchSourceMapUrl(result)

    expect(result).toContain('export const answer = 42')
    expect(result).not.toContain('data:application/json')
    expect(url).toMatch(new RegExp(`^${DEFAULT_DEV_SOURCE_MAP_ROUTE}[a-f0-9]+\\.map\\?v=[a-f0-9]+$`))
    expect(maps.get(mapIdFromUrl(url))).toBe(sourceMap)
  })

  it('把 CSS 内联 source map 改写为独立响应', () => {
    const maps = new Map<string, string>()
    const code = `.answer { color: red; }\n/*# sourceMappingURL=data:application/json;base64,${base64Map} */`

    const result = externalizeInlineSourceMaps(code, 'css', '/src/example.css', maps)
    const url = matchSourceMapUrl(result)

    expect(result).toContain('.answer { color: red; }')
    expect(result).toContain(`/*# sourceMappingURL=${DEFAULT_DEV_SOURCE_MAP_ROUTE}`)
    expect(result.endsWith(' */')).toBe(true)
    expect(maps.get(mapIdFromUrl(url))).toBe(sourceMap)
  })

  it('支持带 charset 的 base64 与 URL 编码 data URL', () => {
    const maps = new Map<string, string>()
    const base64Code = `//# sourceMappingURL=data:application/json;charset=utf-8;base64,${base64Map}`
    const encodedCode = `//# sourceMappingURL=data:application/json;charset=utf-8,${encodeURIComponent(sourceMap)}`

    const base64Result = externalizeInlineSourceMaps(base64Code, 'js', '/src/base64.ts', maps)
    const encodedResult = externalizeInlineSourceMaps(encodedCode, 'js', '/src/encoded.ts', maps)

    expect(base64Result).not.toContain('data:application/json')
    expect(encodedResult).not.toContain('data:application/json')
    expect(maps.get(mapIdFromUrl(matchSourceMapUrl(base64Result)))).toBe(sourceMap)
    expect(maps.get(mapIdFromUrl(matchSourceMapUrl(encodedResult)))).toBe(sourceMap)
  })

  it('同一模块在 HMR 时间戳变化时复用 map 槽位并覆盖旧内容', () => {
    const maps = new Map<string, string>()
    const first = externalizeInlineSourceMaps(`//# sourceMappingURL=data:application/json;base64,${base64Map}`, 'js', '/src/example.ts?t=1', maps)
    const nextMap = sourceMap.replace('AAAA', 'BBBB')
    const next = externalizeInlineSourceMaps(`//# sourceMappingURL=data:application/json;base64,${Buffer.from(nextMap).toString('base64')}`, 'js', '/src/example.ts?t=2', maps)
    const firstId = mapIdFromUrl(matchSourceMapUrl(first))
    const nextId = mapIdFromUrl(matchSourceMapUrl(next))

    expect(nextId).toBe(firstId)
    expect(maps.get(nextId)).toBe(nextMap)
  })

  it('改写 JS 响应中内嵌的 CSS source map（CSS 模块包装）', () => {
    const maps = new Map<string, string>()
    const code = `const __vite__css = ".answer { color: red; }\\n/*# sourceMappingURL=data:application/json;base64,${base64Map} */"\n`

    const result = externalizeInlineSourceMaps(code, 'js', '/src/style.css', maps)
    const url = matchSourceMapUrl(result)

    expect(result).toContain('const __vite__css = ".answer { color: red; }')
    expect(result).not.toContain('data:application/json')
    expect(result).toContain(`/*# sourceMappingURL=${DEFAULT_DEV_SOURCE_MAP_ROUTE}`)
    expect(maps.get(mapIdFromUrl(url))).toBe(sourceMap)
  })

  it('保留已有外置 source map 与非 map 内容，且不写入内存表', () => {
    const maps = new Map<string, string>()
    const external = 'const value = 1\n//# sourceMappingURL=/src/example.ts.map'

    expect(externalizeInlineSourceMaps(external, 'js', '/src/example.ts', maps)).toBe(external)
    expect(externalizeInlineSourceMaps('const value = 1', 'js', '/src/example.ts', maps)).toBe('const value = 1')
    expect(maps.size).toBe(0)
  })
})

describe('handleDevSourceMapRequest', () => {
  it('命中内存表时返回原始 map', () => {
    const response = createResponse()
    handleDevSourceMapRequest('/abc.map?v=1', response as unknown as ServerResponse, new Map([
      ['abc', sourceMap],
    ]))

    expect(response.statusCode).toBe(200)
    expect(response.body).toBe(sourceMap)
    expect(response.headers.get('content-type')).toContain('application/json')
  })

  it('支持带路由前缀的完整 URL', () => {
    const response = createResponse()
    handleDevSourceMapRequest(
      `${DEFAULT_DEV_SOURCE_MAP_ROUTE}abc.map?v=1`,
      response as unknown as ServerResponse,
      new Map([
        ['abc', sourceMap],
      ]),
    )

    expect(response.statusCode).toBe(200)
    expect(response.body).toBe(sourceMap)
  })

  it('未命中时返回 404，不落到 SPA fallback', () => {
    const response = createResponse()
    handleDevSourceMapRequest('/missing.map?v=1', response as unknown as ServerResponse, new Map())

    expect(response.statusCode).toBe(404)
    expect(response.body).toBe('Source map not found')
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})

describe('normalizeDevSourceMapRoute', () => {
  it('补齐结尾斜杠', () => {
    expect(normalizeDevSourceMapRoute('/custom')).toBe('/custom/')
    expect(normalizeDevSourceMapRoute('/custom/')).toBe('/custom/')
  })

  it('拒绝非法路由', () => {
    expect(() => normalizeDevSourceMapRoute('custom/')).toThrow(TypeError)
    expect(() => normalizeDevSourceMapRoute('/')).toThrow(TypeError)
    expect(() => normalizeDevSourceMapRoute('/custom?x=1')).toThrow(TypeError)
    expect(() => normalizeDevSourceMapRoute('/custom#hash')).toThrow(TypeError)
  })
})

describe('createDevSourceMapPlugin', () => {
  it('在 dev server 中改写响应并通过独立端点返回 map', () => {
    const { mapMiddleware, rewriteMiddleware } = getMiddlewareStack()
    const response = createResponse()
    const code = `export const answer = 42\n//# sourceMappingURL=data:application/json;base64,${base64Map}`

    response.setHeader('Content-Type', 'text/javascript')
    response.setHeader('Content-Length', String(Buffer.byteLength(code)))
    response.setHeader('ETag', 'old-etag')

    rewriteMiddleware({ url: '/src/example.ts' }, response, () => {
      response.end(code)
    })

    const url = matchSourceMapUrl(response.body)
    expect(response.body).not.toContain('data:application/json')
    expect(response.headers.has('content-length')).toBe(false)
    expect(response.headers.has('etag')).toBe(false)

    const mapResponse = createResponse()
    mapMiddleware({ url }, mapResponse, () => {
      throw new Error('map 请求不应继续走到下游中间件')
    })

    expect(mapResponse.statusCode).toBe(200)
    expect(mapResponse.body).toBe(sourceMap)
  })

  it('自定义路由同时用于改写与响应端点', () => {
    const route = '/__custom_sourcemaps__/'
    const { mapMiddleware, rewriteMiddleware } = getMiddlewareStack({ route })
    const response = createResponse()
    const code = `//# sourceMappingURL=data:application/json;base64,${base64Map}`

    response.setHeader('Content-Type', 'text/javascript')
    rewriteMiddleware({ url: '/src/example.ts' }, response, () => {
      response.end(code)
    })

    const url = matchSourceMapUrl(response.body)
    expect(url).toMatch(new RegExp(`^${route}`))

    const mapResponse = createResponse()
    mapMiddleware({ url }, mapResponse, () => {
      throw new Error('map 请求不应继续走到下游中间件')
    })
    expect(mapResponse.body).toBe(sourceMap)

    const unmatchedResponse = createResponse()
    let nextCalled = false
    mapMiddleware({ url: '/src/example.ts' }, unmatchedResponse, () => {
      nextCalled = true
    })
    expect(nextCalled).toBe(true)
  })

  it('非 JS/CSS 响应不做改写', () => {
    const { rewriteMiddleware } = getMiddlewareStack()
    const response = createResponse()
    const html = `<script>//# sourceMappingURL=data:application/json;base64,${base64Map}</script>`

    response.setHeader('Content-Type', 'text/html')
    rewriteMiddleware({ url: '/index.html' }, response, () => {
      response.end(html)
    })

    expect(response.body).toBe(html)
  })
})
