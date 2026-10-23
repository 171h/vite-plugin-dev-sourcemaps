import type { AddressInfo } from 'node:net'
import type { ViteDevServer } from 'vite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDevSourceMapPlugin, DEFAULT_DEV_SOURCE_MAP_ROUTE } from './index'

let root: string
let server: ViteDevServer | undefined

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vite-dev-sourcemaps-'))
  fs.writeFileSync(path.join(root, 'main.ts'), `import './style.css'\nexport const answer: number = 42\n`)
  fs.writeFileSync(path.join(root, 'style.css'), `.answer { color: red; }\n`)
  fs.writeFileSync(path.join(root, 'index.html'), `<!doctype html><script type="module" src="/main.ts"></script>`)
})

afterEach(async () => {
  await server?.close()
  server = undefined
  fs.rmSync(root, { recursive: true, force: true })
})

async function startServer() {
  server = await createServer({
    configFile: false,
    root,
    logLevel: 'silent',
    plugins: [
      createDevSourceMapPlugin(),
    ],
    server: { host: '127.0.0.1', port: 0 },
    css: { devSourcemap: true },
  })

  await server.listen()

  const address = server.httpServer?.address()
  if (!address || typeof address === 'string')
    throw new Error('Vite 开发服务器未返回 TCP 地址')

  return `http://127.0.0.1:${(address as AddressInfo).port}`
}

function findSourceMapUrl(code: string) {
  const url = code.match(/sourceMappingURL=(\S+)/)?.[1]
  if (!url)
    throw new Error(`响应中未找到 sourceMappingURL：${code.slice(0, 200)}`)
  return url
}

describe('开发服务器集成', () => {
  it('在开发服务器中，JS 与 CSS 模块的源码映射均外置为独立 .map 响应', async () => {
    const baseUrl = await startServer()

    for (const file of ['/main.ts', '/style.css']) {
      const response = await fetch(`${baseUrl}${file}`)
      const code = await response.text()

      expect(response.status).toBe(200)
      expect(code).not.toContain('data:application/json')

      const mapUrl = findSourceMapUrl(code)
      expect(mapUrl.startsWith(DEFAULT_DEV_SOURCE_MAP_ROUTE)).toBe(true)

      const mapResponse = await fetch(new URL(mapUrl, baseUrl))
      const map = JSON.parse(await mapResponse.text()) as { version: number, mappings: string }

      expect(mapResponse.status).toBe(200)
      expect(mapResponse.headers.get('content-type')).toContain('application/json')
      expect(map.version).toBe(3)
      expect(map.mappings.length).toBeGreaterThan(0)
    }
  })

  it('未命中的 map 请求返回 404 而不是 SPA fallback', async () => {
    const baseUrl = await startServer()
    const response = await fetch(`${baseUrl}${DEFAULT_DEV_SOURCE_MAP_ROUTE}missing.map`)

    expect(response.status).toBe(404)
    expect(await response.text()).toBe('Source map not found')
  })
})
