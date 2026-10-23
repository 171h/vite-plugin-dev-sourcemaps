import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  platform: 'node',
  target: 'node20',
  // platform 为 node 时默认输出 .mjs/.d.mts；本项目是 ESM（"type": "module"），
  // 使用常规的 .js/.d.ts 后缀，避免 exports 与类型声明文件名不一致。
  fixedExtension: false,
  dts: true,
  sourcemap: true,
  clean: true,
})
