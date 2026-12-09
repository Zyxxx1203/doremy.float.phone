export type HostMode = "standalone" | "phone";

export interface MusicStudioHost {
  readonly mode: HostMode;
  getUserProfile(): Promise<unknown | null>;
  listCharacters(): Promise<unknown[]>;
  generateWithCharacter(input: {
    characterId: string;
    prompt: string;
    output: "json";
  }): Promise<unknown>;
  readCollection<T = unknown>(name: string): Promise<T[]>;
  writeCollection<T = unknown>(name: string, values: T[]): Promise<void>;
  notify(message: string): void;
}

declare global {
  interface Window {
    AiPhone?: Record<string, unknown>;
    AiPhoneApp?: Record<string, unknown>;
  }
}
