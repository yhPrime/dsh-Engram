/**
 * dsh-engram 包入口：插件 + 控制台 API + 引擎，一个包对外。
 *
 * 0.52 B-14：控制台半的构建器改成按需加载。旧版顶层
 * `export … from './ui/shell.js'`，UI 缺一个文件（如 0.49.0 的 ui/platform.mjs）
 * 整包 import 就炸，插件直接显示「未运行」。现在缺件只影响控制台，
 * 工具面照常可用；这些名字仍保留，只是调用时才去加载 ui/shell.js。
 *
 * 注意：包根 index.js 是宿主加载插件的入口，这里绝不能静态 import
 * ui/ 下的任何实现文件；常量也单独放在 ui/constants.js。
 */

export { name, inject, apply } from './plugin.js'
export { API_PREFIX, APP_NAME } from './ui/constants.js'
export { createEngine } from './kernel/engine.js'

const loadShell = () => import('./ui/shell.js')

/** 以下构建器按需加载：缺 UI 文件时抛错只发生在调用处，不影响插件激活。 */
export async function createSource(...args) {
  const shell = await loadShell()
  return shell.createSource(...args)
}

export async function buildState(...args) {
  const shell = await loadShell()
  return shell.buildState(...args)
}

export async function buildExperiences(...args) {
  const shell = await loadShell()
  return shell.buildExperiences(...args)
}

export async function buildExperience(...args) {
  const shell = await loadShell()
  return shell.buildExperience(...args)
}

export async function buildSkills(...args) {
  const shell = await loadShell()
  return shell.buildSkills(...args)
}

export async function buildReview(...args) {
  const shell = await loadShell()
  return shell.buildReview(...args)
}
