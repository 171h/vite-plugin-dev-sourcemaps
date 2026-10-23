#!/usr/bin/env node

/**
 * 本地发布脚本：更新版本号与 CHANGELOG，执行测试/构建/打包，
 * 创建本地 commit 与 tag，然后可选择立即发布到 npm 并推送远程。
 *
 * GitHub Actions 发布版本见 scripts/release-github.mjs。
 */

import { execSync } from 'node:child_process'
import process from 'node:process'

import {
  backupReleaseFiles,
  collectReleaseContext,
  confirm,
  createReadline,
  generateChangelog,
  gitCommitAndTag,
  gitPush,
  NPM_REGISTRY,
  promptVersion,
  renderChangelogBlock,
  repoRoot,
  restoreReleaseFiles,
  updateVersionFiles,
} from './release-lib.mjs'

function run(command) {
  execSync(command, { cwd: repoRoot, stdio: 'inherit' })
}

function runChecksAndPack() {
  run('pnpm run lint')
  run('pnpm run typecheck')
  run('pnpm run test:run')
  run('pnpm run build')
  run('pnpm run check:package')
  run('pnpm pack --pack-destination dist')
}

function printReleasePlan({ version, tag, currentVersion, lastTag, commits, willBuild }) {
  console.log('\n────────────────────────────────────────')
  console.log('📦 发布计划预览')
  console.log('────────────────────────────────────────')
  console.log(`当前版本: ${currentVersion}`)
  console.log(`目标版本: ${version}（tag: ${tag}）`)
  console.log(`比较区间: ${lastTag
    ? `${lastTag}..HEAD`
    : 'HEAD'}`)
  console.log(`可记录提交: ${commits.length} 条`)
  console.log('────────────────────────────────────────')
  console.log('\n📝 CHANGELOG 预览:\n')
  console.log(renderChangelogBlock(version, commits))
  console.log('────────────────────────────────────────')
  console.log('将依次执行:')
  console.log(`  1. 更新 package.json 的 version -> ${version}`)
  console.log('  2. 生成 CHANGELOG.md（新版本插入顶部）')
  if (willBuild) {
    console.log('  3. 执行 pnpm run lint 与 pnpm run typecheck')
    console.log('  4. 执行 pnpm run test:run')
    console.log('  5. 执行 pnpm run build')
    console.log('  6. 执行 publint 与 pnpm pack（产物输出到 dist/）')
    console.log(`  7. git commit: chore(release): 发布 ${tag}`)
    console.log(`  8. git tag ${tag}`)
  }
  else {
    console.log(`  3. git commit: chore(release): 发布 ${tag}`)
    console.log(`  4. git tag ${tag}`)
  }
  console.log('  9. （单独确认后）pnpm publish 发布到 npm')
  console.log('  10. （单独确认后）git push 推送提交与 tag')
  console.log('────────────────────────────────────────\n')
}

async function main() {
  const { currentVersion, lastTag } = collectReleaseContext()

  console.log('\n🚀 vite-plugin-dev-sourcemaps 发布助手\n')
  console.log(`当前 package.json 版本: ${currentVersion}`)
  console.log(`最近的 git tag: ${lastTag || '(无)'}`)

  const rl = createReadline()

  try {
    const { version, tag } = await promptVersion(rl, currentVersion, process.argv[2])
    const commits = collectReleaseContext().commits

    const skipBuildEnv = process.env.RELEASE_SKIP_BUILD
    const willBuild = skipBuildEnv !== '1' && skipBuildEnv !== 'true'

    printReleasePlan({
      version,
      tag,
      currentVersion,
      lastTag,
      commits,
      willBuild,
    })

    const confirmed = await confirm(rl, '是否按以上计划执行？')
    if (!confirmed) {
      console.log('已取消发布。')
      return
    }

    // 备份原文件内容，便于失败时回滚
    const backup = backupReleaseFiles()

    console.log('\n▶ 更新版本号与 CHANGELOG ...')
    updateVersionFiles(version)
    generateChangelog(version, commits)

    if (willBuild) {
      console.log('\n▶ 执行测试、构建与打包 ...')
      try {
        runChecksAndPack()
      }
      catch (error) {
        console.error('\n❌ 测试/构建/打包失败，正在回滚本地变更 ...')
        restoreReleaseFiles(backup)
        const message = error instanceof Error
          ? error.message
          : String(error)
        console.error(`原因：${message}`)
        process.exitCode = 1
        return
      }
    }

    console.log('\n▶ 提交并打 tag ...')
    gitCommitAndTag(version, tag)
    console.log(`✅ 本地发布完成：${tag}`)

    const willPublish = await confirm(rl, '\n是否立即发布到 npm (pnpm publish)？')
    if (willPublish) {
      console.log('\n▶ 发布到 npm ...')
      try {
        run(`pnpm publish --no-git-checks --access public --registry ${NPM_REGISTRY}`)
        console.log(`✅ 已发布到 npm：https://www.npmjs.com/package/vite-plugin-dev-sourcemaps/v/${version}`)
      }
      catch (error) {
        const message = error instanceof Error
          ? error.message
          : String(error)
        console.error(`\n❌ npm 发布失败：${message}`)
        console.error('本地 commit 与 tag 已保留，可修复登录/权限后手动重试：')
        console.error('  pnpm publish --no-git-checks --access public')
        console.error(`  git push origin HEAD && git push origin ${tag}`)
        process.exitCode = 1
        return
      }
    }
    else {
      console.log('⏭ 已跳过 npm 发布。推送 tag 后可由 GitHub Actions 使用 NPM_TOKEN 发布。')
    }

    const willPush = await confirm(rl, '\n是否将提交与 tag 推送到远程仓库 (origin)？')
    if (willPush) {
      console.log('\n▶ 推送到远程 ...')
      try {
        gitPush(tag)
        console.log(`✅ 已推送 ${tag} 到 origin`)
      }
      catch (error) {
        const message = error instanceof Error
          ? error.message
          : String(error)
        console.error(`\n❌ 推送失败：${message}`)
        console.error(`可稍后手动执行：git push origin HEAD && git push origin ${tag}`)
        process.exitCode = 1
      }
    }
    else {
      console.log(`⏭ 已跳过推送。可稍后手动执行：git push origin HEAD && git push origin ${tag}`)
    }
  }
  finally {
    rl.close()
  }
}

main().catch((error) => {
  const message = error instanceof Error
    ? error.message
    : String(error)
  console.error(`\n❌ 发布失败：${message}`)
  process.exitCode = 1
})
