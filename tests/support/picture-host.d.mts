export interface Asked {
  address: string;
  headers: Record<string, string>;
}
export function startPictureHost(): Promise<{ url: string; close(): Promise<void> }>;
