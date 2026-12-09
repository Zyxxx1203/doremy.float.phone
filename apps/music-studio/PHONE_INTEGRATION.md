# Float Phone 导入协议

音乐工作室以标准自定义 App ZIP 导入 Float Phone，不作为内置应用注册，也不修改手机桌面内置应用列表。

## 包结构

```
music-studio.zip
├── manifest.json
├── index.html
└── assets/...
```

`index.html` 是 Vite 构建入口（构建时把 `dist/index.html` 复制到包根并把静态资源放在 `assets/`）。

## Manifest

根目录 `manifest.json` 声明最小权限。初始权限建议仅为：

- `app.data.read`
- `app.data.write`
- `ai.generate`（仅用户主动点角色创作时申请）
- `network.fetch`（仅访问已声明的歌声 Provider 域名时申请）
- `user.profile.read` / `characters.read`（需要读取用户/角色上下文时再启用）

不默认申请聊天读写、钱包、设备、通知、定位等无关权限。权限应随实际功能逐项增加。

## Host Bridge

运行在 Float Phone 时读取 `window.AiPhone`（兼容 `window.AiPhoneApp`）。只调用用户授权且宿主 SDK 实际提供的方法。宿主接口不存在或权限被拒绝时，显示可理解的降级提示，不绕过 iframe 沙盒。

当前桥接层只定义稳定接口和安全探测，不假定某个宿主方法一定存在。接入具体方法前，必须对照宿主 `lib/custom-app-host-api.ts` 与 SDK 版本验证。

## Standalone

独立浏览器运行时不依赖 `AiPhone`。工程保存使用本地存储适配器；角色上下文与 AI Provider 可在独立设置中配置。没有配置时，基础演奏、编曲、歌词编辑和导出仍应可用。

## 数据交互

- 音乐工程采用版本化 JSON Schema；导入导出都校验版本与字段。
- 向宿主写入数据时只传结构化结果，不把音符逐条写入聊天。
- 如需把作品/创作事件发给角色，使用用户明确触发的“分享给角色”操作。
- 宿主数据存储使用 app 自己的 namespace，建议 collection：`projects`、`settings`、`assets`。
- 不把海绵 Cookie、voice_id 凭据或第三方会话令牌写入工程。

## 验收

- [ ] ZIP 可通过小手机“导入自定义 App”安装并启动。
- [ ] 在 iframe 沙盒内无 localStorage 直接访问、无跨源父窗口访问。
- [ ] Standalone 模式无宿主 SDK 也能启动。
- [ ] 工程保存/读取、ZIP 导入导出、音频播放和下载正常。
- [ ] 仅调用 manifest 声明且用户授予的权限。
