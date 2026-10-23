#!/usr/bin/env node

/**
 * GitHub Actions 发布脚本：不在本地构建，仅完成版本号/CHANGELOG/commit/tag/push，
 * 随后由 `git push v*` 触发 .github/workflows/release.yml 在 CI 端完成
 * 检查、构建、发布 npm 与 GitHub Release。
 *
 * 与 scripts/release.mjs 共用 scripts/release-lib.mjs，保证两条发布链路的
 * 版本号、CHANGELOG、commit、tag、push 行为完全一致。
 */

import process from 'node:process'

import {
  collectReleaseContext,
  confirm,
  createReadline,
  generateChangelog,
  gitCommitAndTag,
  gitPush,
  promptVersion,
  renderChangelogBlock,
  REPO_BUILTIN,
  updateVersionFiles,
} from './release-lib.mjs'

function printReleasePlan({ version, tag, currentVersion, lastTag, commits }) {
  console.log('\n────────────────────────────────────────')
  console.log('📦 GitHub Release 计划预览')
  console.log('────────────────────────────────────────')
  console.log(`当前版本: ${currentVersion}`)
  console.log(`目标版本: ${version}（tag: ${tag}）`)
  console.log(`比较区间: ${lastTag
    ? `${lastTag}..HEAD`
    : 'HEAD'}`)
  console.log(`可记录提交: ${commits.length} 条`)
  console.log(`构建方式: GitHub Actions（不在本地构建）`)
  console.log('────────────────────────────────────────')
  console.log('\n📝 CHANGELOG 预览:\n')
  console.log(renderChangelogBlock(version, commits))
  console.log('────────────────────────────────────────')
  console.log('将依次执行:')
  console.log(`  1. 更新 package.json 的 version -> ${version}`)
  console.log('  2. 生成 CHANGELOG.md（新版本插入顶部）')
  console.log(`  3. git commit: chore(release): 发布 ${tag}`)
  console.log(`  4. git tag ${tag}`)
  console.log('  5. （单独确认后）git push 推送提交与 tag')
  console.log('  6. GitHub Actions 自动触发，检查、构建并发布 npm 与 GitHub Release')
  console.log('────────────────────────────────────────\n')
}

async function main() {
  const { currentVersion, lastTag } = collectReleaseContext()

  console.log('\n🚀 vite-plugin-dev-sourcemaps GitHub Release 助手\n')
  console.log(`当前 package.json 版本: ${currentVersion}`)
  console.log(`最近的 git tag: ${lastTag || '(无)'}`)

  const rl = createReadline()

  try {
    const { version, tag } = await promptVersion(rl, currentVersion, process.argv[2])
    const commits = collectReleaseContext().commits

    printReleasePlan({
      version,
      tag,
      currentVersion,
      lastTag,
      commits,
    })

    const confirmed = await confirm(rl, '是否按以上计划执行？')
    if (!confirmed) {
      console.log('已取消发布。')
      return
    }

    console.log('\n▶ 更新版本号与 CHANGELOG ...')
    updateVersionFiles(version)
    generateChangelog(version, commits)

    console.log('\n▶ 提交并打 tag ...')
    gitCommitAndTag(version, tag)
    console.log(`✅ 本地发布完成：${tag}`)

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
        return
      }

      console.log('\n🔗 GitHub Actions 已触发，请前往以下地址查看构建进度：')
      console.log(`   ${REPO_BUILTIN.actionsUrl}`)
      console.log('   发布完成后 npm 包位于：')
      console.log(`   ${REPO_BUILTIN.npmUrl}`)
      console.log('   GitHub Release 位于：')
      console.log(`   ${REPO_BUILTIN.releasesUrl}`)
    }
    else {
      console.log(`⏭ 已跳过推送。可稍后手动执行：git push origin HEAD && git push origin ${tag}`)
      console.log(`   推送 ${tag} 后将自动触发 GitHub Actions。`)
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
