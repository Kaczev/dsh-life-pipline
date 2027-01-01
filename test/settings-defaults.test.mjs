import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { defaultConfig } from '../components/dsh-lpipe-chat/src/config.mjs'
import { DEFAULT_INTERVAL_MS, TICK_MS } from '../components/dsh-lpipe-wake/src/engine.mjs'
import { retentionDays } from '../components/dsh-lpipe-bili/src/storage.mjs'
import { DEFAULT_CONFIG as focus } from '../components/dsh-lpipe-focus/src/config.mjs'

const source = component => readFileSync(new URL(`../components/dsh-lpipe-${component}/client/panel.js`, import.meta.url), 'utf8')

test('配置标题的固定默认值与宿主一致', () => {
 const chat = defaultConfig()
 for (const label of [
  `合并间隔（秒）（默认：${chat.quietSeconds}）`,
  `收集窗口（秒）（默认：${chat.windowSeconds}）`,
  `通知／历史文字与图片共享上限（默认：${chat.outputBytes / 1024 ** 2}MB；不限制图片数量）`,
  `文件下载上限（默认：${chat.downloadBytes / 1024 ** 2}MB）`,
  `下载保留天数（天）（默认：${chat.downloadRetentionDays}）`,
 ]) assert.ok(source('chat').includes(label), label)
 assert.ok(source('wake').includes(`默认唤醒间隔（默认：${DEFAULT_INTERVAL_MS / 3600000} 小时）`))
 assert.ok(source('wake').includes(`心跳间隔（默认：${TICK_MS / 1000} 秒）`))
 assert.ok(source('bili').includes(`下载保留天数（天）（默认：${retentionDays()}）`))
 assert.ok(source('focus').includes(`最短缓存保护时长（默认：${focus.idleMinutes} 分钟）`))
 assert.ok(source('focus').includes(`舒适工作窗口（默认：${focus.comfortTokens / 1000}K）`))
 assert.ok(source('focus').includes(`上下文整理提醒线（默认：${focus.nudgePercent}%）`))
 assert.ok(source('focus').includes(`上下文紧迫提醒线（默认：${focus.pressurePercent}%）`))
 assert.ok(source('focus').includes(`大抛弃回落目标（默认：${focus.targetPercent}%）`))
 assert.ok(source('focus').includes(`图片整理提醒线（默认：${focus.imageLimit} 张）`))
 assert.ok(!source('focus').includes('图片紧迫提醒线'))
})
