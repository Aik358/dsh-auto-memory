import { readFile } from 'node:fs/promises'
import { sendGroupText } from './qq-send.mjs'

const { action, release, repository } = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))

if (action !== 'published' || release?.draft) {
  console.log('[release-notice] Skipping an unpublished release.')
} else {
  if (!release?.tag_name || !repository?.full_name) {
    throw new Error('[release-notice] The event is missing the release tag or repository name.')
  }

  for (const name of ['QQ_APP_ID', 'QQ_APP_SECRET', 'QQ_GROUP_OPENID']) {
    if (!process.env[name]) throw new Error(`[release-notice] Missing repository secret ${name}.`)
  }

  const label = release.prerelease ? '预发布版' : '正式版'
  const message = [
    `📦 Auto Memory ${label} ${release.tag_name} 已发布`,
    `在 GitHub 的 ${repository.full_name} → Releases 查看更新说明。`,
  ].join('\n')

  await sendGroupText(message)
  console.log(`[release-notice] QQ accepted the announcement for ${release.tag_name}.`)
}
