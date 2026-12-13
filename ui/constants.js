/**
 * 控制台 API 的两个常量（0.52 B-14）。
 *
 * 单独成文件的原因：包入口 index.js 在 UI 半缺件时仍要能加载。
 * 旧版 index.js 顶层 `export … from './ui/shell.js'`，为了两个字符串
 * 把整条 UI 依赖链静态拉进包入口，缺一个文件（如 0.49.0 的 ui/platform.mjs）
 * 整个包 import 就失败，插件显示「未运行」。
 */

/** 客户端调用前缀（与 client.js 拼的 URL 一致）。 */
export const API_PREFIX = '/exp-ui/api'
/** 外显名；与真实经验库（exp-lib）区分开。 */
export const APP_NAME = 'Engram 记忆图谱'
