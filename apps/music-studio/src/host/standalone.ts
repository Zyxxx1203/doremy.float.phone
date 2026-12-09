import type { MusicStudioHost } from "./types";

const PREFIX = "float-music-studio:";

export function createStandaloneHost(): MusicStudioHost {
  return {
    mode: "standalone",
    async getUserProfile() { return null; },
    async listCharacters() { return []; },
    async generateWithCharacter() {
      throw new Error("独立模式尚未配置角色 AI 服务");
    },
    async readCollection<T>(name: string): Promise<T[]> {
      try {
        const value = localStorage.getItem(PREFIX + name);
        return value ? JSON.parse(value) as T[] : [];
      } catch {
        return [];
      }
    },
    async writeCollection<T>(name: string, values: T[]) {
      localStorage.setItem(PREFIX + name, JSON.stringify(values));
    },
    notify(message: string) {
      window.dispatchEvent(new CustomEvent("music-studio:notice", { detail: message }));
    },
  };
}
