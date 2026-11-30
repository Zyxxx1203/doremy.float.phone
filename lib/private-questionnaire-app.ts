"use client";

import type { InstalledCustomApp } from "@/lib/custom-app-types";
import { installCustomAppAsync, loadInstalledCustomApps } from "@/lib/custom-app-storage";

export const PRIVATE_QUESTIONNAIRE_APP_ID = "private-questionnaire";

/**
 * 问卷是本机私有 CustomAPP：不注册市场条目、不写入公共应用目录。
 * UI 仍复用原生 QuestionnaireApp，避免把已有解析/答题/计分逻辑复制成另一套 HTML。
 */
export async function ensurePrivateQuestionnaireAppInstalled(): Promise<InstalledCustomApp> {
  const existing = loadInstalledCustomApps().find(app => app.id === PRIVATE_QUESTIONNAIRE_APP_ID);
  if (existing) return existing;
  const now = new Date().toISOString();
  const app: InstalledCustomApp = {
    id: PRIVATE_QUESTIONNAIRE_APP_ID,
    name: "私人问卷",
    version: "1.0.0",
    author: "本机私人应用",
    description: "仅在当前设备使用的私人问卷工具。",
    entryHtml: "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'></head><body></body></html>",
    permissions: [],
    manifest: {
      id: PRIVATE_QUESTIONNAIRE_APP_ID,
      name: "私人问卷",
      version: "1.0.0",
      author: "本机私人应用",
      description: "仅在当前设备使用的私人问卷工具。",
      permissions: [],
    },
    assets: {},
    installedAt: now,
    updatedAt: now,
  };
  return installCustomAppAsync(app);
}
