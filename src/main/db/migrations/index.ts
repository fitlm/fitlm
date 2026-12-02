import { up as init } from './0001-init';
import { up as gemini } from './0002-gemini';

export type Migration = {
  // PRAGMA user_version에 기록되는 번호. 1부터 빈 번호 없이 늘린다.
  version: number;
  name: string;
  up: string;
};

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'init', up: init },
  { version: 2, name: 'gemini', up: gemini },
];
