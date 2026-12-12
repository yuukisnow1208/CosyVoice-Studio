// Types shared between the main process and the renderer. Kept free of any
// node imports so the renderer tsconfig can type them without pulling in
// the node typings used by voicePackage.ts.
export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface CheckItem {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface SharePreview {
  name: string;
  tags: string[];
  hue: number;
  durationS: number;
  transcript: string;
  author?: string;
  appVersion?: string;
  createdAt?: string;
}
