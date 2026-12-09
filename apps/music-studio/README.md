# Float Music Studio

独立音乐创作应用。此目录先作为从 Float Phone 提取的隔离工作区，后续可整体迁移到独立 GitHub 仓库；不依赖宿主 Next.js 页面。

## 当前阶段

- 已建立独立应用边界与宿主适配层。
- 支持两种运行环境：独立浏览器（Standalone）与 Float Phone 自定义 App（Phone）。
- 宿主能力必须通过显式桥接接口调用；独立模式提供降级实现，不直接导入宿主项目的 `lib/*`。
- 现有音乐工作室 UI/引擎尚未整体搬入，本目录是迁移底座，不代表迁移完成。

## 开发约定

1. 核心创作数据、音符事件、音源播放器和导出逻辑留在本项目。
2. AI 生成、角色上下文、海绵音乐请求通过 Provider/Host Adapter 接入。
3. 音乐工程默认本地保存；导入小手机时仅申请实际需要的权限。
4. Cookie、API Key 等用户凭据只存用户本地，不写入工程文件、日志或宿主消息。
5. 任何宿主 API 都必须有 Standalone fallback，避免独立 App 被宿主锁死。

## 导入小手机

构建后将 `dist/` 与根目录 `manifest.json` 打包为自定义 App ZIP（`index.html` 为入口）。宿主运行时通过 `window.AiPhone` 提供 SDK。具体协议见 [PHONE_INTEGRATION.md](./PHONE_INTEGRATION.md)。

## 下一步迁移顺序

1. 把歌曲草稿 Schema、音符事件模型与本地工程存储迁入 `src/core`。
2. 把 Web Audio / 采样播放器与 WAV/MIDI 导出迁入 `src/audio`。
3. 迁入演奏、编曲、歌词、角色创作、演唱五个工作区。
4. 把海绵音乐、角色模型调用改为 Provider 接口。
5. 输出可导入小手机的 ZIP，并用宿主沙盒实测权限、数据持久化和音频播放。
