# 变更日志

本文件由 `pnpm release` 自动生成，请勿手动编辑条目顺序。

## v0.1.0 - 2026-10-23

### ✨ 新增

- 提供 `createDevSourceMapPlugin()` 与默认导出，把 Vite 开发服务器内联 base64 source map 外置为独立 `.map` 响应。
- 支持 JS/CSS、base64 与 URL 编码 data URL、HMR 槽位复用，以及通过 `route` 自定义 map 路由。
- 提供 `publish:npm` 本地 npm 发布脚本，包含版本存在性、登录状态与发布前检查。
- 提供 `release`、`release:github`、`release:notes` 发布脚本与 GitHub Actions 工作流。
