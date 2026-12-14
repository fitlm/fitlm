import { up as init } from './0001-init';
import { up as gemini } from './0002-gemini';
import { up as chat } from './0003-chat';
import { up as hfActiveFile } from './0004-hf-active-file';
import { up as hfUpdateCheck } from './0005-hf-update-check';
import { up as testFinishReason } from './0006-test-finish-reason';
import { up as modelSettings } from './0007-model-settings';

export type Migration = {
  // PRAGMA user_version에 기록되는 번호. 1부터 빈 번호 없이 늘린다.
  version: number;
  name: string;
  up: string;
};

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'init', up: init },
  { version: 2, name: 'gemini', up: gemini },
  { version: 3, name: 'chat', up: chat },
  { version: 4, name: 'hf-active-file', up: hfActiveFile },
  { version: 5, name: 'hf-update-check', up: hfUpdateCheck },
  { version: 6, name: 'test-finish-reason', up: testFinishReason },
  { version: 7, name: 'model-settings', up: modelSettings },
];
