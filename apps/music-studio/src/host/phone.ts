import type { MusicStudioHost } from "./types";

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" ? value as UnknownRecord : null;
}

/**
 * Narrow adapter boundary. Do not reach into parent window or native bridges.
 * Bind concrete methods only after verifying the current Float Phone SDK contract.
 */
export function createPhoneHost(): MusicStudioHost | null {
  if (typeof window === "undefined") return null;
  const sdk = record(window.AiPhone) ?? record(window.AiPhoneApp);
  if (!sdk) return null;

  const db = record(sdk.db);
  const user = record(sdk.user);
  const characters = record(sdk.characters);
  const ai = record(sdk.ai);
  const ui = record(sdk.ui);

  return {
    mode: "phone",
    async getUserProfile() {
      if (typeof user?.getProfile !== "function") return null;
      return (user.getProfile as () => Promise<unknown>)();
    },
    async listCharacters() {
      if (typeof characters?.list !== "function") return [];
      const result = await (characters.list as () => Promise<unknown>)();
      return Array.isArray(result) ? result : [];
    },
    async generateWithCharacter(input) {
      if (typeof ai?.generate !== "function") {
        throw new Error("当前小手机 SDK 尚未开放角色创作接口");
      }
      return (ai.generate as (value: typeof input) => Promise<unknown>)(input);
    },
    async readCollection<T>(name: string): Promise<T[]> {
      if (typeof db?.getCollection !== "function") return [];
      const result = await (db.getCollection as (key: string) => Promise<unknown>)(name);
      return Array.isArray(result) ? result as T[] : [];
    },
    async writeCollection<T>(name: string, values: T[]) {
      if (typeof db?.setCollection !== "function") {
        throw new Error("当前小手机 SDK 尚未开放应用数据写入接口");
      }
      await (db.setCollection as (key: string, value: T[]) => Promise<unknown>)(name, values);
    },
    notify(message: string) {
      if (typeof ui?.toast === "function") {
        (ui.toast as (value: string) => void)(message);
      }
    },
  };
}
