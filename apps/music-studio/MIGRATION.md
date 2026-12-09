# 现有音乐工作室迁移清单

源代码目前位于宿主仓库的 `components/music/music-studio.tsx` 与 `lib/music-studio-*.ts`。

| 现有模块 | 目标目录 | 迁移策略 |
|---|---|---|
| 歌曲草稿 Schema / 校验 | `src/core/composition` | 保留版本化数据结构，移除宿主路径别名 |
| 音符事件 / 播放引擎 | `src/audio` | 与 UI 解耦；采样音源统一实时播放与 WAV 渲染 |
| 工程本地存储 | `src/storage` | 抽象 IndexedDB；Phone 模式经 AiPhone DB Adapter |
| MIDI / WAV 导出 | `src/export` | 迁入后加回归测试，确保同一工程导出结果一致 |
| 五工作区 UI | `src/features/*` | 保持演奏、编曲、歌词、角色创作、演唱功能，不重做交互 |
| 角色 AI 作曲 | `src/providers/character-ai` | Phone 模式由 Host Adapter 调用宿主角色模型；Standalone 可配置独立 Provider |
| 海绵音乐 | `src/providers/haimian` | Provider 独立；Cookie 仅本地保存，通过服务端/代理安全转发 |
| 采样音源 | `src/audio/samples` | 先验证 smplr 的资源加载、离线渲染与授权，再选择轻量采样包 |

## 不迁移的宿主内容

- `components/music/music-app.tsx` 的音乐首页、在线曲库、网易云与全局播放器。
- 手机桌面内置应用注册与图标入口。
- 与音乐创作无关的宿主状态和服务。

## 安全边界

海绵 Cookie、模型密钥和第三方会话信息不进入 ZIP、manifest、作品工程、日志或聊天消息。迁移 Provider 时保留用户手动配置流程。
