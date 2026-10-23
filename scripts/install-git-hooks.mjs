#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')

function normalizePath(value) {
  const resolved = path.resolve(value)
  return process.platform === 'win32'
    ? resolved.toLowerCase()
    : resolved
}

function resolveGitTopLevel() {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  }
  catch {
    return null
  }
}

function resolveHooksDir() {
  try {
    const hooksPath = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()

    if (!hooksPath) {
      return null
    }

    return path.resolve(repoRoot, hooksPath)
  }
  catch {
    return null
  }
}

const gitTopLevel = resolveGitTopLevel()
if (!gitTopLevel || normalizePath(gitTopLevel) !== normalizePath(repoRoot)) {
  console.log('跳过 Git hook 安装：当前包不是 Git 仓库根目录。')
  process.exit(0)
}

const hooksDir = resolveHooksDir()
if (!hooksDir) {
  console.log('跳过 Git hook 安装：无法定位 Git hooks 目录。')
  process.exit(0)
}

fs.mkdirSync(hooksDir, { recursive: true })

const hookPath = path.join(hooksDir, 'commit-msg')
const hookContent = `#!/bin/sh
repo_root="$(git rev-parse --show-toplevel 2>/dev/null)"
if [ -z "$repo_root" ]; then
  exit 0
fi

node "$repo_root/scripts/validate-commit-policy.mjs" --file "$1"
`

if (fs.existsSync(hookPath)) {
  const currentContent = fs.readFileSync(hookPath, 'utf8')
  if (currentContent === hookContent) {
    console.log('commit-msg hook 已是最新版本。')
    process.exit(0)
  }

  if (currentContent.trim() && !currentContent.includes('validate-commit-policy.mjs')) {
    console.warn(`跳过 commit-msg hook 安装：检测到自定义 hook，位置为 ${hookPath}`)
    process.exit(0)
  }
}

fs.writeFileSync(hookPath, hookContent, 'utf8')

if (process.platform !== 'win32') {
  fs.chmodSync(hookPath, 0o755)
}

console.log(`已安装 commit-msg hook：${hookPath}`)
